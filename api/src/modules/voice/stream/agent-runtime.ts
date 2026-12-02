import { AudioOutput, HandoffReason, ReplyGenerator, SpeechSynthesizer, TextGate } from '../agent/agent.types'
import { CachingSynthesizer, CannedReplyGenerator } from '../agent/canned-replies'
import { GeminiReplyGenerator, VOICE_SYSTEM_PROMPT } from '../agent/adapters/gemini-reply-generator'
import { resolveStreamTts } from '../agent/adapters/provider-stream-tts'
import { SensitiveTextGate } from '../agent/adapters/sensitive-text-gate'
import { TwilioAudioOutput } from '../agent/adapters/twilio-media-stream'
import { VoiceAgentSession } from '../agent/voice-agent-session'
import { VoiceStreamBridge } from '../agent/voice-stream-bridge'
import { SttProvider } from '../providers/stt'

/** Dependências da sessão. Em produção só `stt` e `onHandoff` são obrigatórios; o resto tem padrão (dublês nos testes). */
export interface AgentRuntimeDeps {
  stt: SttProvider
  onHandoff: (reason: HandoffReason) => void
  generator?: ReplyGenerator
  synthesizer?: SpeechSynthesizer
  gate?: TextGate
  /** Idioma do STT (padrão pt, como no bridge). */
  language?: string
  /** Trecho de abordagens aprendidas, somado ao prompt base (vazio = só o base). */
  learnedPrompt?: string
  /** Áudio (μ-law 8 kHz) tocado quando a resposta demora; sem ele, silêncio. */
  fillerAudio?: Buffer
  /** Cache de áudio das respostas prontas, compartilhado entre ligações (sem ele, cada sessão guarda o seu). */
  cannedAudio?: Map<string, Buffer[]>
}

export interface AgentRuntime {
  bridge: VoiceStreamBridge
  session: VoiceAgentSession
}

/**
 * Saída que só passa a existir depois do evento `start` do Twilio (é ele que traz o `streamSid`).
 * Antes disso o áudio é descartado; `clear` também, pois não há nada tocando.
 */
class LazyTwilioOutput implements AudioOutput {
  private inner: TwilioAudioOutput | null = null
  private sid: string | null = null
  constructor(private readonly getSid: () => string | null, private readonly send: (json: string) => void) {}

  private out(): TwilioAudioOutput | null {
    const sid = this.getSid()
    if (!sid) return null
    if (!this.inner || this.sid !== sid) { this.sid = sid; this.inner = new TwilioAudioOutput(sid, this.send) }
    return this.inner
  }
  play(chunk: Buffer): void { this.out()?.play(chunk) }
  clear(): void { this.out()?.clear() }
}

/**
 * Monta a sessão do agente de uma ligação: bridge (VAD + STT em lote) + `VoiceAgentSession`.
 * `send` escreve JSON no WebSocket do Twilio. Falha fechado: o portão de texto padrão é o detector de dado sensível.
 * O `callId` identifica a ligação só no gateway; a sessão não o usa (nada de PII no runtime).
 */
export function buildAgentSession(_callId: string, send: (json: string) => void, deps: AgentRuntimeDeps): AgentRuntime {
  // A saída só lê o streamSid quando há áudio a enviar, ou seja, depois do `start`.
  let bridgeRef: VoiceStreamBridge | null = null
  const output = new LazyTwilioOutput(() => bridgeRef?.streamSid ?? null, send)
  const session = new VoiceAgentSession({
    generator: new CannedReplyGenerator(deps.generator ?? new GeminiReplyGenerator(undefined, { systemPrompt: deps.learnedPrompt ? `${VOICE_SYSTEM_PROMPT}

${deps.learnedPrompt}` : VOICE_SYSTEM_PROMPT })),
    synthesizer: new CachingSynthesizer(deps.synthesizer ?? resolveStreamTts(), deps.cannedAudio),
    output,
    gate: deps.gate ?? new SensitiveTextGate(),
    onHandoff: deps.onHandoff,
    config: deps.fillerAudio ? { fillerAudio: deps.fillerAudio } : undefined,
  })
  const bridge = new VoiceStreamBridge({ session, stt: deps.stt, language: deps.language ?? 'pt' })
  bridgeRef = bridge
  return { bridge, session }
}

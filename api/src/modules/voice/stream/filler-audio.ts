import { SpeechSynthesizer } from '../agent/agent.types'
import { resolveStreamTts } from '../agent/adapters/provider-stream-tts'

export const FILLER_TEXT = 'Um instante.'
/** Teto do áudio de preenchimento (3 s de μ-law 8 kHz): se vier maior, algo está errado e não toca. */
const MAX_BYTES = 8000 * 3

/**
 * Áudio da frase de preenchimento, sintetizado UMA vez por processo com a voz configurada e reaproveitado em toda
 * ligação (o agente toca quando a resposta demora). Nunca atrasa nem derruba uma ligação: `get()` devolve o que já
 * está pronto (ou undefined) e `warm()` roda em segundo plano. Falha não é guardada: tenta de novo na próxima.
 */
export class FillerAudioCache {
  private audio: Buffer | undefined
  private pending: Promise<void> | null = null
  constructor(private readonly makeSynth: () => SpeechSynthesizer = resolveStreamTts, private readonly text = FILLER_TEXT) {}

  get(): Buffer | undefined { return this.audio }

  /** Dispara a síntese se ainda não houver áudio nem síntese em curso. Nunca lança. */
  warm(): Promise<void> {
    if (this.audio) return Promise.resolve()
    if (this.pending) return this.pending
    this.pending = (async () => {
      try {
        const ac = new AbortController()
        const parts: Buffer[] = []
        let size = 0
        for await (const chunk of this.makeSynth().stream(this.text, ac.signal)) {
          size += chunk.length
          if (size > MAX_BYTES) return
          parts.push(chunk)
        }
        if (size > 0) this.audio = Buffer.concat(parts)
      } catch { /* TTS indisponível: segue sem preenchimento */ }
    })().finally(() => { this.pending = null })
    return this.pending
  }

  /** Para troca de voz no painel: a próxima ligação sintetiza de novo. */
  reset(): void { this.audio = undefined }
}

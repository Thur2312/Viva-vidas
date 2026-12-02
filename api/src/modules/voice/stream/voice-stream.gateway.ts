import { Inject, Injectable, Optional, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common'
import { HttpAdapterHost } from '@nestjs/core'
import type { IncomingMessage, Server } from 'http'
import type { Duplex } from 'stream'
import { WebSocketServer } from 'ws'
import { HandoffReason } from '../agent/agent.types'
import { SttProvider } from '../providers/stt'
import { STT } from '../voice.tokens'
import { VoiceService } from '../voice.service'
import { AgentRuntime, AgentRuntimeDeps, buildAgentSession } from './agent-runtime'
import { verifyStreamToken } from './stream-token'
import { streamPathPrefix, tokenFromPath } from './stream-path'
import { voiceEnv } from '../voice.config'
import { FillerAudioCache } from './filler-audio'
import { VoiceLearningService } from '../learning/voice-learning.service'

/** Folga somada ao limite de duração da ligação antes de o gateway fechar o socket (o Twilio corta primeiro). */
export const MAX_DURATION_GRACE_MS = 5_000
/** Sem nenhuma mensagem por este tempo, o socket é fechado (o Twilio manda mídia a cada ~20 ms). */
export const IDLE_TIMEOUT_MS = 30_000

type SessionFactory = (callId: string, send: (json: string) => void, deps: AgentRuntimeDeps) => AgentRuntime

/**
 * Gateway do Twilio Media Streams. Trata SOMENTE o `upgrade` de `<prefixo da base>/voice/stream/<token>`
 * (o `<Stream url>` do Twilio não aceita query string, então o token vai no caminho); qualquer outro upgrade
 * não é tocado. Autoriza ANTES do handshake: token inválido, ligação inexistente/terminada ou de outro modo
 * => 401 e o socket é destruído. Nada de conteúdo ou telefone nos logs.
 *
 * O token é de USO ÚNICO: o upgrade reivindica a ligação por UPDATE atômico (`stream_opened_at`); uma segunda abertura
 * recebe 401. O estado é validado só no upgrade: o Twilio encerra o stream ao fim da ligação e `handoffCall`
 * reconsulta o estado antes de transferir. No evento `start`, o `callSid` precisa bater com o da ligação.
 */
@Injectable()
export class VoiceStreamGateway implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(VoiceStreamGateway.name)
  private wss: any = null
  private server: Server | null = null
  /** Trocável nos testes para injetar dublês de LLM/TTS. */
  sessionFactory: SessionFactory = buildAgentSession
  /** Ociosidade máxima; configurável (testes usam um valor pequeno). */
  idleTimeoutMs = IDLE_TIMEOUT_MS
  /** Duração máxima do socket; padrão = VOICE_AGENT_MAX_SECONDS + folga (testes usam um valor pequeno). */
  maxDurationMs: number | null = null
  /** Ligações com stream aberto: uma conexão por ligação (o token vale 5 min e poderia ser reutilizado). */
  private readonly active = new Set<string>()
  /** Frase de preenchimento pré-sintetizada (voz do painel). Trocável nos testes. */
  fillers = new FillerAudioCache()
  /** Áudio das respostas prontas, compartilhado por todas as ligações do processo. */
  private readonly cannedAudio = new Map<string, Buffer[]>()

  constructor(
    private readonly httpHost: HttpAdapterHost,
    private readonly voice: VoiceService,
    @Inject(STT) private readonly stt: SttProvider,
    @Optional() private readonly learning?: VoiceLearningService,
  ) {}

  onApplicationBootstrap(): void {
    const server = this.httpHost?.httpAdapter?.getHttpServer?.() as Server | undefined
    if (!server) { this.log.warn('Servidor HTTP indisponível: Media Stream desligado'); return }
    this.attach(server)
    void this.fillers.warm() // em segundo plano: sem TTS configurado, só não há preenchimento
  }

  onApplicationShutdown(): void {
    this.server?.off('upgrade', this.onUpgrade)
    this.wss?.close()
  }

  attach(server: Server): void {
    this.server = server
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
    server.on('upgrade', this.onUpgrade)
  }

  private readonly onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    let url: URL
    try { url = new URL(req.url ?? '', 'http://localhost') } catch { return }
    const token = tokenFromPath(url.pathname, streamPathPrefix())
    if (token === undefined) return // caminho que não é do stream: não é nosso
    socket.on('error', () => undefined)
    this.authorize(token).then((claim) => {
      if (!claim) return this.reject(socket)
      const callId = claim.callId
      // Cliente caiu durante a validação: não reserva (o handleUpgrade nem chamaria o callback).
      if (socket.destroyed || !socket.readable || !socket.writable) return socket.destroy()
      // Reserva síncrona (sem await entre a checagem e o add): duas conexões simultâneas não passam juntas.
      if (this.active.has(callId)) return this.reject(socket)
      this.active.add(callId)
      // Libera uma única vez; só quem reservou libera (não derruba a reserva de outra conexão da mesma ligação).
      let released = false
      const release = (): void => { if (!released) { released = true; this.active.delete(callId) } }
      let handedOver = false
      // Se o socket cair antes de o ws assumir, o callback do handleUpgrade nunca roda: libera aqui.
      socket.once('close', () => { if (!handedOver) release() })
      try {
        this.wss.handleUpgrade(req, socket, head, (ws: any) => { handedOver = true; this.onConnection(callId, claim.providerCallSid, claim.learned, ws, release) })
      } catch { release(); this.reject(socket) }
    }).catch(() => this.reject(socket))
  }

  /** callId (+ sid do provedor) autorizado ou null (falha fechado: erro de banco também recusa). Consome o token. */
  private async authorize(token: string | null): Promise<{ callId: string; providerCallSid: string | null; learned: string } | null> {
    const callId = verifyStreamToken(token)
    if (!callId) return null
    try {
      if (this.active.has(callId)) return null
      const claimed = await this.voice.claimAgentStream(callId)
      if (!claimed) return null
      // Aprendizado das objeções: falha ou ausência = prompt base (nunca impede a ligação).
      void this.fillers.warm() // 1ª ligação após trocar a voz/subir: já aquece para as próximas
      const learned = await this.learning?.learnedPrompt().catch(() => '') ?? ''
      return { callId, providerCallSid: claimed.providerCallSid, learned }
    } catch { this.log.error('Consulta da ligação falhou'); return null }
  }

  private reject(socket: Duplex): void {
    try { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n') } catch { /* já fechado */ }
    socket.destroy()
  }

  private onConnection(callId: string, claimedSid: string | null, learned: string, ws: any, release: () => void): void {
    let saved = false
    let runtime: AgentRuntime | null = null
    let idle: ReturnType<typeof setTimeout> | null = null
    let maxTimer: ReturnType<typeof setTimeout> | null = null
    const finish = (): void => {
      if (saved) return
      saved = true
      if (idle) clearTimeout(idle)
      if (maxTimer) clearTimeout(maxTimer)
      release()
      try { runtime?.bridge.close() } catch { this.log.error('Falha ao fechar a ponte') }
      // Aborta o turno em curso (LLM/TTS); o snapshot do histórico sai depois que o turno abortado assentou.
      try { runtime?.session.close() } catch { this.log.error('Falha ao encerrar a sessão') }
      setImmediate(() => {
        const history = runtime ? runtime.session.history.slice() : []
        Promise.resolve().then(() => this.voice.saveAgentTranscript(callId, history)).catch(() => this.log.error('Falha ao salvar a transcrição'))
        Promise.resolve().then(() => this.learning?.recordCall(callId, history)).catch(() => this.log.error('Falha ao registrar objeções'))
      })
      try { if (ws.readyState === ws.OPEN) ws.close() } catch { /* ignora */ }
    }
    const touch = (): void => {
      if (saved) return
      if (idle) clearTimeout(idle)
      idle = setTimeout(() => { this.log.warn('Stream ocioso: encerrando'); finish() }, this.idleTimeoutMs)
      idle.unref?.()
    }
    touch()
    // Teto de duração: o Twilio já corta pelo TimeLimit; este timer cobre o caso de ele não cortar.
    maxTimer = setTimeout(() => { this.log.warn('Duração máxima atingida: encerrando'); finish() }, this.maxDurationMs ?? voiceEnv.agentMaxSeconds() * 1000 + MAX_DURATION_GRACE_MS)
    maxTimer.unref?.()
    const send = (json: string): void => { try { if (ws.readyState === ws.OPEN) ws.send(json) } catch { this.log.error('Falha ao enviar áudio') } }
    try {
      runtime = this.sessionFactory(callId, send, {
        stt: this.stt,
        learnedPrompt: learned,
        fillerAudio: this.fillers.get(),
        cannedAudio: this.cannedAudio,
        onHandoff: (reason: HandoffReason) => {
          // Sem transferência (false) ou com erro: encerra o stream (a ligação cai) em vez de ficar muda.
          Promise.resolve().then(() => this.voice.handoffCall(callId, reason))
            .then((ok) => { if (!ok) { this.log.warn('Passagem ao humano não concluída: encerrando'); finish() } })
            .catch(() => { this.log.error('Falha na passagem ao humano'); finish() })
        },
      })
    } catch { this.log.error('Falha ao montar a sessão do agente'); finish(); return }

    ws.on('message', (raw: Buffer | string) => {
      touch()
      try {
        const msg = typeof raw === 'string' ? raw : Buffer.from(raw as any)
        const parsed = this.parse(msg)
        // O stream precisa pertencer à ligação reivindicada: callSid divergente => fecha sem processar.
        if (parsed?.event === 'start') {
          const sid = parsed.start?.callSid
          if (claimedSid && sid && String(sid) !== claimedSid) { this.log.warn('callSid do stream diverge da ligação: encerrando'); finish(); return }
        }
        runtime!.bridge.handleTwilioMessage(msg)
        if (parsed?.event === 'stop') finish()
      } catch { this.log.error('Falha ao tratar mensagem do stream') }
    })
    ws.on('close', finish)
    ws.on('error', () => { this.log.error('Erro no socket do stream'); finish() })
  }

  private parse(raw: string | Buffer): any {
    try { return JSON.parse(raw.toString()) } catch { return null }
  }
}

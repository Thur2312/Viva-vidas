import { createServer, Server } from 'http'
import { AddressInfo } from 'net'
import { connect } from 'net'
import { WebSocket, WebSocketServer } from 'ws'
import { VoiceStreamGateway } from './voice-stream.gateway'
import { AgentRuntime, buildAgentSession } from './agent-runtime'
import { signStreamToken } from './stream-token'
import { VoiceService } from '../voice.service'
import { TwilioTelephony } from '../telephony/twilio.adapter'

const CALL = '11111111-2222-4333-8444-555555555555'

const fakeStt: any = { id: 'fake', status: () => ({}), transcribe: async () => ({ segments: [{ text: 'quero saber mais sobre planos' }], language: 'pt' }) }
const fakeGenerator: any = { async *stream() { yield 'Olá, tudo bem.' } }
const fakeTts: any = { async *stream() { yield Buffer.from([1, 2, 3, 4]) } }

describe('VoiceStreamGateway', () => {
  let server: Server
  let port: number
  let voice: { claimAgentStream: jest.Mock; handoffCall: jest.Mock; saveAgentTranscript: jest.Mock }
  let gw: VoiceStreamGateway
  let runtimes: AgentRuntime[]
  let otherUpgrade: jest.Mock
  let sockets: Set<{ destroy(): void }>
  const prevKey = process.env.SECRETKEY

  beforeAll(() => { process.env.SECRETKEY = 'segredo-de-teste' })
  afterAll(() => { if (prevKey === undefined) delete process.env.SECRETKEY; else process.env.SECRETKEY = prevKey })

  beforeEach(async () => {
    runtimes = []
    voice = {
      claimAgentStream: jest.fn().mockResolvedValue({ providerCallSid: 'CA1' }),
      handoffCall: jest.fn().mockResolvedValue(true),
      saveAgentTranscript: jest.fn().mockResolvedValue(undefined),
    }
    gw = new VoiceStreamGateway({ httpAdapter: { getHttpServer: () => server } } as any, voice as any, fakeStt)
    gw.sessionFactory = (id, send, deps) => {
      const rt = buildAgentSession(id, send, { ...deps, generator: fakeGenerator, synthesizer: fakeTts })
      jest.spyOn(rt.bridge, 'handleTwilioMessage')
      runtimes.push(rt)
      return rt
    }
    server = createServer()
    sockets = new Set()
    server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
    // Outro "gateway" no mesmo servidor, para provar que o nosso não toca upgrades alheios.
    const other = new WebSocketServer({ noServer: true })
    otherUpgrade = jest.fn()
    server.on('upgrade', (req, socket, head) => {
      if (req.url?.startsWith('/outro')) { otherUpgrade(); other.handleUpgrade(req, socket, head, (ws) => ws.close()) }
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    port = (server.address() as AddressInfo).port
    gw.onApplicationBootstrap()
  })

  afterEach(async () => {
    gw.onApplicationShutdown()
    server.closeAllConnections?.()
    sockets.forEach((x) => x.destroy())
    await new Promise<void>((r) => server.close(() => r()))
  })

  const open = (token: string) => new WebSocket(`ws://127.0.0.1:${port}/voice/stream/${token}`)
  const statusOf = (ws: WebSocket) => new Promise<number>((res) => {
    ws.on('unexpected-response', (_req, r) => res(r.statusCode as number))
    ws.on('open', () => res(101))
    ws.on('error', () => undefined)
  })
  const opened = (ws: WebSocket) => new Promise<void>((res, rej) => { ws.on('open', () => res()); ws.on('error', rej) })
  const closed = (ws: WebSocket) => new Promise<void>((res) => ws.on('close', () => res()))
  const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))
  const startMsg = JSON.stringify({ event: 'start', start: { streamSid: 'MZ1', callSid: 'CA1', customParameters: {} } })
  const mediaMsg = JSON.stringify({ event: 'media', media: { track: 'inbound', payload: Buffer.alloc(160, 0xff).toString('base64') } })

  it('token inválido: 401 antes do handshake e a ligação nem é consultada', async () => {
    expect(await statusOf(open('lixo'))).toBe(401)
    expect(await statusOf(open(''))).toBe(401)
    expect(await statusOf(new WebSocket(`ws://127.0.0.1:${port}/voice/stream`))).toBe(401)
    expect(await statusOf(new WebSocket(`ws://127.0.0.1:${port}/voice/stream/${signStreamToken(CALL)}/extra`))).toBe(401)
    // o formato antigo (query string) não existe mais
    expect(await statusOf(new WebSocket(`ws://127.0.0.1:${port}/voice/stream?t=${signStreamToken(CALL)}`))).toBe(401)
    expect(voice.claimAgentStream).not.toHaveBeenCalled()
  })

  it('token válido mas ligação inexistente/terminada/de outro modo: 401', async () => {
    voice.claimAgentStream.mockResolvedValue(null)
    expect(await statusOf(open(signStreamToken(CALL)))).toBe(401)
    expect(voice.claimAgentStream).toHaveBeenCalledWith(CALL)
  })

  it('erro ao consultar a ligação falha fechado', async () => {
    voice.claimAgentStream.mockRejectedValue(new Error('db'))
    expect(await statusOf(open(signStreamToken(CALL)))).toBe(401)
  })

  it('start e media chegam ao bridge; a saída usa o streamSid do start', async () => {
    const ws = open(signStreamToken(CALL))
    await opened(ws)
    const got: any[] = []
    ws.on('message', (m) => got.push(JSON.parse(m.toString())))
    ws.send(startMsg)
    ws.send(mediaMsg)
    await tick()
    const rt = runtimes[0]
    expect(rt.bridge.handleTwilioMessage).toHaveBeenCalledTimes(2)
    expect(rt.bridge.streamSid).toBe('MZ1')
    await rt.session.finalTranscript('quero saber mais sobre planos')
    await tick()
    expect(got.some((m) => m.event === 'media' && m.streamSid === 'MZ1')).toBe(true)
    ws.close()
    await tick()
  })

  it('stop fecha e salva a transcrição uma única vez (mesmo com close depois)', async () => {
    const ws = open(signStreamToken(CALL))
    await opened(ws)
    ws.send(startMsg)
    await tick()
    await runtimes[0].session.finalTranscript('quero saber mais sobre planos')
    const fechou = closed(ws)
    ws.send(JSON.stringify({ event: 'stop' }))
    await fechou
    await tick()
    expect(voice.saveAgentTranscript).toHaveBeenCalledTimes(1)
    const [id, turns] = voice.saveAgentTranscript.mock.calls[0]
    expect(id).toBe(CALL)
    expect(turns.map((t: any) => t.role)).toEqual(['lead', 'agente'])
  })

  it('queda do socket sem stop também salva, uma vez; falha ao salvar não derruba', async () => {
    voice.saveAgentTranscript.mockRejectedValue(new Error('db'))
    const ws = open(signStreamToken(CALL))
    await opened(ws)
    ws.terminate()
    await tick(60)
    expect(voice.saveAgentTranscript).toHaveBeenCalledTimes(1)
  })

  it('handoff da sessão chama handoffCall com o motivo', async () => {
    const ws = open(signStreamToken(CALL))
    await opened(ws)
    runtimes[0].session.handoff('pedido_do_lead')
    await tick()
    expect(voice.handoffCall).toHaveBeenCalledWith(CALL, 'pedido_do_lead')
    ws.close()
    await tick()
  })

  it('token de USO ÚNICO: a segunda abertura (mesmo depois de fechar a primeira) recebe 401', async () => {
    let usado = false
    voice.claimAgentStream.mockImplementation(async () => { if (usado) return null; usado = true; return { providerCallSid: 'CA1' } })
    const t = signStreamToken(CALL)
    const a = open(t)
    await opened(a)
    const fechou = closed(a)
    a.close()
    await fechou
    await tick()
    expect(await statusOf(open(t))).toBe(401)
    expect(voice.claimAgentStream).toHaveBeenCalledTimes(2)
  })

  it('start com callSid diferente do da ligação fecha o socket e não chega ao bridge', async () => {
    const ws = open(signStreamToken(CALL))
    await opened(ws)
    const fechou = closed(ws)
    ws.send(JSON.stringify({ event: 'start', start: { streamSid: 'MZ1', callSid: 'CAoutro', customParameters: {} } }))
    await fechou
    await tick()
    expect(runtimes[0].bridge.handleTwilioMessage).not.toHaveBeenCalled()
  })

  it('start sem callSid conhecido de um dos lados não bloqueia', async () => {
    voice.claimAgentStream.mockResolvedValue({ providerCallSid: null })
    const ws = open(signStreamToken(CALL))
    await opened(ws)
    ws.send(JSON.stringify({ event: 'start', start: { streamSid: 'MZ1', callSid: 'CAqualquer', customParameters: {} } }))
    await tick()
    expect(runtimes[0].bridge.streamSid).toBe('MZ1')
    ws.close()
    await tick()
  })

  it('duração máxima: o socket é fechado ao atingir o limite, mesmo com mídia chegando', async () => {
    gw.maxDurationMs = 120
    const ws = open(signStreamToken(CALL))
    await opened(ws)
    ws.send(startMsg)
    const timer = setInterval(() => { try { ws.send(mediaMsg) } catch { /* fechado */ } }, 10)
    await closed(ws)
    clearInterval(timer)
    await tick()
    expect(voice.saveAgentTranscript).toHaveBeenCalledTimes(1)
  })

  it('handoff que não transfere (false) encerra o socket; transferido mantém aberto', async () => {
    voice.handoffCall.mockResolvedValue(false)
    const ws = open(signStreamToken(CALL))
    await opened(ws)
    const fechou = closed(ws)
    runtimes[0].session.handoff('pedido_do_lead')
    await fechou
    await tick()
    expect(voice.saveAgentTranscript).toHaveBeenCalledTimes(1)
  })

  it('handoff que transfere (true) não fecha o socket', async () => {
    const ws = open(signStreamToken(CALL))
    await opened(ws)
    runtimes[0].session.handoff('pedido_do_lead')
    await tick(60)
    expect(ws.readyState).toBe(WebSocket.OPEN)
    ws.close()
    await tick()
  })

  describe('ponta a ponta: a URL do TwiML é aceita pelo gateway', () => {
    const prevBase = process.env.VOICE_WEBHOOK_BASE_URL
    afterEach(() => { if (prevBase === undefined) delete process.env.VOICE_WEBHOOK_BASE_URL; else process.env.VOICE_WEBHOOK_BASE_URL = prevBase })

    const twimlUrl = async (base: string): Promise<string> => {
      process.env.VOICE_WEBHOOK_BASE_URL = base
      const db: any = { query: async (sql: string) => (/SELECT/.test(sql) ? { rows: [{ status: 'queued', mode: 'agent', opt_out: false, anonymized_at: null }], rowCount: 1 } : { rows: [], rowCount: 1 }) }
      const settings: any = { get: async () => ({ announcementConfigured: true, announcementVersion: 'v1' }) }
      const svc = new VoiceService(db, new TwilioTelephony(), {} as any, fakeStt, null, settings, {} as any, {} as any, {} as any)
      const xml = await svc.agentInstructions(CALL, db)
      const m = /<Stream url="([^"]+)"/.exec(xml)
      expect(m).not.toBeNull()
      const u = new URL(m![1].replace(/&amp;/g, '&'))
      expect(u.search).toBe('') // o Twilio não aceita query string
      expect(u.protocol).toBe('wss:')
      return `ws://127.0.0.1:${port}${u.pathname}`
    }

    it('base sem prefixo de caminho', async () => {
      const ws = new WebSocket(await twimlUrl('https://voz.exemplo.test'))
      await opened(ws)
      expect(voice.claimAgentStream).toHaveBeenCalledWith(CALL)
      ws.close()
      await tick()
    })

    it('base com prefixo de caminho (M4): monta e valida com o prefixo', async () => {
      const url = await twimlUrl('https://voz.exemplo.test/api/')
      expect(new URL(url).pathname.startsWith('/api/voice/stream/')).toBe(true)
      const ws = new WebSocket(url)
      await opened(ws)
      ws.close()
      await tick()
      expect(voice.claimAgentStream).toHaveBeenCalledTimes(1)
    })
  })

  it('upgrade em outro caminho não é tratado pelo gateway', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/outro`)
    await closed(ws.on('error', () => undefined))
    expect(otherUpgrade).toHaveBeenCalledTimes(1)
    expect(voice.claimAgentStream).not.toHaveBeenCalled()
    expect(runtimes).toHaveLength(0)
  })

  it('upgrade em caminho sem dono fica intocado (sem resposta 401 do gateway)', async () => {
    const resposta = await new Promise<string>((res) => {
      const s = connect(port, '127.0.0.1', () => {
        s.write('GET /nada HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n')
        setTimeout(() => { res(buf); s.destroy() }, 150)
      })
      let buf = ''
      s.on('data', (d) => { buf += d.toString() })
      s.on('error', () => undefined)
    })
    expect(resposta).not.toContain('401')
  })

  it('fechar o socket aborta o turno em curso: sem novas chamadas ao gerador/TTS', async () => {
    let abortou = false
    let chamadasTts = 0
    const gerador: any = {
      async *stream({ signal }: any) {
        yield 'Primeira frase. '
        await new Promise<void>((r) => { signal.addEventListener('abort', () => { abortou = true; r() }); setTimeout(r, 2000) })
        yield 'Segunda frase. '
      },
    }
    const tts: any = { async *stream() { chamadasTts++; yield Buffer.from([1]) } }
    gw.sessionFactory = (id, send, deps) => {
      const rt = buildAgentSession(id, send, { ...deps, generator: gerador, synthesizer: tts })
      runtimes.push(rt)
      return rt
    }
    const ws = open(signStreamToken(CALL))
    await opened(ws)
    ws.send(startMsg)
    await tick()
    const turno = runtimes[0].session.finalTranscript('quero saber mais sobre planos')
    await tick(50)
    const antes = chamadasTts
    ws.send(JSON.stringify({ event: 'stop' }))
    await turno
    await tick(50)
    expect(abortou).toBe(true)
    expect(chamadasTts).toBe(antes)
    expect(voice.saveAgentTranscript).toHaveBeenCalledTimes(1)
  })

  it('segunda conexão simultânea da mesma ligação é recusada; depois de fechar a primeira, uma nova é aceita (se a reivindicação permitir)', async () => {
    const t = signStreamToken(CALL)
    const a = open(t)
    await opened(a)
    expect(await statusOf(open(t))).toBe(401)
    const fechou = closed(a)
    a.close()
    await fechou
    await tick()
    const c = open(t)
    await opened(c)
    c.close()
    await tick()
  })

  it('a ligação sai do conjunto ativo mesmo quando o socket cai com erro', async () => {
    const t = signStreamToken(CALL)
    const a = open(t)
    await opened(a)
    a.terminate()
    await tick(60)
    const c = open(t)
    await opened(c)
    c.close()
    await tick()
  })

  it('socket ocioso é fechado após o tempo limite', async () => {
    gw.idleTimeoutMs = 80
    const ws = open(signStreamToken(CALL))
    await opened(ws)
    await closed(ws)
    await tick()
    expect(voice.saveAgentTranscript).toHaveBeenCalledTimes(1)
  })

  it('cliente que cai durante a validação não deixa a ligação presa', async () => {
    const t = signStreamToken(CALL)
    voice.claimAgentStream.mockImplementationOnce(() => new Promise((r) => setTimeout(() => r({ providerCallSid: 'CA1' }), 120)))
    const resposta = new Promise<void>((res) => {
      const s = connect(port, '127.0.0.1', () => {
        s.write(`GET /voice/stream/${t} HTTP/1.1

Host: x

Connection: Upgrade

Upgrade: websocket

Sec-WebSocket-Version: 13

Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==



`)
        setTimeout(() => { s.destroy(); res() }, 30)
      })
      s.on('error', () => undefined)
    })
    await resposta
    await tick(200)
    expect(runtimes).toHaveLength(0)
    const c = open(t)
    await opened(c)
    c.close()
    await tick()
  })

  it('passa à sessão o áudio de preenchimento pronto e o trecho aprendido', async () => {
    const seen: any[] = []
    const factory = gw.sessionFactory
    gw.sessionFactory = (id, send, deps) => { seen.push(deps); return factory(id, send, deps) }
    gw.fillers = { get: () => Buffer.from([7, 7]), warm: async () => undefined, reset: () => undefined } as any
    ;(gw as any).learning = { learnedPrompt: async () => 'Abordagens que funcionaram', recordCall: jest.fn().mockResolvedValue(0) }
    const ws = open(signStreamToken(CALL))
    await opened(ws)
    expect(seen[0].fillerAudio).toEqual(Buffer.from([7, 7]))
    expect(seen[0].learnedPrompt).toBe('Abordagens que funcionaram')
    ws.close(); await closed(ws)
  })
})

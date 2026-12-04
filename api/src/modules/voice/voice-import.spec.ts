import { INestApplication, ValidationPipe } from '@nestjs/common'
import { APP_GUARD } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import { randomBytes } from 'crypto'
import * as request from 'supertest'
import { AuthModule } from '../auth/auth.module'
import { JwtAuthGuard } from '../auth/jwt-auth.guard'
import { TenantGuard } from '../auth/tenant.guard'
import { RolesGuard } from '../panel-auth/roles.guard'
import { SafeExceptionFilter } from '../panel-auth/security/hardening'
import { signAccessToken } from '../panel-auth/tokens.util'
import { PgService } from '../pilot/pg.service'
import { CryptoService } from '../pilot/compliance/crypto.service'
import { clearSubjectHooks } from '../pilot/compliance/subject-hooks'
import { MAX_AUDIO_BYTES, sniffAudioMime } from './audio-file'
import { DisabledRecordingStorage, R2RecordingStorage, RecordingStorage, resolveRecordingStorage } from './storage/recording-storage'
import { RECORDING_STORAGE } from './voice.tokens'
import { VoiceModule } from './voice.module'
import { VoiceService } from './voice.service'
import { STT } from './voice.tokens'

const SECRET = 'voice-import-secret-' + 'k'.repeat(32)
const LEAD = '11111111-1111-4111-8111-111111111111'
const USERS = { viewer: '33333333-3333-4333-8333-000000000001', manager: '33333333-3333-4333-8333-000000000002' } as const
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 7)])

class FakeDb {
  queries: { sql: string; params: any[] }[] = []
  lead: any
  consent = true
  duplicate = false
  insertError: any = null
  completes = 1
  withAudio: any[] = []
  call: any = null
  transcript: any = null
  claims = 1
  alive = true
  async query(text: string, params: any[] = []) {
    const sql = text.replace(/\s+/g, ' ').trim()
    this.queries.push({ sql, params })
    const ok = (rows: any[] = []) => ({ rows, rowCount: rows.length })
    if (/FROM horizon_agent\.panel_users WHERE id = \$1/.test(sql)) {
      const role = (Object.keys(USERS) as (keyof typeof USERS)[]).find((r) => USERS[r] === params[0])
      return ok(role ? [{ tenant: 'alberto', role, active: true, token_version: 0 }] : [])
    }
    if (/FROM horizon_agent\.leads WHERE id = \$1 AND tenant/.test(sql)) return ok(this.lead ? [this.lead] : [])
    if (/purpose = 'marketing'/.test(sql)) return ok([{ active: null, n: 0 }])
    if (/FROM horizon_agent\.consents WHERE lead_id = \$1 AND purpose = \$2/.test(sql)) return ok(this.consent ? [{}] : [])
    if (/audio_sha256 = \$3/.test(sql)) return ok(this.duplicate ? [{}] : [])
    if (/INSERT INTO horizon_agent\.voice_calls/.test(sql)) {
      if (this.insertError) throw this.insertError
      return { rows: [], rowCount: 1 }
    }
    if (/AS has_recording, l\.opt_out/.test(sql)) return ok(this.call ? [this.call] : [])
    if (/SET transcript_status = 'pending' WHERE id = \$1 AND tenant/.test(sql)) return { rows: [], rowCount: this.claims }
    if (/SELECT id, recording_url_ref, audio_key_enc, audio_mime/.test(sql)) return ok(this.withAudio)
    if (/l\.anonymized_at IS NULL AND \(c\.recording_url_ref/.test(sql)) return ok(this.alive ? [{}] : [])
    if (/INSERT INTO horizon_agent\.voice_transcripts/.test(sql)) { this.transcript = { segments_enc: params[1], contains_sensitive: params[4] }; return { rows: [], rowCount: 1 } }
    if (/SELECT t\.segments_enc, t\.contains_sensitive/.test(sql)) return ok(this.transcript ? [this.transcript] : [])
    if (/SET status = 'completed' WHERE id = \$1 AND audio_key_enc IS NOT NULL/.test(sql)) return { rows: [], rowCount: this.completes }
    if (/SELECT id, recording_url_ref, audio_key_enc FROM horizon_agent\.voice_calls/.test(sql)) return ok(this.withAudio)
    return { rows: [], rowCount: 1 }
  }
  find(re: RegExp) { return this.queries.filter((q) => re.test(q.sql)) }
}

class MemoryStorage implements RecordingStorage {
  objects = new Map<string, Buffer>()
  failPut = false
  failDelete = false
  status() { return { provider: 'memory', configured: true, ready: true, missing: [] } }
  async put(key: string, body: Buffer) { if (this.failPut) throw new Error('falhou'); this.objects.set(key, body) }
  async get(key: string) { return this.objects.get(key)! }
  async delete(key: string) { if (this.failDelete) throw new Error('falhou'); this.objects.delete(key) }
}

describe('Importar gravação (HTTP, banco e storage falsos)', () => {
  const saved = { ...process.env }
  let app: INestApplication
  let db: FakeDb
  let storage: MemoryStorage
  let heard: Buffer[] = []
  const stt = {
    id: 'fake',
    status: () => ({ provider: 'fake', configured: true, ready: true, missing: [] }),
    transcribe: async (audio: Buffer) => {
      heard.push(audio)
      return { language: 'pt', segments: [{ speaker: 's0', text: 'Bom dia', start: 0, end: 1 }, { speaker: 's1', text: 'Quanto custa?', start: 1, end: 2 }] }
    },
  }
  const tok = (role: keyof typeof USERS) => `Bearer ${signAccessToken({ id: USERS[role], tenant: 'alberto', role }, SECRET)}`
  const send = (file: Buffer | null = MP3, fields: Record<string, string> = {}, role: keyof typeof USERS = 'manager') => {
    const r = request(app.getHttpServer()).post('/voice/recordings/import').set('Authorization', tok(role))
    for (const [k, v] of Object.entries({ leadId: LEAD, recordingNoticeConfirmed: 'true', ...fields })) r.field(k, v)
    return file ? r.attach('audio', file, 'conversa.mp3') : r
  }

  beforeAll(async () => {
    process.env.SECRETKEY = SECRET
    process.env.PILOT_DATA_KEY = randomBytes(32).toString('base64')
    db = new FakeDb()
    storage = new MemoryStorage()
    const mod = await Test.createTestingModule({
      imports: [AuthModule, VoiceModule],
      providers: [{ provide: APP_GUARD, useClass: JwtAuthGuard }, { provide: APP_GUARD, useClass: TenantGuard }, { provide: APP_GUARD, useClass: RolesGuard }],
    })
      .overrideProvider(PgService).useValue(db)
      .overrideProvider(RECORDING_STORAGE).useValue(storage)
      .overrideProvider(STT).useValue(stt)
      .compile()
    app = mod.createNestApplication()
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }))
    app.useGlobalFilters(new SafeExceptionFilter())
    await app.init()
  })
  afterAll(async () => { await app.close(); clearSubjectHooks(); process.env = { ...saved } })
  beforeEach(() => {
    Object.assign(db, { queries: [], lead: { id: LEAD, opt_out: false, anonymized_at: null }, consent: true, duplicate: false, insertError: null, completes: 1, withAudio: [], call: null, transcript: null, claims: 1, alive: true })
    heard = []
    storage.objects.clear(); storage.failPut = false; storage.failDelete = false
  })

  it('guarda o áudio cifrado, registra a ligação e audita', async () => {
    const r = await send().expect(201)
    expect(r.body).toMatchObject({ status: 'completed' })
    const [key, body] = [...storage.objects][0]
    expect(key).toBe(`voz/alberto/${r.body.id}`)
    expect(body.includes(MP3)).toBe(false)
    expect(new CryptoService().decryptBytes(body)).toEqual(MP3)
    const insert = db.find(/INSERT INTO horizon_agent\.voice_calls/)[0]
    expect(insert.params[7]).toMatch(/^enc:v1:/)
    expect(insert.params).not.toContain(key)
    expect(db.find(/INSERT INTO horizon_agent\.audit_log/)[0].params[1]).toBe('voice.recording.imported')
  })

  it('exige login com papel manager', async () => {
    await request(app.getHttpServer()).post('/voice/recordings/import').expect(401)
    await send(MP3, {}, 'viewer').expect(403)
    expect(storage.objects.size).toBe(0)
  })

  it.each([
    ['sem confirmar o aviso', MP3, { recordingNoticeConfirmed: 'false' }],
    ['sem arquivo', null, {}],
    ['arquivo que não é áudio', Buffer.from('<html>nada de audio aqui</html>'), {}],
    ['data no futuro', MP3, { recordedAt: '2999-01-01T00:00:00Z' }],
    ['data fora da retenção', MP3, { recordedAt: '2000-01-01T00:00:00Z' }],
  ])('400: %s', async (_n, file, fields) => {
    await send(file as Buffer | null, fields as Record<string, string>).expect(400)
    expect(storage.objects.size).toBe(0)
    expect(db.find(/INSERT INTO horizon_agent\.voice_calls/)).toHaveLength(0)
  })

  it('413: arquivo acima do teto', async () => {
    await send(Buffer.concat([MP3, Buffer.alloc(MAX_AUDIO_BYTES)])).expect(413)
    expect(storage.objects.size).toBe(0)
  })

  it.each([
    ['lead_nao_encontrado', () => { db.lead = null }],
    ['lead_anonimizado', () => { db.lead.anonymized_at = new Date() }],
    ['contato_bloqueado', () => { db.lead.opt_out = true }],
    ['sem_consentimento_atendimento', () => { db.consent = false }],
  ])('422 %s: nada é guardado', async (code, arrange) => {
    arrange()
    const r = await send().expect(422)
    expect(r.body.code).toBe(code)
    expect(storage.objects.size).toBe(0)
  })

  it('409: arquivo repetido, inclusive em envio simultâneo', async () => {
    db.duplicate = true
    await send().expect(409)
    db.duplicate = false
    db.insertError = Object.assign(new Error('dup'), { code: '23505' })
    await send().expect(409)
    expect(storage.objects.size).toBe(0)
  })

  it('falha no storage: marca como falha e só esquece a chave se o objeto saiu', async () => {
    storage.failPut = true
    await send().expect(502)
    expect(db.find(/failure_reason = 'erro_no_armazenamento'/)[0].params[1]).toBe(true)
    db.queries = []
    storage.failDelete = true
    await send().expect(502)
    expect(db.find(/failure_reason = 'erro_no_armazenamento'/)[0].params[1]).toBe(false)
  })

  it('lead eliminado durante o envio: o arquivo é apagado', async () => {
    db.completes = 0
    await send().expect(422)
    expect(storage.objects.size).toBe(0)
  })

  describe('transcrição e análise', () => {
    const ID = '22222222-2222-4222-8222-222222222222'
    const server = () => request(app.getHttpServer())
    const ask = (role: keyof typeof USERS = 'manager') => server().post(`/voice/calls/${ID}/transcribe`).set('Authorization', tok(role))
    const read = (query = '', role: keyof typeof USERS = 'manager') => server().get(`/voice/calls/${ID}/analysis${query}`).set('Authorization', tok(role))
    const seed = () => {
      const c = new CryptoService()
      storage.objects.set('voz/alberto/x', c.encryptBytes(MP3))
      db.call = { has_recording: true, opt_out: false, anonymized_at: null }
      db.withAudio = [{ id: ID, recording_url_ref: null, audio_key_enc: c.encrypt('voz/alberto/x'), audio_mime: 'audio/mpeg', transcript_status: 'pending' }]
    }
    const settle = () => new Promise((r) => setTimeout(r, 50))

    it('decifra o áudio, transcreve, guarda cifrado e entrega a leitura', async () => {
      seed()
      await ask().expect(202)
      await settle()
      expect(heard).toEqual([MP3])
      expect(db.transcript.segments_enc).toMatch(/^enc:v1:/)
      const first = await read().expect(200)
      expect(first.body).toMatchObject({ leadSpeaker: null, lead: null })
      const r = await read('?leadSpeaker=s1').expect(200)
      expect(r.body.lead.questions).toEqual(['Quanto custa?'])
    })

    it('titular anonimizado durante a transcrição: nada é guardado', async () => {
      seed()
      db.alive = false
      await ask().expect(202)
      await settle()
      expect(db.transcript).toBeNull()
    })

    it('papéis e recusas', async () => {
      seed()
      await ask('viewer').expect(403)
      await read('', 'viewer').expect(403)
      await read().expect(404)
      db.claims = 0
      await ask().expect(409)
      db.call.opt_out = true
      await ask().expect(422)
      db.call = { has_recording: false, opt_out: false, anonymized_at: null }
      await ask().expect(422)
      db.call = null
      await ask().expect(404)
      await settle()
      expect(heard).toHaveLength(0)
    })
  })

  describe('LGPD', () => {
    const seed = () => {
      storage.objects.set('voz/alberto/x', Buffer.from('a'))
      db.withAudio = [{ id: 'x', recording_url_ref: null, audio_key_enc: new CryptoService().encrypt('voz/alberto/x') }]
    }
    const hook = () => app.get(VoiceService).subjectHook()

    it.each(['anonymizeLead', 'eraseLead'] as const)('%s apaga o objeto e zera chave e hash', async (name) => {
      seed()
      await hook()[name]!(LEAD, {} as any, db as any)
      expect(storage.objects.size).toBe(0)
      expect(db.find(/SET audio_key_enc = NULL, audio_sha256 = NULL/)).toHaveLength(1)
    })

    it('eliminação falha se o storage falhar, mantendo a referência', async () => {
      seed()
      storage.failDelete = true
      await expect(hook().eraseLead!(LEAD, {} as any, db as any)).rejects.toThrow()
      expect(db.find(/SET audio_key_enc = NULL, audio_sha256 = NULL/)).toHaveLength(0)
    })

    it('retenção apaga o que venceu', async () => {
      seed()
      const out = await hook().purgeExpired!(new Date(), {} as any, db as any)
      expect(out).toMatchObject({ voiceRecordings: 1, voiceRecordingsFailed: 0 })
      expect(storage.objects.size).toBe(0)
    })
  })
})

describe('armazenamento e formato', () => {
  const saved = { ...process.env }
  afterEach(() => { process.env = { ...saved } })

  it('sem as variáveis (ou sem https) fica desligado e apagar falha alto', async () => {
    for (const k of Object.keys(process.env)) if (k.startsWith('VOICE_R2_')) delete process.env[k]
    expect(resolveRecordingStorage().status().ready).toBe(false)
    Object.assign(process.env, { VOICE_R2_ENDPOINT: 'http://x.test', VOICE_R2_BUCKET: 'b', VOICE_R2_ACCESS_KEY_ID: 'a', VOICE_R2_SECRET_ACCESS_KEY: 's' })
    expect(resolveRecordingStorage().status().ready).toBe(false)
    process.env.VOICE_R2_ENDPOINT = 'https://x.test'
    expect(resolveRecordingStorage().status().ready).toBe(true)
    await expect(new DisabledRecordingStorage().delete()).rejects.toThrow('não configurado')
  })

  it('R2 envia sem ACL (bucket privado)', async () => {
    const sent: any[] = []
    await new R2RecordingStorage('b', { send: async (c: any) => { sent.push(c.input) } }).put('k', Buffer.from('a'))
    expect(sent[0]).toMatchObject({ Bucket: 'b', Key: 'k' })
    expect(sent[0].ACL).toBeUndefined()
  })

  it('reconhece o tipo pelo conteúdo', () => {
    const b = (s: string) => Buffer.from(s.padEnd(16, '.'), 'latin1')
    expect(sniffAudioMime(b('ID3'))).toBe('audio/mpeg')
    expect(sniffAudioMime(b('RIFF0000WAVE'))).toBe('audio/wav')
    expect(sniffAudioMime(b('0000ftypM4A '))).toBe('audio/mp4')
    expect(sniffAudioMime(b('OggS'))).toBe('audio/ogg')
    expect(sniffAudioMime(b('%PDF-1.7'))).toBeNull()
  })

  it('arquivo cifrado adulterado ou em claro é recusado', () => {
    process.env.PILOT_DATA_KEY = randomBytes(32).toString('base64')
    const c = new CryptoService()
    const sealed = c.encryptBytes(MP3)
    sealed[sealed.length - 1] ^= 1
    expect(() => c.decryptBytes(sealed)).toThrow()
    expect(() => c.decryptBytes(MP3)).toThrow('malformado')
  })
})

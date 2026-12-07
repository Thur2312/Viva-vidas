import { randomBytes } from 'crypto'
import { Client } from 'pg'
import { AuditService } from '../pilot/compliance/audit.service'
import { ConsentService } from '../pilot/compliance/consent.service'
import { CryptoService } from '../pilot/compliance/crypto.service'
import { DataSubjectService } from '../pilot/compliance/data-subject.service'
import { clearSubjectHooks } from '../pilot/compliance/subject-hooks'
import { DisabledTts } from './providers/tts'
import { SttProvider } from './providers/stt'
import { RecordingStorage } from './storage/recording-storage'
import { TelephonyAdapter } from './telephony/telephony.types'
import { VoiceAnalysisService } from './voice-analysis.service'
import { VoiceImportService } from './voice-import.service'
import { VoiceSettingsService } from './voice-settings.service'
import { VoiceService } from './voice.service'

// Banco real, SEMPRE dentro de uma transação com ROLLBACK, tenant `teste_rollback`. Sem PILOT_TEST_DATABASE_URL: ignorada.
// Armazenamento e transcrição são dublês: nenhum arquivo sai da máquina. Cobre o SQL novo da migration 015.
const url = process.env.PILOT_TEST_DATABASE_URL
const d = url ? describe : describe.skip

const NOW = new Date('2026-11-12T13:00:00Z')
const AUDIO = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64, 7)])
const CTX = { actor: 'teste' }

d('Importação de gravação (banco real, com rollback)', () => {
  let client: Client
  let voice: VoiceService
  let importer: VoiceImportService
  let analysis: VoiceAnalysisService
  let consents: ConsentService
  let subjects: DataSubjectService
  let crypto: CryptoService
  let objects: Map<string, Buffer>
  const saved = { ...process.env }
  const db = () => client as any

  const storage: RecordingStorage = {
    status: () => ({ provider: 'memoria', configured: true, ready: true, missing: [] }),
    put: async (key, body) => { objects.set(key, body) },
    get: async (key) => objects.get(key)!,
    delete: async (key) => { objects.delete(key) },
  }
  const stt: SttProvider = {
    id: 'fake',
    status: () => ({ provider: 'fake', configured: true, ready: true, missing: [] }),
    transcribe: async () => ({ language: 'pt', segments: [{ start: 0, end: 4, speaker: 'a', text: 'Posso falar do seu plano?' }, { start: 4, end: 6, speaker: 'b', text: 'Não me ligue mais.' }] }),
  }

  beforeAll(async () => {
    Object.assign(process.env, { PILOT_TENANT: 'teste_rollback', PILOT_DATA_KEY: randomBytes(32).toString('base64'), PILOT_DATA_KEY_VERSION: '1' })
    delete process.env.VOICE_RECORDING_RETENTION_DAYS
    client = new Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
    await client.connect()
  })
  afterAll(async () => { await client.end(); clearSubjectHooks(); process.env = { ...saved } })

  beforeEach(async () => {
    await client.query('BEGIN')
    objects = new Map()
    crypto = new CryptoService()
    const audit = new AuditService(client as any)
    consents = new ConsentService(client as any, audit)
    const settings = new VoiceSettingsService(client as any, audit)
    voice = new VoiceService(client as any, {} as TelephonyAdapter, new DisabledTts(), stt, null, settings, consents, audit, crypto, storage)
    voice.onModuleInit() // registra o gancho de titular/retenção
    importer = new VoiceImportService(client as any, storage, consents, audit, crypto)
    analysis = new VoiceAnalysisService(client as any, stt, voice, audit, crypto)
    subjects = new DataSubjectService(client as any, crypto, consents, audit)
  })
  afterEach(async () => { jest.restoreAllMocks(); await client.query('ROLLBACK'); clearSubjectHooks() })

  async function imported() {
    const leadId = (await client.query(`INSERT INTO horizon_agent.leads (tenant, phone, name) VALUES ('teste_rollback', '5583999990101', 'Lead Importado') RETURNING id`)).rows[0].id as string
    await consents.grant(leadId, { purpose: 'atendimento' }, CTX, db())
    const { id: callId } = await importer.import({ leadId }, { buffer: AUDIO } as any, CTX, db(), NOW)
    return { leadId, callId }
  }
  const callRow = async (id: string) => (await client.query('SELECT * FROM horizon_agent.voice_calls WHERE id = $1', [id])).rows[0]

  /** Roda um comando que deve ser barrado pelo banco, sem abortar a transação do teste. */
  async function rejectedBy(sql: string, params: unknown[]) {
    await client.query('SAVEPOINT s')
    const error = await client.query(sql, params).then(() => null, (e) => e)
    await client.query('ROLLBACK TO SAVEPOINT s')
    return error?.constraint as string | undefined
  }

  /** O pedido agenda a transcrição fora do request; aqui ela é chamada à mão, para o teste não correr contra o ROLLBACK. */
  async function transcribe(callId: string) {
    const run = voice.transcribe.bind(voice)
    const spy = jest.spyOn(voice, 'transcribe').mockResolvedValue('skipped')
    await analysis.requestTranscription(callId, CTX, db())
    await new Promise((resolve) => setImmediate(resolve))
    spy.mockRestore()
    return run(callId, db())
  }

  it('grava a ligação importada, com a referência e o áudio cifrados', async () => {
    const { callId } = await imported()
    const row = await callRow(callId)
    expect(row).toMatchObject({ mode: 'imported', provider: 'import', status: 'completed', recording_consent: true, audio_mime: 'audio/mpeg', audio_bytes: AUDIO.length })
    expect(row.audio_key_enc).toMatch(/^enc:v1:/)
    expect(row.retention_until).not.toBeNull()
    const [sealed] = [...objects.values()]
    expect(sealed.includes(AUDIO)).toBe(false)
  })

  it('o banco barra: áudio sem consentimento, modo desconhecido e o mesmo arquivo duas vezes no lead', async () => {
    const { leadId, callId } = await imported()
    expect(await rejectedBy('UPDATE horizon_agent.voice_calls SET recording_consent = false WHERE id = $1', [callId])).toBe('voice_calls_audio_consent_chk')
    expect(await rejectedBy('UPDATE horizon_agent.voice_calls SET consent_basis = NULL WHERE id = $1', [callId])).toBe('voice_calls_audio_consent_chk')
    expect(await rejectedBy(`UPDATE horizon_agent.voice_calls SET mode = 'outro' WHERE id = $1`, [callId])).toBe('voice_calls_mode_chk')
    expect(await rejectedBy(
      `INSERT INTO horizon_agent.voice_calls (id, tenant, lead_id, direction, provider, status, mode, audio_sha256)
       VALUES (gen_random_uuid(), 'teste_rollback', $1, 'outbound', 'import', 'queued', 'imported', $2)`,
      [leadId, (await callRow(callId)).audio_sha256],
    )).toBe('voice_calls_audio_sha_uidx')
    await expect(importer.import({ leadId }, { buffer: AUDIO } as any, CTX, db(), NOW)).rejects.toMatchObject({ response: { code: 'gravacao_repetida' } })
  })

  it('transcreve uma vez só e analisa o pedido para parar', async () => {
    const { callId } = await imported()
    expect(await transcribe(callId)).toBe('done')
    expect((await callRow(callId)).transcript_status).toBe('done')
    await expect(analysis.requestTranscription(callId, CTX, db())).rejects.toMatchObject({ response: { code: 'transcricao_ja_pedida' } })
    const result = await analysis.analysis(callId, 'b', CTX, db())
    expect(result.lead!.stopRequested).toBe(true)
  })

  it('titular: exportação e anonimização alcançam o áudio e a transcrição', async () => {
    const { leadId, callId } = await imported()
    await transcribe(callId)
    const exported = (await subjects.exportLead(leadId, CTX, db())).extensions.voice as any
    expect(exported.calls[0]).toMatchObject({ has_recording: true, mode: 'imported' })
    expect(JSON.stringify(exported)).not.toMatch(/enc:v1|voz\/teste_rollback/)

    await subjects.anonymizeLead(leadId, CTX, {}, db())
    expect(objects.size).toBe(0)
    const row = await callRow(callId)
    expect(row).toMatchObject({ audio_key_enc: null, audio_sha256: null, transcript_status: 'none' })
    expect(row.audio_deleted_at).not.toBeNull()
  })

  it('titular: eliminação apaga o arquivo antes de a linha cair', async () => {
    const { leadId, callId } = await imported()
    await subjects.eraseLead(leadId, CTX, db())
    expect(objects.size).toBe(0)
    expect(await callRow(callId)).toBeUndefined()
  })

  it('retenção: áudio vencido é apagado', async () => {
    const { callId } = await imported()
    await voice.subjectHook().purgeExpired!(new Date(NOW.getTime() + 400 * 86_400_000), CTX, db())
    expect(objects.size).toBe(0)
    expect((await callRow(callId)).audio_key_enc).toBeNull()
  })
})

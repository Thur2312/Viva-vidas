import { randomBytes } from 'crypto'
import { Client } from 'pg'
import { AuditService } from '../pilot/compliance/audit.service'
import { ConsentService } from '../pilot/compliance/consent.service'
import { CryptoService } from '../pilot/compliance/crypto.service'
import { DataSubjectService } from '../pilot/compliance/data-subject.service'
import { clearSubjectHooks } from '../pilot/compliance/subject-hooks'
import { activePhoneBlock } from './contact-block.rules'
import { ContactBlockService } from './contact-block.service'
import { DisabledStt } from './providers/stt'
import { DisabledTts } from './providers/tts'
import { TwilioTelephony } from './telephony/twilio.adapter'
import { VoiceSettingsService } from './voice-settings.service'
import { VoiceService } from './voice.service'

// Banco real, SEMPRE dentro de uma transação com ROLLBACK, tenant `teste_rollback`. Sem PILOT_TEST_DATABASE_URL: ignorada.
const url = process.env.PILOT_TEST_DATABASE_URL
const d = url ? describe : describe.skip

const NOW = new Date('2026-11-12T13:00:00Z')
const LATER = new Date('2027-02-11T13:00:00Z') // quinta, depois de a pausa de 2 meses vencer
const PHONE = '5583999990201'
const CTX = { actor: 'teste' }

d('Pausa e bloqueio de telefone (banco real, com rollback)', () => {
  let client: Client
  let voice: VoiceService
  let blocks: ContactBlockService
  let consents: ConsentService
  let subjects: DataSubjectService
  let crypto: CryptoService
  let sid = 0
  const saved = { ...process.env }
  const db = () => client as any

  beforeAll(async () => {
    Object.assign(process.env, {
      PILOT_TENANT: 'teste_rollback', PILOT_DATA_KEY: randomBytes(32).toString('base64'), PILOT_DATA_KEY_VERSION: '1',
      TWILIO_ACCOUNT_SID: 'AC' + 'b'.repeat(32), TWILIO_AUTH_TOKEN: 'tok', TWILIO_VOICE_NUMBER: '+5511999990000',
      VOICE_WEBHOOK_BASE_URL: 'https://voz.exemplo.test', VOICE_OPERATOR_PHONE: '+5583988887777',
    })
    delete process.env.VOICE_DNC_ENABLED
    client = new Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
    await client.connect()
  })
  afterAll(async () => { await client.end(); clearSubjectHooks(); process.env = { ...saved } })

  beforeEach(async () => {
    await client.query('BEGIN')
    crypto = new CryptoService()
    const audit = new AuditService(client as any)
    consents = new ConsentService(client as any, audit)
    const settings = new VoiceSettingsService(client as any, audit)
    const telephony = new TwilioTelephony(async () => ({ ok: true, status: 201, json: async () => ({ sid: 'CA' + String(++sid).padStart(32, '0'), status: 'queued' }) }))
    voice = new VoiceService(client as any, telephony, new DisabledTts(), new DisabledStt(), null, settings, consents, audit, crypto)
    voice.onModuleInit()
    blocks = new ContactBlockService(client as any, audit, crypto)
    subjects = new DataSubjectService(client as any, crypto, consents, audit)
    await settings.put({ announcementText: 'Esta ligação pode ser gravada para fins de atendimento.', callWindow: { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '23:59', tz: 'America/Sao_Paulo' } }, CTX, db())
  })
  afterEach(async () => { await client.query('ROLLBACK'); clearSubjectHooks() })

  async function lead() {
    const id = (await client.query(`INSERT INTO horizon_agent.leads (tenant, phone, name) VALUES ('teste_rollback', $1, 'Lead Pausa') RETURNING id`, [PHONE])).rows[0].id as string
    await consents.grant(id, { purpose: 'atendimento' }, CTX, db())
    return id
  }
  const call = (leadId: string, at = NOW) => voice.placeCall(leadId, CTX, db(), at)
  const refusedWith = (code: string) => ({ response: { code } })

  it('pausa recusa a ligação até vencer, sem tocar no opt_out', async () => {
    const id = await lead()
    const block = await blocks.create({ leadId: id, kind: 'pausa', source: 'ligacao' }, CTX, db(), NOW)
    expect(block.notice).toContain('até 12/01/2027')
    await expect(call(id)).rejects.toMatchObject(refusedWith('telefone_em_pausa'))
    expect((await client.query('SELECT opt_out FROM horizon_agent.leads WHERE id = $1', [id])).rows[0].opt_out).toBe(false)
    expect((await consents.canContact({ id, opt_out: false }, db())).allowed).toBe(true) // o WhatsApp segue liberado
    await expect(call(id, LATER)).resolves.toMatchObject({ status: 'queued' })
  })

  it('bloqueio não vence, não aceita repetição e só cai quando desfeito', async () => {
    const id = await lead()
    const block = await blocks.create({ leadId: id, kind: 'bloqueio', source: 'mensagem' }, CTX, db(), NOW)
    await expect(call(id, LATER)).rejects.toMatchObject(refusedWith('telefone_bloqueado'))
    await expect(blocks.create({ leadId: id, kind: 'pausa', source: 'outro' }, CTX, db(), NOW)).rejects.toMatchObject(refusedWith('ja_bloqueado'))
    await blocks.revoke(block.id, 'registrado_por_engano', CTX, db())
    await expect(call(id)).resolves.toMatchObject({ status: 'queued' })
    expect((await blocks.list(id, db()))[0].revoked_at).not.toBeNull()
  })

  it('o bloqueio sobrevive à eliminação e vale para um cadastro novo do mesmo número', async () => {
    const id = await lead()
    await blocks.create({ leadId: id, kind: 'bloqueio', source: 'ligacao' }, CTX, db(), NOW)
    await subjects.eraseLead(id, CTX, db())
    expect(await activePhoneBlock(db(), 'teste_rollback', '00000000-0000-4000-8000-000000000000', crypto.hashPhone(PHONE), NOW)).toBe('bloqueio')
    await expect(call(await lead())).rejects.toMatchObject(refusedWith('telefone_bloqueado'))
  })

  it('aviso é registrado uma vez; a exportação do titular inclui o pedido', async () => {
    const id = await lead()
    const block = await blocks.create({ leadId: id, kind: 'pausa', source: 'ligacao', months: 1 }, CTX, db(), NOW)
    expect((await blocks.list(id, db()))[0].notice).toBe(block.notice)
    await blocks.markNoticeSent(block.id, CTX, db())
    expect((await blocks.list(id, db()))[0].notice).toBeNull()
    await expect(blocks.markNoticeSent(block.id, CTX, db())).rejects.toMatchObject(refusedWith('aviso_ja_registrado'))
    const exported = (await subjects.exportLead(id, CTX, db())).extensions.voice as any
    expect(exported.contactBlocks[0]).toMatchObject({ kind: 'pausa', source: 'ligacao' })
    expect(JSON.stringify(exported.contactBlocks)).not.toContain(crypto.hashPhone(PHONE))
  })

  it('o banco barra pausa sem data e bloqueio com data', async () => {
    const insert = async (kind: string, until: Date | null) => {
      await client.query('SAVEPOINT s')
      const e = await client.query(
        `INSERT INTO horizon_agent.contact_blocks (tenant, phone_hash, kind, until, source, created_by) VALUES ('teste_rollback', 'h', $1, $2, 'outro', 'teste')`,
        [kind, until],
      ).then(() => null, (err) => err)
      await client.query('ROLLBACK TO SAVEPOINT s')
      return e?.constraint
    }
    expect(await insert('pausa', null)).toBe('contact_blocks_until_chk')
    expect(await insert('bloqueio', NOW)).toBe('contact_blocks_until_chk')
  })
})

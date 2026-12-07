import { BadGatewayException, BadRequestException, ConflictException, Inject, Injectable, Logger, Optional, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common'
import { createHash, randomUUID } from 'crypto'
import { Db, PgService } from '../pilot/pg.service'
import { AuditService, RequestCtx } from '../pilot/compliance/audit.service'
import { ConsentService } from '../pilot/compliance/consent.service'
import { CryptoService } from '../pilot/compliance/crypto.service'
import { sniffAudioMime, UploadedAudio } from './audio-file'
import { RecordingStorage } from './storage/recording-storage'
import { RECORDING_STORAGE } from './voice.tokens'
import { voiceEnv } from './voice.config'
import { gateMessage } from './voice-gates'

const DAY = 86_400_000
const CLOCK_SKEW_MS = 5 * 60_000
const CONSENT_BASIS = 'declarado_na_importacao'

export interface ImportRecordingInput { leadId: string; recordedAt?: string }

type RefusalCode = 'lead_nao_encontrado' | 'lead_anonimizado' | 'contato_bloqueado' | 'sem_consentimento_atendimento'

/**
 * Importa a gravação de uma conversa feita fora do sistema. Ordem proposital: a linha (com a chave do objeto)
 * é criada ANTES do envio ao storage, para nunca existir arquivo que a eliminação LGPD não consiga encontrar.
 */
@Injectable()
export class VoiceImportService {
  private readonly log = new Logger(VoiceImportService.name)

  constructor(
    @Optional() @Inject(PgService) private readonly pg: PgService,
    @Inject(RECORDING_STORAGE) private readonly storage: RecordingStorage,
    private readonly consents: ConsentService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
  ) {}

  async import(input: ImportRecordingInput, file: UploadedAudio | undefined, ctx: RequestCtx, db: Db = this.pg, now = new Date()) {
    const st = this.storage.status()
    if (!st.ready) throw new ServiceUnavailableException({ code: 'armazenamento_nao_configurado', message: 'O armazenamento de gravações não está configurado.', missing: st.missing })
    if (!file?.buffer?.length) throw new BadRequestException({ code: 'arquivo_ausente', message: 'Envie o arquivo de áudio no campo "audio".' })
    const mime = sniffAudioMime(file.buffer)
    if (!mime) throw new BadRequestException({ code: 'formato_nao_aceito', message: 'Formato não aceito. Use mp3, wav, m4a ou ogg.' })

    const recordedAt = input.recordedAt ? new Date(input.recordedAt) : now
    if (Number.isNaN(recordedAt.getTime()) || recordedAt.getTime() > now.getTime() + CLOCK_SKEW_MS) {
      throw new BadRequestException({ code: 'data_invalida', message: 'A data da gravação é inválida ou está no futuro.' })
    }
    const retentionUntil = new Date(recordedAt.getTime() + voiceEnv.recordingRetentionDays() * DAY)
    if (retentionUntil <= now) throw new BadRequestException({ code: 'fora_da_retencao', message: 'A gravação é mais antiga que o prazo de guarda e não pode ser importada.' })

    const lead = (await db.query(`SELECT id, opt_out, anonymized_at FROM horizon_agent.leads WHERE id = $1 AND tenant = $2`, [input.leadId, voiceEnv.tenant()])).rows[0]
    if (!lead) return this.refuse(ctx, 'lead_nao_encontrado', input.leadId, db)
    if (lead.anonymized_at) return this.refuse(ctx, 'lead_anonimizado', input.leadId, db)
    if (!(await this.consents.canContact(lead, db)).allowed) return this.refuse(ctx, 'contato_bloqueado', input.leadId, db)
    if (!(await this.consents.hasActive(lead.id, 'atendimento', db))) return this.refuse(ctx, 'sem_consentimento_atendimento', input.leadId, db)

    const sha = createHash('sha256').update(file.buffer).digest('hex')
    const existing = await db.query(`SELECT 1 FROM horizon_agent.voice_calls WHERE tenant = $1 AND lead_id = $2 AND audio_sha256 = $3`, [voiceEnv.tenant(), lead.id, sha])
    if (existing.rowCount) throw duplicated()

    const sealed = this.crypto.encryptBytes(file.buffer) // sem PILOT_DATA_KEY falha aqui, antes de gravar qualquer coisa
    const callId = randomUUID()
    const key = `voz/${voiceEnv.tenant()}/${callId}`
    try {
      await db.query(
        `INSERT INTO horizon_agent.voice_calls (id, tenant, lead_id, direction, operator_user_id, provider, status, mode, requested_at, started_at, answered_at,
           recording_consent, consent_basis, retention_until, audio_key_enc, audio_sha256, audio_mime, audio_bytes)
         VALUES ($1, $2, $3, 'outbound', $4, 'import', 'queued', 'imported', $5, $5, $5, true, $6, $7, $8, $9, $10, $11)`,
        [callId, voiceEnv.tenant(), lead.id, ctx.actor, recordedAt, CONSENT_BASIS, retentionUntil, this.crypto.encrypt(key), sha, mime, file.buffer.length],
      )
    } catch (e: any) {
      if (e?.code === '23505') throw duplicated() // dois envios simultâneos do mesmo arquivo
      throw e
    }

    try {
      await this.storage.put(key, sealed)
    } catch {
      this.log.error('Envio da gravação ao armazenamento falhou') // sem mensagem do SDK: pode conter endereço
      await this.undo(callId, key, db)
      throw new BadGatewayException({ code: 'erro_no_armazenamento', message: 'Não foi possível guardar o áudio. Tente de novo.' })
    }

    // Se o lead foi eliminado ou anonimizado durante o envio, o arquivo recém-criado precisa sair.
    const done = await db.query(`UPDATE horizon_agent.voice_calls SET status = 'completed' WHERE id = $1 AND audio_key_enc IS NOT NULL`, [callId])
    if (!done.rowCount) {
      await this.storage.delete(key)
      throw new UnprocessableEntityException({ code: 'lead_anonimizado', message: gateMessage('lead_anonimizado') })
    }
    await this.audit.log({ ...ctx, action: 'voice.recording.imported', entity: 'voice_call', entityId: callId, details: { leadId: lead.id, bytes: file.buffer.length, mime, consentBasis: CONSENT_BASIS } }, db)
    return { id: callId, status: 'completed' as const }
  }

  /** Marca a importação como falha. Só esquece a chave se o objeto foi mesmo apagado; senão a retenção tenta de novo. */
  private async undo(callId: string, key: string, db: Db) {
    const removed = await this.storage.delete(key).then(() => true, () => false)
    await db.query(
      `UPDATE horizon_agent.voice_calls SET status = 'failed', failure_reason = 'erro_no_armazenamento',
         audio_key_enc = CASE WHEN $2::boolean THEN NULL ELSE audio_key_enc END, audio_sha256 = NULL WHERE id = $1`,
      [callId, removed],
    )
  }

  private async refuse(ctx: RequestCtx, code: RefusalCode, leadId: string, db: Db): Promise<never> {
    await this.audit.log({ ...ctx, action: 'voice.recording.refused', entity: 'lead', entityId: leadId, details: { code } }, db).catch(() => undefined)
    throw new UnprocessableEntityException({ code, message: gateMessage(code) })
  }
}

const duplicated = () => new ConflictException({ code: 'gravacao_repetida', message: 'Este arquivo já foi importado para este lead.' })

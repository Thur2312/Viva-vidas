import { ConflictException, Inject, Injectable, Logger, NotFoundException, Optional, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common'
import { Db, PgService } from '../pilot/pg.service'
import { AuditService, RequestCtx } from '../pilot/compliance/audit.service'
import { CryptoService } from '../pilot/compliance/crypto.service'
import { analyzeConversation } from './analysis/conversation-analysis'
import { SttProvider } from './providers/stt'
import { STT } from './voice.tokens'
import { voiceEnv } from './voice.config'
import { gateMessage } from './voice-gates'
import { VoiceService } from './voice.service'

/** Pedido de transcrição e leitura da conversa. Transcrição é dado potencialmente sensível: tudo é auditado. */
@Injectable()
export class VoiceAnalysisService {
  private readonly log = new Logger(VoiceAnalysisService.name)

  constructor(
    @Optional() @Inject(PgService) private readonly pg: PgService,
    @Inject(STT) private readonly stt: SttProvider,
    private readonly voice: VoiceService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
  ) {}

  /** Reivindica a transcrição (um UPDATE só, para dois cliques não pagarem duas vezes) e a roda fora do request. */
  async requestTranscription(callId: string, ctx: RequestCtx, db: Db = this.pg) {
    const st = this.stt.status()
    if (!st.ready) throw new ServiceUnavailableException({ code: 'transcricao_nao_configurada', message: 'A transcrição não está configurada.', missing: st.missing })
    const row = (await db.query(
      `SELECT (c.recording_url_ref IS NOT NULL OR c.audio_key_enc IS NOT NULL) AS has_recording, l.opt_out, l.anonymized_at
       FROM horizon_agent.voice_calls c JOIN horizon_agent.leads l ON l.id = c.lead_id WHERE c.id = $1 AND c.tenant = $2`,
      [callId, voiceEnv.tenant()],
    )).rows[0]
    if (!row) throw new NotFoundException('Ligação não encontrada')
    if (row.anonymized_at) throw new UnprocessableEntityException({ code: 'lead_anonimizado', message: gateMessage('lead_anonimizado') })
    if (row.opt_out) throw new UnprocessableEntityException({ code: 'contato_bloqueado', message: gateMessage('contato_bloqueado') })
    if (!row.has_recording) throw new UnprocessableEntityException({ code: 'sem_gravacao', message: 'Esta ligação não tem gravação guardada.' })
    const claim = await db.query(
      `UPDATE horizon_agent.voice_calls SET transcript_status = 'pending' WHERE id = $1 AND tenant = $2 AND transcript_status IN ('none','failed','disabled')`,
      [callId, voiceEnv.tenant()],
    )
    if (!claim.rowCount) throw new ConflictException({ code: 'transcricao_ja_pedida', message: 'A transcrição já foi feita ou está em andamento.' })
    await this.audit.log({ ...ctx, action: 'voice.transcript.requested', entity: 'voice_call', entityId: callId, details: { provider: this.stt.id } }, db)
    setImmediate(() => { this.voice.transcribe(callId, db).catch(() => this.log.error('Transcrição falhou')) })
    return { id: callId, transcriptStatus: 'pending' as const }
  }

  async analysis(callId: string, leadSpeaker: string | undefined, ctx: RequestCtx, db: Db = this.pg) {
    const row = (await db.query(
      `SELECT t.segments_enc, t.contains_sensitive FROM horizon_agent.voice_transcripts t
       JOIN horizon_agent.voice_calls c ON c.id = t.call_id WHERE c.id = $1 AND c.tenant = $2`,
      [callId, voiceEnv.tenant()],
    )).rows[0]
    if (!row) throw new NotFoundException({ code: 'sem_transcricao', message: 'Esta ligação ainda não tem transcrição.' })
    const result = analyzeConversation(JSON.parse(this.crypto.decrypt(row.segments_enc)), leadSpeaker)
    await this.audit.log({ ...ctx, action: 'voice.transcript.read', entity: 'voice_call', entityId: callId, details: { via: 'analise' } }, db)
    // Só sugestão: quem registra o bloqueio é uma pessoa, depois de conferir a conversa.
    const suggestedBlock = result.lead?.stopRequested ? 'bloqueio' : result.lead?.signals.includes('sem_interesse') ? 'pausa' : null
    return { ...result, suggestedBlock, containsSensitive: !!row.contains_sensitive }
  }
}

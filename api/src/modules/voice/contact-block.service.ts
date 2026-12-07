import { ConflictException, Injectable, NotFoundException, Optional, Inject, UnprocessableEntityException } from '@nestjs/common'
import { Db, PgService } from '../pilot/pg.service'
import { AuditService, RequestCtx } from '../pilot/compliance/audit.service'
import { CryptoService } from '../pilot/compliance/crypto.service'
import { activePhoneBlock, BlockKind, blockUntil, noticeText } from './contact-block.rules'
import { voiceEnv } from './voice.config'
import { gateMessage } from './voice-gates'

export interface CreateBlockInput { leadId: string; kind: BlockKind; source: string; months?: number; callId?: string }

const COLUMNS = 'id, kind, until, source, call_id, created_by, created_at, notice_sent_at, revoked_at, revoke_reason'

/** Registro de quem pediu para não receber ligação. Não mexe no opt_out: o WhatsApp continua liberado. */
@Injectable()
export class ContactBlockService {
  constructor(
    @Optional() @Inject(PgService) private readonly pg: PgService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
  ) {}

  async create(input: CreateBlockInput, ctx: RequestCtx, db: Db = this.pg, now = new Date()) {
    const tenant = voiceEnv.tenant()
    const lead = (await db.query(`SELECT id, name, phone, anonymized_at FROM horizon_agent.leads WHERE id = $1 AND tenant = $2`, [input.leadId, tenant])).rows[0]
    if (!lead) throw new NotFoundException('Lead não encontrado')
    if (lead.anonymized_at) throw new UnprocessableEntityException({ code: 'lead_anonimizado', message: gateMessage('lead_anonimizado') })
    if (input.callId) {
      const call = await db.query(`SELECT 1 FROM horizon_agent.voice_calls WHERE id = $1 AND lead_id = $2`, [input.callId, lead.id])
      if (!call.rowCount) throw new UnprocessableEntityException({ code: 'ligacao_de_outro_lead', message: 'Esta ligação não é deste lead.' })
    }
    const hash = this.crypto.hashPhone(lead.phone)
    if ((await activePhoneBlock(db, tenant, lead.id, hash, now)) === 'bloqueio') {
      throw new ConflictException({ code: 'ja_bloqueado', message: 'Este número já está bloqueado para ligações, sem prazo.' })
    }
    const until = blockUntil(input.kind, now, input.months)
    const row = (await db.query(
      `INSERT INTO horizon_agent.contact_blocks (tenant, lead_id, phone_hash, kind, until, source, call_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${COLUMNS}`,
      [tenant, lead.id, hash, input.kind, until, input.source, input.callId ?? null, ctx.actor],
    )).rows[0]
    await this.audit.log({ ...ctx, action: 'contact.block.created', entity: 'lead', entityId: lead.id, details: { blockId: row.id, kind: input.kind, source: input.source } }, db)
    return { ...row, notice: noticeText({ name: lead.name, until, contact: process.env.VOICE_NOTICE_CONTACT }) }
  }

  /** O texto do aviso volta enquanto não for marcado como enviado, para não se perder ao fechar a tela. */
  async list(leadId: string, db: Db = this.pg) {
    const rows = (await db.query(`SELECT ${COLUMNS} FROM horizon_agent.contact_blocks WHERE lead_id = $1 AND tenant = $2 ORDER BY created_at DESC LIMIT 100`, [leadId, voiceEnv.tenant()])).rows
    if (!rows.length) return rows
    const lead = (await db.query(`SELECT name FROM horizon_agent.leads WHERE id = $1 AND tenant = $2`, [leadId, voiceEnv.tenant()])).rows[0]
    return rows.map((r: any) => ({
      ...r,
      notice: r.notice_sent_at || r.revoked_at ? null : noticeText({ name: lead?.name, until: r.until, contact: process.env.VOICE_NOTICE_CONTACT }),
    }))
  }

  /** Quem enviou o aviso fica registrado; marcar de novo não sobrescreve o primeiro envio. */
  async markNoticeSent(id: string, ctx: RequestCtx, db: Db = this.pg) {
    const r = await db.query(
      `UPDATE horizon_agent.contact_blocks SET notice_sent_at = now(), notice_sent_by = $3 WHERE id = $1 AND tenant = $2 AND notice_sent_at IS NULL`,
      [id, voiceEnv.tenant(), ctx.actor],
    )
    if (!r.rowCount) throw new ConflictException({ code: 'aviso_ja_registrado', message: 'Bloqueio não encontrado ou aviso já registrado.' })
    await this.audit.log({ ...ctx, action: 'contact.block.notice_sent', entity: 'contact_block', entityId: id }, db)
    return { id, noticeSent: true }
  }

  /** A linha não é apagada: fica a prova do pedido e de quem o desfez. */
  async revoke(id: string, reason: string, ctx: RequestCtx, db: Db = this.pg) {
    const r = await db.query(
      `UPDATE horizon_agent.contact_blocks SET revoked_at = now(), revoked_by = $3, revoke_reason = $4 WHERE id = $1 AND tenant = $2 AND revoked_at IS NULL`,
      [id, voiceEnv.tenant(), ctx.actor, reason],
    )
    if (!r.rowCount) throw new NotFoundException('Bloqueio não encontrado ou já desfeito')
    await this.audit.log({ ...ctx, action: 'contact.block.revoked', entity: 'contact_block', entityId: id, details: { reason } }, db)
    return { id, revoked: true }
  }
}

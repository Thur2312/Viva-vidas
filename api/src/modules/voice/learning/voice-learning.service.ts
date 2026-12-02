import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { ConsentService } from '../../pilot/compliance/consent.service'
import { CryptoService } from '../../pilot/compliance/crypto.service'
import { flagSensitive, redactPii } from '../../pilot/compliance/redaction'
import { Db, PgService } from '../../pilot/pg.service'
import { ChatTurn } from '../agent/agent.types'
import { voiceEnv } from '../voice.config'
import { buildLearnedPrompt, extractObjections, ObjectionCategory, safeForPrompt } from './objections'

/** Quantos exemplos entram no prompt (custo de tokens e latência) e quantos por categoria. */
const MAX_EXAMPLES = 6
const PER_CATEGORY = 2

/**
 * Aprendizado de objeções das ligações do agente. Registra cada objeção ligada à ligação (e à transcrição) e
 * devolve, para as próximas ligações, as respostas que a superaram. Texto só com consentimento `aprendizado_agente`,
 * cifrado e com PII redigida; nunca de conversa com dado sensível. Erros nunca derrubam a ligação.
 */
@Injectable()
export class VoiceLearningService {
  private readonly log = new Logger(VoiceLearningService.name)
  constructor(
    @Optional() @Inject(PgService) private readonly pg: PgService,
    private readonly consents: ConsentService,
    private readonly crypto: CryptoService,
  ) {}

  /** Registra as objeções da conversa. Devolve quantas linhas gravou. Idempotente por (ligação, turno). */
  async recordCall(callId: string, turns: ChatTurn[], db: Db = this.pg): Promise<number> {
    const objections = extractObjections(turns)
    if (!objections.length) return 0
    const lead = (await db.query(
      `SELECT l.id, l.name, l.phone, l.opt_out, l.anonymized_at FROM horizon_agent.voice_calls c JOIN horizon_agent.leads l ON l.id = c.lead_id WHERE c.id = $1 AND c.tenant = $2`,
      [callId, voiceEnv.tenant()],
    )).rows[0]
    if (!lead || lead.opt_out || lead.anonymized_at) return 0
    const mayStoreText = await this.consents.canLearn(lead, db)
    const who = { leadNames: lead.name ? [lead.name] : [], phones: lead.phone ? [lead.phone] : [] }
    let saved = 0
    for (const o of objections) {
      const sensitive = flagSensitive(`${o.leadText} ${o.agentReply ?? ''}`).containsSensitive
      const keepText = mayStoreText && !sensitive
      const leadEnc = keepText ? this.crypto.encrypt(redactPii(o.leadText, who).text) : null
      const replyEnc = keepText && o.agentReply ? this.crypto.encrypt(redactPii(o.agentReply, who).text) : null
      const r = await db.query(
        `INSERT INTO horizon_agent.voice_objections (tenant, call_id, lead_id, turn_index, category, result, lead_text_enc, agent_reply_enc)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (call_id, turn_index) DO NOTHING`,
        [voiceEnv.tenant(), callId, lead.id, o.turnIndex, o.category, o.result, leadEnc, replyEnc],
      )
      saved += r.rowCount ?? 0
    }
    return saved
  }

  /**
   * Trecho do prompt com as respostas que superaram objeções. Prefere as de leads que chegaram a `venda`, depois as
   * mais recentes. Só entram respostas que passam por `safeForPrompt`. Sem nada (ou erro), devolve '' e o agente segue com o prompt base.
   */
  async learnedPrompt(db: Db = this.pg): Promise<string> {
    try {
      const rows = (await db.query(
        `SELECT o.category, o.agent_reply_enc FROM horizon_agent.voice_objections o JOIN horizon_agent.leads l ON l.id = o.lead_id
         WHERE o.tenant = $1 AND o.result = 'superada' AND o.use_in_prompt AND o.agent_reply_enc IS NOT NULL AND l.opt_out = false AND l.anonymized_at IS NULL
         ORDER BY (l.stage = 'venda') DESC, o.created_at DESC LIMIT 60`,
        [voiceEnv.tenant()],
      )).rows
      const perCat = new Map<string, number>()
      const picked: { category: ObjectionCategory; reply: string }[] = []
      for (const r of rows) {
        if (picked.length >= MAX_EXAMPLES) break
        if ((perCat.get(r.category) ?? 0) >= PER_CATEGORY) continue
        let reply: string
        try { reply = this.crypto.decrypt(r.agent_reply_enc) } catch { continue }
        if (!safeForPrompt(reply)) continue
        perCat.set(r.category, (perCat.get(r.category) ?? 0) + 1)
        picked.push({ category: r.category, reply })
      }
      return buildLearnedPrompt(picked)
    } catch { this.log.error('Aprendizado de objeções indisponível'); return '' }
  }
}

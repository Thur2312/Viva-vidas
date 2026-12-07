import { addMonths } from 'date-fns'
import { Db } from '../pilot/pg.service'

export const BLOCK_KINDS = ['pausa', 'bloqueio'] as const
export type BlockKind = (typeof BLOCK_KINDS)[number]
export const BLOCK_SOURCES = ['ligacao', 'mensagem', 'outro'] as const
export const REVOKE_REASONS = ['titular_pediu_contato', 'registrado_por_engano'] as const
export const PAUSE_MONTHS = [1, 2] as const
export const DEFAULT_PAUSE_MONTHS = 2

/** Fim da pausa; null no bloqueio, que não vence. */
export const blockUntil = (kind: BlockKind, now: Date, months: number = DEFAULT_PAUSE_MONTHS): Date | null =>
  kind === 'pausa' ? addMonths(now, months) : null

/**
 * Bloqueio de telefone em vigor, pelo lead OU pelo número (cobre cadastro refeito e lead duplicado).
 * O bloqueio sem prazo tem prioridade sobre a pausa.
 */
export async function activePhoneBlock(db: Db, tenant: string, leadId: string, phoneHash: string, now: Date): Promise<BlockKind | null> {
  const r = await db.query(
    `SELECT kind FROM horizon_agent.contact_blocks
     WHERE tenant = $1 AND channel = 'telefone' AND (lead_id = $2 OR phone_hash = $3) AND revoked_at IS NULL AND (until IS NULL OR until > $4)
     ORDER BY (kind = 'bloqueio') DESC LIMIT 1`,
    [tenant, leadId, phoneHash, now],
  )
  return (r.rows[0]?.kind as BlockKind | undefined) ?? null
}

/** Texto para uma PESSOA enviar. O sistema não envia nada sozinho. */
export function noticeText(i: { name?: string | null; until: Date | null; contact?: string | null }): string {
  const first = i.name?.trim().split(/\s+/)[0]
  const day = i.until && new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo' }).format(i.until)
  return [
    `Olá${first ? `, ${first}` : ''}.`,
    day ? `Conforme você pediu, não vamos ligar para você até ${day}.` : 'Conforme você pediu, não vamos mais ligar para você.',
    'Se no futuro quiser receber um estudo para reduzir o custo do seu plano de saúde, é só nos procurar.',
    i.contact?.trim() ? `Contato: ${i.contact.trim()}` : null,
  ].filter(Boolean).join(' ')
}

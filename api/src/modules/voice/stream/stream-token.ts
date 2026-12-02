import { createHmac, timingSafeEqual } from 'crypto'

/** Validade do token do WebSocket: 5 minutos. */
const TTL_MS = 5 * 60 * 1000

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Falha fechado: sem segredo não assina nem valida. */
function segredo(): string {
  const chave = process.env.SECRETKEY
  if (!chave) throw new Error('SECRETKEY ausente')
  return chave
}

function assinar(callId: string, exp: number): string {
  return createHmac('sha256', segredo()).update(`voice-stream:${callId}.${exp}`).digest('hex')
}

/** Gera o token `callId.exp.assinatura` usado na URL do Media Stream. */
export function signStreamToken(callId: string, now: number = Date.now()): string {
  if (!UUID_RE.test(callId)) throw new Error('callId inválido')
  const exp = now + TTL_MS
  return `${callId}.${exp}.${assinar(callId, exp)}`
}

/** Devolve o callId se o token for válido e não expirado; senão null. Nunca lança. */
export function verifyStreamToken(token: string | null | undefined, now: number = Date.now()): string | null {
  try {
    if (typeof token !== 'string') return null
    const partes = token.split('.')
    if (partes.length !== 3) return null
    const [callId, expTxt, assinatura] = partes
    if (!UUID_RE.test(callId) || !/^\d{1,16}$/.test(expTxt)) return null
    const exp = Number(expTxt)
    if (now > exp) return null
    const esperada = Buffer.from(assinar(callId, exp), 'utf8')
    const recebida = Buffer.from(assinatura, 'utf8')
    if (esperada.length !== recebida.length || !timingSafeEqual(esperada, recebida)) return null
    return callId
  } catch {
    return null
  }
}

import { CallPolicy, POLICIES_BY_PREFIX } from './policies'

const E164 = /^\+[1-9]\d{6,14}$/
const PREFIXES = Object.keys(POLICIES_BY_PREFIX).sort((a, b) => b.length - a.length)

function match(e164: string): CallPolicy | null {
  if (typeof e164 !== 'string' || !E164.test(e164)) return null
  const digits = e164.slice(1)
  const p = PREFIXES.find((x) => digits.startsWith(x)) // mais longo primeiro
  return p ? POLICIES_BY_PREFIX[p] : null
}

/** País (ISO-2) pelo prefixo E.164; null se inválido ou sem política cadastrada. */
export function countryOfPhone(e164: string): string | null {
  return match(e164)?.country ?? null
}

/** Política de ligação do país do número; null = país sem política (o portão recusa, falha fechado). */
export function policyFor(e164: string): CallPolicy | null {
  return match(e164)
}

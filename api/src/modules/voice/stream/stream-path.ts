import { voiceEnv } from '../voice.config'

/**
 * O `<Stream url>` do Twilio NÃO aceita query string: o token vai no CAMINHO (`<base>/voice/stream/<token>`).
 * O prefixo de caminho de `VOICE_WEBHOOK_BASE_URL` (ex.: `https://host/api`) faz parte do caminho.
 */
const SUFFIX = '/voice/stream/'

/** Prefixo de caminho do stream, com barra final (ex.: `/api/voice/stream/`). Sem base válida: `/voice/stream/`. */
export function streamPathPrefix(base: string = voiceEnv.webhookBase()): string {
  let prefix = ''
  try { prefix = new URL(base).pathname.replace(/\/+$/, '') } catch { prefix = '' }
  return `${prefix}${SUFFIX}`
}

/** URL wss:// completa do stream para a ligação. */
export function buildStreamUrl(base: string, token: string): string {
  return `${base.replace(/\/+$/, '').replace(/^http/i, 'ws')}${SUFFIX}${token}`
}

/**
 * Extrai o token de um `pathname` de upgrade.
 * - `undefined`: o caminho não é do stream (o gateway não toca no upgrade).
 * - `null`: é do stream, mas sem um único segmento de token (recusa).
 */
export function tokenFromPath(pathname: string, prefix: string = streamPathPrefix()): string | null | undefined {
  if (pathname === prefix.slice(0, -1)) return null
  if (!pathname.startsWith(prefix)) return undefined
  const rest = pathname.slice(prefix.length)
  if (!rest || rest.includes('/')) return null
  try { return decodeURIComponent(rest) } catch { return null }
}

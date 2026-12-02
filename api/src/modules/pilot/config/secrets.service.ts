import { BadRequestException, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common'
import { PgService } from '../pg.service'
import { AuditService, RequestCtx } from '../compliance/audit.service'
import { CryptoService } from '../compliance/crypto.service'

export interface SecretDef {
  name: string
  label: string
  group: 'IA' | 'Voz' | 'Telefonia' | 'Chat' | 'Meta' | 'Acesso' | 'CRM' | 'Agenda'
  hint: string
  /** false = configuração comum (número, URL, provedor): o painel mostra o valor atual. Padrão: segredo. */
  secret?: false
  /** Valores aceitos, quando a lista é fechada. */
  options?: string[]
  placeholder?: string
}

/**
 * Lista fechada: só estes nomes podem ser cadastrados pelo painel.
 * Ficam FORA, de propósito, as chaves de bootstrap que a API precisa antes de ler o banco ou para decifrar
 * o que está nele: DATABASE_URL/PILOT_DATABASE_URL, SECRETKEY (JWT do painel), ENCRYPTION_KEY, PILOT_DATA_KEY*
 * e PILOT_PHONE_SALT. Essas seguem só no ambiente do servidor.
 */
export const SECRET_DEFS: SecretDef[] = [
  { name: 'GEMINI_API_KEY', label: 'Google Gemini', group: 'IA', hint: 'Provedor de IA do agente (padrão atual).' },
  { name: 'ANTHROPIC_API_KEY', label: 'Anthropic (Claude)', group: 'IA', hint: 'Provedor de IA alternativo.' },
  { name: 'ELEVENLABS_API_KEY', label: 'ElevenLabs', group: 'Voz', hint: 'Voz sintética e, sem STT próprio, transcrição.' },
  { name: 'TTS_PROVIDER', label: 'Voz sintética: provedor', group: 'Voz', hint: 'Quem escolhe é o cliente. Custo aproximado por minuto de fala (estimativa, confira no provedor): Gemini ~US$ 0,01 · OpenAI ~US$ 0,015 · Google ~US$ 0,03 · ElevenLabs ~US$ 0,04 a 0,06.', secret: false, options: ['gemini', 'openai', 'google', 'elevenlabs', 'local'] },
  { name: 'GEMINI_TTS_VOICE', label: 'Voz Gemini (opcional)', group: 'Voz', hint: 'Nome da voz, ex.: Kore, Puck, Zephyr. Vazio = Kore.', secret: false },
  { name: 'OPENAI_API_KEY', label: 'OpenAI: chave (voz)', group: 'Voz', hint: 'Usada só se o provedor de voz for OpenAI.' },
  { name: 'OPENAI_TTS_VOICE', label: 'Voz OpenAI (opcional)', group: 'Voz', hint: 'Ex.: alloy, nova, shimmer. Vazio = alloy.', secret: false },
  { name: 'GOOGLE_TTS_API_KEY', label: 'Google Cloud TTS: chave', group: 'Voz', hint: 'Chave da API Cloud Text-to-Speech (vozes Chirp 3 HD). Usada só se o provedor de voz for Google.' },
  { name: 'GOOGLE_TTS_VOICE', label: 'Voz Google (opcional)', group: 'Voz', hint: 'Ex.: pt-BR-Chirp3-HD-Aoede. Vazio = Aoede.', secret: false },
  { name: 'VOICESTUDIO_URL', label: 'Voz local (VoiceStudio): endereço', group: 'Voz', hint: 'Usada só se o provedor de voz for local. http:// ou https://, sem barra final e sem usuário/senha.', secret: false, placeholder: 'http://127.0.0.1:8000' },
  { name: 'VOICESTUDIO_API_KEY', label: 'Voz local (VoiceStudio): chave (opcional)', group: 'Voz', hint: 'Só é exigida do servidor quando a API não está na mesma máquina.' },
  { name: 'VOICESTUDIO_VOICE', label: 'Voz local (opcional)', group: 'Voz', hint: 'Nome da voz no VoiceStudio. Vazio = default.', secret: false },
  { name: 'ELEVENLABS_VOICE_ID', label: 'ElevenLabs: Voice ID', group: 'Voz', hint: 'No ElevenLabs: Voices, escolha a voz e copie o Voice ID.', secret: false },
  { name: 'ELEVENLABS_MODEL_ID', label: 'ElevenLabs: modelo (opcional)', group: 'Voz', hint: 'Deixe vazio para usar o padrão.', secret: false },
  { name: 'STT_PROVIDER', label: 'Transcrição: provedor', group: 'Voz', hint: 'elevenlabs ou openai (API compatível). Vazio = sem transcrição.', secret: false, options: ['elevenlabs', 'openai'] },
  { name: 'STT_API_KEY', label: 'Transcrição (STT): chave', group: 'Voz', hint: 'No ElevenLabs serve a mesma chave da voz.' },
  { name: 'STT_BASE_URL', label: 'Transcrição: URL base (opcional)', group: 'Voz', hint: 'Só para provedor OpenAI-compatível. https://...', secret: false, placeholder: 'https://api.openai.com' },
  { name: 'STT_MODEL', label: 'Transcrição: modelo (opcional)', group: 'Voz', hint: 'Deixe vazio para usar o padrão.', secret: false },
  { name: 'TWILIO_ACCOUNT_SID', label: 'Twilio Account SID', group: 'Telefonia', hint: 'Começa com AC.' },
  { name: 'TWILIO_AUTH_TOKEN', label: 'Twilio Auth Token', group: 'Telefonia', hint: 'Token de autenticação da conta Twilio. Trate como senha.' },
  { name: 'TWILIO_VOICE_NUMBER', label: 'Twilio: número de saída', group: 'Telefonia', hint: 'Formato +55… Números do Brasil exigem Regulatory Bundle aprovado.', secret: false, placeholder: '+5511999999999' },
  { name: 'VOICE_WEBHOOK_BASE_URL', label: 'URL pública da API (webhooks)', group: 'Telefonia', hint: 'HTTPS, sem barra final, alcançável pelo Twilio.', secret: false, placeholder: 'https://horizon-api.exemplo.io' },
  { name: 'VOICE_OPERATOR_PHONE', label: 'Celular do operador', group: 'Telefonia', hint: 'Quem atende primeiro. Formato +55DDDNÚMERO.', secret: false, placeholder: '+5583999999999' },
  { name: 'CRM_PROVIDER', label: 'CRM: provedor', group: 'CRM', hint: 'Escolha pipedrive para ligar o envio dos leads ao CRM.', secret: false, options: ['pipedrive'] },
  { name: 'PIPEDRIVE_DOMAIN', label: 'Pipedrive: subdomínio', group: 'CRM', hint: 'A parte antes de .pipedrive.com (ex.: alberto).', secret: false, placeholder: 'alberto' },
  { name: 'PIPEDRIVE_API_TOKEN', label: 'Pipedrive: token da API', group: 'CRM', hint: 'No Pipedrive: Configurações pessoais > Preferências > API. Trate como senha.' },
  { name: 'PIPEDRIVE_STAGE_MAP', label: 'Pipedrive: etapas do funil (opcional)', group: 'CRM', hint: 'JSON com o número da etapa de cada fase. Vazio = sem etapa.', secret: false, placeholder: '{"qualificado":12,"reuniao_marcada":13,"compareceu":14}' },
  { name: 'CALENDAR_PROVIDER', label: 'Agenda: provedor', group: 'Agenda', hint: 'Escolha google para ligar a agenda do agente.', secret: false, options: ['google'] },
  { name: 'GOOGLE_CLIENT_ID', label: 'Google: Client ID', group: 'Agenda', hint: 'Google Cloud > APIs e serviços > Credenciais > ID do cliente OAuth (aplicativo da Web).', secret: false },
  { name: 'GOOGLE_CLIENT_SECRET', label: 'Google: Client Secret', group: 'Agenda', hint: 'Da mesma credencial OAuth. Trate como senha.' },
  { name: 'GOOGLE_REFRESH_TOKEN', label: 'Google: permissão permanente', group: 'Agenda', hint: 'Preenchida sozinha ao clicar em "Conectar Google Agenda". Não precisa digitar.' },
  { name: 'GOOGLE_CALENDAR_ID', label: 'Google: agenda (opcional)', group: 'Agenda', hint: 'E-mail da agenda ou "primary" (a principal da conta que autorizou).', secret: false, placeholder: 'primary' },
  { name: 'API_PUBLIC_URL', label: 'Endereço público desta API', group: 'Agenda', hint: 'HTTPS, sem barra final. Usado no retorno do Google (OAuth).', secret: false, placeholder: 'https://horizon-api.exemplo.io' },
  { name: 'PANEL_PUBLIC_URL', label: 'Endereço do painel (opcional)', group: 'Agenda', hint: 'Para onde voltar depois de conectar. HTTPS, sem barra final.', secret: false, placeholder: 'https://painel.exemplo.io' },
  { name: 'CHAT_BRIDGE_KEY', label: 'Chave da ponte do chat', group: 'Chat', hint: 'Autoriza o envio de mensagens pelo chat (API → chat).' },
  { name: 'PILOT_API_KEY', label: 'Chave de ingestão do piloto', group: 'Chat', hint: 'O chat usa esta chave para enviar mensagens à API (chat → API).' },
  { name: 'FB_APP_ID', label: 'Meta: App ID', group: 'Meta', hint: 'ID do aplicativo Meta.' },
  { name: 'FB_APP_SECRET', label: 'Meta: App Secret', group: 'Meta', hint: 'Segredo do aplicativo Meta (OAuth e assinatura).' },
  { name: 'WHATSAPP_WEBHOOK_VERIFY_TOKEN', label: 'WhatsApp: token do webhook', group: 'Meta', hint: 'Token de verificação do webhook do WhatsApp.' },
  { name: 'META_LEADS_WEBHOOK_VERIFY_TOKEN', label: 'Meta Leads: token do webhook', group: 'Meta', hint: 'Token de verificação do webhook de leads.' },
]

const NAMES = new Set(SECRET_DEFS.map((d) => d.name))
const VALUE_RE = /^[\x21-\x7e]{4,400}$/ // ASCII visível, sem espaços
const PHONE_RE = /^\+\d{10,15}$/
const URL_RE = /^https:\/\/[A-Za-z0-9.-]+(?::\d{2,5})?(?:\/[^\s?#]*)?$/
const LOOSE_RE = /^[\x20-\x7e]{1,120}$/ // configuração comum: ASCII, até 120

/** Valida e normaliza o valor conforme o tipo do campo; lança 400 com mensagem em pt-BR. */
export function checkValue(def: SecretDef, raw: string): string {
  const v = (raw ?? '').trim()
  if (def.secret !== false) {
    if (!VALUE_RE.test(v)) throw new BadRequestException('Valor inválido: use de 4 a 400 caracteres, sem espaços nem quebras de linha.')
    return v
  }
  if (def.name === 'PIPEDRIVE_STAGE_MAP') {
    let j: unknown
    try { j = JSON.parse(v) } catch { throw new BadRequestException('JSON inválido. Ex.: {"qualificado":12,"reuniao_marcada":13}') }
    const ok = !!j && typeof j === 'object' && !Array.isArray(j) && Object.keys(j as object).length <= 20 && Object.entries(j as Record<string, unknown>).every(([k, n]) => /^[a-z_]{1,40}$/.test(k) && Number.isInteger(n) && (n as number) > 0)
    if (!ok || v.length > 400) throw new BadRequestException('Use um objeto com o número inteiro da etapa de cada fase. Ex.: {"qualificado":12}')
    return JSON.stringify(j)
  }
  if (!LOOSE_RE.test(v)) throw new BadRequestException('Valor inválido: use só caracteres simples, até 120.')
  if (def.name === 'PIPEDRIVE_DOMAIN' && !/^[a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?$/i.test(v)) throw new BadRequestException('Use só o subdomínio (letras, números e hífen), sem .pipedrive.com.')
  if (def.options && !def.options.includes(v.toLowerCase())) throw new BadRequestException(`Valor inválido: use ${def.options.join(' ou ')}.`)
  if (def.options) return v.toLowerCase()
  if (/PHONE|VOICE_NUMBER/.test(def.name) && !PHONE_RE.test(v)) throw new BadRequestException('Telefone inválido: use o formato +55DDDNÚMERO.')
  if (def.name === 'VOICESTUDIO_URL') {
    // Voz local costuma ficar em http na própria máquina; aceita http(s), sem credenciais embutidas.
    const u = v.replace(/\/+$/, '')
    if (!/^https?:\/\/[A-Za-z0-9.-]+(?::\d{2,5})?(?:\/[^\s?#@]*)?$/.test(u)) throw new BadRequestException('Endereço inválido: use http:// ou https://, sem barra final e sem usuário/senha.')
    return u
  }
  if (/_URL$/.test(def.name)) {
    const u = v.replace(/\/+$/, '')
    if (!URL_RE.test(u)) throw new BadRequestException('Endereço inválido: use https://… sem barra final.')
    return u
  }
  return v
}

export interface SecretStatus extends SecretDef {
  /** Só para campos não secretos (secret === false): o valor atual em uso. */
  value: string | null
  configured: boolean
  source: 'painel' | 'ambiente' | null
  last4: string | null
  updatedAt: string | null
}

/**
 * Chaves cadastradas no painel ficam criptografadas no banco e são aplicadas em `process.env`
 * (no boot e a cada alteração), assim todo o código que lê o ambiente passa a enxergá-las sem mudar.
 * O valor do ambiente original é guardado e restaurado se a chave do painel for removida.
 * O painel NUNCA recebe o valor de volta: só "configurada", origem e os 4 últimos caracteres.
 */
@Injectable()
export class SecretsService implements OnModuleInit {
  private readonly log = new Logger(SecretsService.name)
  private readonly crypto: CryptoService
  private readonly envOriginal = new Map<string, string | undefined>()
  private readonly fromPanel = new Set<string>()

  constructor(private readonly pg: PgService, @Optional() private readonly audit?: AuditService, @Optional() crypto?: CryptoService) {
    this.crypto = crypto ?? new CryptoService()
  }

  private tenant() {
    return process.env.PILOT_TENANT || 'alberto'
  }

  async onModuleInit() {
    try {
      await this.hydrate()
    } catch (e: any) {
      // Sem banco/chave de dados no boot não derruba a API: as chaves do ambiente seguem valendo.
      this.log.warn(`Chaves do painel não carregadas: ${e?.message ?? 'erro'}`)
    }
  }

  /** Lê as chaves do banco e as aplica em process.env. */
  async hydrate() {
    const rows = (await this.pg.query(`SELECT name, ciphertext FROM horizon_agent.integration_secrets WHERE tenant = $1`, [this.tenant()])).rows
    for (const r of rows) {
      if (!NAMES.has(r.name)) continue
      try {
        this.apply(r.name, this.crypto.decrypt(r.ciphertext))
      } catch {
        this.log.warn(`Não foi possível decifrar ${r.name} (chave de dados trocada?)`)
      }
    }
  }

  private apply(name: string, value: string) {
    if (!this.envOriginal.has(name)) this.envOriginal.set(name, process.env[name])
    process.env[name] = value
    this.fromPanel.add(name)
  }

  private restore(name: string) {
    const orig = this.envOriginal.get(name)
    if (orig === undefined) delete process.env[name]
    else process.env[name] = orig
    this.fromPanel.delete(name)
    this.envOriginal.delete(name)
  }

  async list(): Promise<SecretStatus[]> {
    const rows = (await this.pg.query(`SELECT name, last4, updated_at FROM horizon_agent.integration_secrets WHERE tenant = $1`, [this.tenant()])).rows
    const byName = new Map(rows.map((r: any) => [r.name, r]))
    return SECRET_DEFS.map((d) => {
      const row: any = byName.get(d.name)
      const env = !!(process.env[d.name] ?? '').trim()
      return {
        ...d,
        value: d.secret === false ? (process.env[d.name] ?? '').trim() || null : null,
        configured: !!row || env,
        source: row ? 'painel' : env ? 'ambiente' : null,
        last4: row?.last4 || null,
        updatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
      }
    })
  }

  async set(name: string, rawValue: string, ctx: RequestCtx) {
    if (!NAMES.has(name)) throw new BadRequestException('Chave desconhecida.')
    const def = SECRET_DEFS.find((d) => d.name === name) as SecretDef
    const value = checkValue(def, rawValue)
    this.crypto.assertReady()
    await this.pg.query(
      `INSERT INTO horizon_agent.integration_secrets (tenant, name, ciphertext, last4, updated_by)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (tenant, name) DO UPDATE SET ciphertext = excluded.ciphertext, last4 = excluded.last4, updated_by = excluded.updated_by, updated_at = now()`,
      [this.tenant(), name, this.crypto.encrypt(value), def.secret === false ? '' : value.slice(-4), ctx.actor],
    )
    this.apply(name, value)
    await this.audit?.log({ ...ctx, action: 'config.secret.set', entity: 'integration_secret', entityId: name, details: { name } })
    return this.list()
  }

  async remove(name: string, ctx: RequestCtx) {
    if (!NAMES.has(name)) throw new BadRequestException('Chave desconhecida.')
    await this.pg.query(`DELETE FROM horizon_agent.integration_secrets WHERE tenant = $1 AND name = $2`, [this.tenant(), name])
    if (this.fromPanel.has(name)) this.restore(name)
    await this.audit?.log({ ...ctx, action: 'config.secret.remove', entity: 'integration_secret', entityId: name, details: { name } })
    return this.list()
  }
}

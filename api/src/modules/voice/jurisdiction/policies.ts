import { CallWindow } from '../voice.config'

/**
 * ATENÇÃO: todos os registros abaixo estão `validated: false`. Os valores são um padrão CONSERVADOR
 * e ainda dependem de parecer jurídico (gravação, janela, aviso de IA e DNC por país). Não tratar como
 * orientação legal. Só marcar como validado após revisão formal.
 */
export type CallPolicy = {
  country: string
  recording: 'one_party' | 'all_party' | 'forbidden'
  requireAiDisclosure: boolean
  window: CallWindow
  /**
   * Indica que o país exige checagem de lista "Não Perturbe". Hoje APENAS exposto: o portão de DNC continua
   * governado por `dncEnabled` (decisão do plano: DNC por país fica para tarefa futura, sem verificador real).
   */
  requiresDncCheck: boolean
  /**
   * Idioma em que o agente de voz fala neste país (TwiML, STT, TTS e texto de transferência são fixos em pt-BR hoje).
   * null = o modo agente é recusado (`agente_sem_idioma_no_pais`) até haver idioma por política.
   */
  agentLanguage: 'pt-BR' | null
  /** Literalmente false: dado pendente de parecer jurídico. */
  validated: false
}

const WEEKDAYS = [1, 2, 3, 4, 5]
const eu = (country: string, tz: string): CallPolicy => ({
  country, recording: 'all_party', requireAiDisclosure: true,
  window: { days: WEEKDAYS, start: '09:00', end: '20:00', tz }, requiresDncCheck: true, agentLanguage: null, validated: false,
})

/** Prefixo E.164 (sem o "+") -> política. O prefixo mais longo vence (ver jurisdiction.ts). */
export const POLICIES_BY_PREFIX: Record<string, CallPolicy> = {
  '55': {
    country: 'BR', recording: 'one_party', requireAiDisclosure: false,
    window: { days: WEEKDAYS, start: '09:00', end: '18:00', tz: 'America/Sao_Paulo' }, requiresDncCheck: true, agentLanguage: 'pt-BR', validated: false,
  },
  // +1 cobre EUA e Canadá em vários fusos e o código de área não diz o fuso do lead. Para respeitar o horário
  // permitido (8h–21h locais, TCPA) em QUALQUER fuso continental, usa-se a INTERSEÇÃO das janelas expressa em
  // America/New_York: 11:00 ET = 8:00 PT (costa oeste) e 21:00 ET = 20:00 CT/19:00 MT, dentro do limite. Conservador, a validar.
  '1': {
    country: 'US', recording: 'all_party', requireAiDisclosure: true,
    window: { days: WEEKDAYS, start: '11:00', end: '21:00', tz: 'America/New_York' }, requiresDncCheck: true, agentLanguage: null, validated: false,
  },
  '49': eu('DE', 'Europe/Berlin'),
  '33': eu('FR', 'Europe/Paris'),
  '34': eu('ES', 'Europe/Madrid'),
  '39': eu('IT', 'Europe/Rome'),
  '351': eu('PT', 'Europe/Lisbon'),
  '31': eu('NL', 'Europe/Amsterdam'),
  '353': eu('IE', 'Europe/Dublin'),
}

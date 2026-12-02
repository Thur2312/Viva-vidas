import { flagSensitive } from '../../pilot/compliance/redaction'
import { ChatTurn } from '../agent/agent.types'

export const OBJECTION_CATEGORIES = ['preco', 'pensar', 'ja_tenho', 'carencia', 'confianca', 'sem_interesse', 'momento'] as const
export type ObjectionCategory = (typeof OBJECTION_CATEGORIES)[number]
export type ObjectionResult = 'superada' | 'insistiu' | 'encerrou'

export interface Objection { turnIndex: number; category: ObjectionCategory; leadText: string; agentReply: string | null; result: ObjectionResult }

const norm = (s: string): string => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')

/** Pedido de parar de ligar não é objeção: nunca vira aprendizado. */
const STOP = /(nao (me )?ligue|para de ligar|pare de ligar|tire (meu|o meu) (numero|telefone)|me (tira|remove)|nao quero (mais )?(receber|ser contatado))/

const RULES: [ObjectionCategory, RegExp][] = [
  ['confianca', /(golpe|nao confio|desconfi|e verdade|e seguro|quem e voce|de onde (voce|vc))/],
  ['carencia', /(carencia|cobertura|reembolso|rede credenciada|nao cobre)/],
  ['ja_tenho', /(ja tenho (um )?(plano|convenio)|tenho plano|ja sou (atendid|cliente)|estou satisfeit)/],
  ['preco', /(caro|preco|valor|quanto custa|custa|barato|orcamento|nao tenho (dinheiro|condicao))/],
  ['pensar', /(vou pensar|deixa eu pensar|mais tarde|depois eu|te (ligo|retorno)|falar com (minha|meu)|conversar com (minha|meu))/],
  ['momento', /(ocupad|sem tempo|dirigindo|estou trabalhando|momento ruim|nao posso falar)/],
  ['sem_interesse', /(sem interesse|nao tenho interesse|nao quero)/],
]

/** Categoria da objeção numa fala do lead, ou null (inclui pedido de parar: não é objeção). */
export function detectObjection(text: string): ObjectionCategory | null {
  const t = norm(text)
  if (STOP.test(t)) return null
  for (const [cat, re] of RULES) if (re.test(t)) return cat
  return null
}

/**
 * Objeções de uma conversa, com o que o agente respondeu e o desfecho:
 * `superada` = o lead seguiu em outro assunto; `insistiu` = repetiu a mesma objeção; `encerrou` = a conversa acabou ali.
 */
export function extractObjections(history: ChatTurn[]): Objection[] {
  const out: Objection[] = []
  for (let i = 0; i < history.length; i++) {
    const turn = history[i]
    if (turn.role !== 'lead') continue
    const category = detectObjection(turn.text)
    if (!category) continue
    const reply = history[i + 1]?.role === 'agente' ? history[i + 1] : null
    let result: ObjectionResult = 'encerrou'
    if (reply) {
      const next = history.slice(i + 2).find((t) => t.role === 'lead')
      if (next) result = detectObjection(next.text) === category ? 'insistiu' : 'superada'
    }
    out.push({ turnIndex: i, category, leadText: turn.text, agentReply: reply?.text ?? null, result })
  }
  return out
}

/** Barreira antes de uma resposta virar exemplo no prompt: sem número, preço, promessa, link ou dado sensível. */
const RISKY = /(\d|r\$|http|www\.|garant|prometo|sem carencia|gratis|de graca|desconto|100%|cobre tudo|nao tem custo)/
export function safeForPrompt(reply: string): boolean {
  const t = norm(reply).trim()
  if (t.length < 20 || t.length > 220) return false
  if (RISKY.test(t)) return false
  return !flagSensitive(reply).containsSensitive
}

const LABEL: Record<ObjectionCategory, string> = {
  preco: 'acha caro', pensar: 'quer pensar ou deixar para depois', ja_tenho: 'já tem plano', carencia: 'pergunta de carência ou cobertura',
  confianca: 'desconfia ou pergunta quem é', sem_interesse: 'diz que não tem interesse', momento: 'está sem tempo',
}

/** Trecho acrescentado ao prompt do agente. Só abordagens; nunca altera as regras (aviso de IA, passagem ao humano, sem inventar). */
export function buildLearnedPrompt(examples: { category: ObjectionCategory; reply: string }[]): string {
  if (!examples.length) return ''
  const lines = examples.map((e) => `- Quando o cliente ${LABEL[e.category]}: "${e.reply.replace(/"/g, "'")}"`)
  return ['Abordagens que funcionaram em ligações anteriores. Use só como inspiração de tom e de argumento, sem copiar ao pé da letra, e sem nunca contrariar as regras acima:', ...lines].join('\n')
}

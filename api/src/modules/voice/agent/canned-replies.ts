import { detectObjection } from '../learning/objections'
import { ChatTurn, ReplyGenerator, SpeechSynthesizer } from './agent.types'
import { SentenceChunker } from './sentence-chunker'

const norm = (s: string): string => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9? ]+/g, ' ').replace(/\s+/g, ' ').trim()
const MAX_WORDS = 8

interface Rule { id: string; re: RegExp; replies: string[] }

/**
 * Respostas prontas para falas que não dependem de contexto. Nada de preço, cobertura ou promessa: só cortesia,
 * presença, transparência de que é uma IA e pedido de espera. Cada resposta vira texto fixo (sem LLM = sem tokens)
 * e o áudio é guardado depois da primeira vez (sem TTS = sem custo e sem latência).
 */
const RULES: Rule[] = [
  { id: 'robo', re: /(voce e (um |uma )?(robo|maquina|ia|inteligencia artificial|gravacao)|e (um )?robo|e gravacao|e uma pessoa|e gente de verdade)/,
    replies: ['Sou um assistente virtual, sim. Se preferir falar com uma pessoa, é só pedir.'] },
  { id: 'presenca', re: /^(alo|ta ai|esta ai|voce esta ai|me ouve|ta me ouvindo|esta me ouvindo)( ai)?\??$/,
    replies: ['Estou aqui, pode falar.', 'Tô aqui, pode falar à vontade.'] },
  { id: 'saudacao', re: /^(oi|ola|bom dia|boa tarde|boa noite)( tudo bem| tudo bom)?\??$/,
    replies: ['Oi, tudo bem? Como posso te ajudar?', 'Olá! Pode falar, estou te ouvindo.'] },
  { id: 'espera', re: /(um momento|um minutinho|so um minuto|so um segundo|um segundo|espera (ai|um pouco)|aguarda)/,
    replies: ['Claro, sem pressa. Pode ficar à vontade.', 'Tranquilo, eu espero.'] },
  { id: 'despedida', re: /^((obrigad[oa]|valeu|tchau|ate logo|ate mais|tenha um bom dia|igualmente) ?)+$/,
    replies: ['Eu que agradeço! Tenha um ótimo dia.', 'Obrigado pela atenção! Até mais.'] },
]
const REPEAT = /^(repete|repetir|pode repetir|repete (por favor|de novo)|nao entendi|nao ouvi|nao escutei|pode falar de novo|como|o que|hein)\??$/

/** Todas as respostas fixas (para o cache de áudio saber o que guardar). */
export const CANNED_TEXTS: string[] = RULES.flatMap((r) => r.replies)

export interface CannedMatch { id: string; text: string }

/** Resposta pronta para a fala, ou null (segue para o LLM). Só falas curtas, sem objeção, e nunca a mesma resposta duas vezes seguidas. */
export function matchCanned(userText: string, history: ChatTurn[]): CannedMatch | null {
  const t = norm(userText)
  if (!t || t.split(' ').length > MAX_WORDS) return null
  if (detectObjection(userText)) return null
  const lastAgent = [...history].reverse().find((h) => h.role === 'agente')?.text
  if (REPEAT.test(t)) return lastAgent ? { id: 'repetir', text: lastAgent } : null
  for (const r of RULES) {
    if (!r.re.test(t)) continue
    const options = r.replies.filter((x) => x !== lastAgent)
    if (!options.length) return null
    const turns = history.filter((h) => h.role === 'agente').length
    return { id: r.id, text: options[turns % options.length] }
  }
  return null
}

/** Usa a resposta pronta quando houver; senão, delega ao gerador real. */
export class CannedReplyGenerator implements ReplyGenerator {
  constructor(private readonly inner: ReplyGenerator, private readonly onCanned?: (id: string) => void) {}
  async *stream(input: { history: ChatTurn[]; userText: string; signal: AbortSignal }): AsyncIterable<string> {
    const m = matchCanned(input.userText, input.history)
    if (m) { this.onCanned?.(m.id); yield m.text; return }
    yield* this.inner.stream(input)
  }
}

/** As frases como o `SentenceChunker` as entrega ao TTS (é isso que o cache enxerga). */
function piecesOf(text: string): string[] {
  const c = new SentenceChunker()
  const out = c.push(text)
  const rest = c.flush()
  if (rest) out.push(rest)
  return out
}
const CACHEABLE = new Set(CANNED_TEXTS.flatMap(piecesOf))

/** Guarda o áudio das frases das respostas prontas: da segunda vez em diante, não chama o TTS. */
export class CachingSynthesizer implements SpeechSynthesizer {
  constructor(private readonly inner: SpeechSynthesizer, private readonly cache: Map<string, Buffer[]> = new Map()) {}
  async *stream(text: string, signal: AbortSignal): AsyncIterable<Buffer> {
    const hit = this.cache.get(text)
    if (hit) { for (const b of hit) { if (signal.aborted) return; yield b } return }
    if (!CACHEABLE.has(text)) { yield* this.inner.stream(text, signal); return }
    const parts: Buffer[] = []
    for await (const b of this.inner.stream(text, signal)) { parts.push(b); yield b }
    if (!signal.aborted && parts.length) this.cache.set(text, parts)
  }
}

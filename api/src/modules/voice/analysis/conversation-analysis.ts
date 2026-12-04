import { ChatTurn } from '../agent/agent.types'
import { extractObjections, Objection } from '../learning/objections'
import { TranscriptSegment } from '../voice.types'

/**
 * Leitura de uma conversa transcrita. Função pura: nada é guardado, tudo se recalcula a partir da transcrição.
 * São contagens e padrões de palavras, NÃO compreensão: o resultado é um indício para uma pessoa conferir.
 * Sem dado (ex.: transcrição sem horários) o campo é null, nunca zero.
 */
export interface SpeakerStats {
  speaker: string
  turns: number
  words: number
  /** Fatia das palavras da conversa, de 0 a 1. */
  share: number
  seconds: number | null
  wordsPerMinute: number | null
  /** Começo da primeira fala, para a pessoa reconhecer quem é. */
  sample: string
}

export type SignalCode = 'pediu_para_parar' | 'sem_interesse' | 'objecao_repetida' | 'terminou_em_objecao' | 'respostas_curtas' | 'participacao_caiu'

export interface ConversationAnalysis {
  speakers: SpeakerStats[]
  /** false = a transcrição não separou quem falou; sem isso não há leitura do lead. */
  speakersSeparated: boolean
  leadSpeaker: string | null
  /** null enquanto não se souber qual falante é o lead. */
  lead: { questions: string[]; objections: Objection[]; stopRequested: boolean; signals: SignalCode[] } | null
}

interface Turn { speaker: string; text: string; start: number | null; end: number | null }

const MIN_SECONDS_FOR_PACE = 5
const SHORT_WORDS = 3
const MAX_QUESTIONS = 30

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
const countWords = (s: string) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length

/** Pedido explícito de não ser mais procurado. Na dúvida, marca: uma pessoa confere antes de qualquer bloqueio. */
const STOP = /(nao (me )?ligu?e[m]?( mais)?\b|par[ae] de (me )?ligar|nao quero (mais )?(receber|ser contatad|que (me )?ligu)|(tir[ae]|remov[ae]|apagu?e) (o )?(meu )?(numero|telefone|contato)|me (tir[ae]|remov[ae]) da lista)/

/** Junta segmentos seguidos do mesmo falante. */
function toTurns(segments: TranscriptSegment[]): Turn[] {
  const turns: Turn[] = []
  for (const s of segments) {
    const speaker = s.speaker ?? 'desconhecido'
    const last = turns[turns.length - 1]
    if (last && last.speaker === speaker) {
      last.text = `${last.text} ${s.text}`
      last.end = last.end === null || s.end === null ? null : s.end
    } else turns.push({ speaker, text: s.text, start: s.start, end: s.end })
  }
  return turns
}

function speakerStats(turns: Turn[]): SpeakerStats[] {
  const total = turns.reduce((n, t) => n + countWords(t.text), 0)
  const bySpeaker = new Map<string, Turn[]>()
  for (const t of turns) bySpeaker.set(t.speaker, [...(bySpeaker.get(t.speaker) ?? []), t])
  return [...bySpeaker].map(([speaker, own]) => {
    const words = own.reduce((n, t) => n + countWords(t.text), 0)
    const timed = own.every((t) => t.start !== null && t.end !== null)
    const seconds = timed ? Math.round(own.reduce((n, t) => n + (t.end! - t.start!), 0) * 10) / 10 : null
    return {
      speaker,
      turns: own.length,
      words,
      share: total ? Math.round((words / total) * 100) / 100 : 0,
      seconds,
      wordsPerMinute: seconds !== null && seconds >= MIN_SECONDS_FOR_PACE ? Math.round(words / (seconds / 60)) : null,
      sample: own[0].text.slice(0, 120),
    }
  })
}

/** O lead passou a falar bem menos: média de palavras na segunda metade abaixo de 50% da primeira. */
function participationDropped(leadTurns: Turn[]): boolean {
  if (leadTurns.length < 4) return false
  const half = Math.floor(leadTurns.length / 2)
  const avg = (ts: Turn[]) => ts.reduce((n, t) => n + countWords(t.text), 0) / ts.length
  return avg(leadTurns.slice(-half)) < avg(leadTurns.slice(0, half)) * 0.5
}

function readLead(turns: Turn[], leadSpeaker: string): NonNullable<ConversationAnalysis['lead']> {
  const own = turns.filter((t) => t.speaker === leadSpeaker)
  const history: ChatTurn[] = turns.map((t) => ({ role: t.speaker === leadSpeaker ? 'lead' : 'agente', text: t.text }))
  // O classificador lê "o lead mudou de assunto" como objeção superada. Se a fala seguinte foi um pedido para
  // parar, é o contrário: a resposta não funcionou e a conversa acabou ali.
  const objections = extractObjections(history).map((o): Objection => {
    const next = history.slice(o.turnIndex + 2).find((t) => t.role === 'lead')
    return next && STOP.test(norm(next.text)) ? { ...o, result: 'encerrou' } : o
  })
  const questions = own
    .flatMap((t) => t.text.match(/[^.!?]+\?/g) ?? [])
    .map((q) => q.trim())
    .slice(0, MAX_QUESTIONS)
  const stopRequested = own.some((t) => STOP.test(norm(t.text)))
  const last = own.slice(-3)

  const signals: SignalCode[] = []
  if (stopRequested) signals.push('pediu_para_parar')
  if (objections.some((o) => o.category === 'sem_interesse')) signals.push('sem_interesse')
  if (objections.some((o) => o.result === 'insistiu')) signals.push('objecao_repetida')
  if (objections.some((o) => o.result === 'encerrou')) signals.push('terminou_em_objecao')
  if (last.length === 3 && last.every((t) => countWords(t.text) <= SHORT_WORDS)) signals.push('respostas_curtas')
  if (participationDropped(own)) signals.push('participacao_caiu')
  return { questions, objections, stopRequested, signals }
}

/** `leadSpeaker` é informado por quem consulta: adivinhar quem é o lead inverteria toda a leitura. */
export function analyzeConversation(segments: TranscriptSegment[], leadSpeaker?: string | null): ConversationAnalysis {
  const turns = toTurns(segments)
  const speakers = speakerStats(turns)
  const speakersSeparated = speakers.length > 1
  const wanted = leadSpeaker ?? (speakers.some((s) => s.speaker === 'lead') ? 'lead' : null)
  const chosen = speakersSeparated && speakers.some((s) => s.speaker === wanted) ? wanted : null
  return { speakers, speakersSeparated, leadSpeaker: chosen, lead: chosen ? readLead(turns, chosen) : null }
}

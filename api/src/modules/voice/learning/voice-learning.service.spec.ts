import { VoiceLearningService } from './voice-learning.service'

const crypto: any = { encrypt: (s: string) => `enc:${s}`, decrypt: (s: string) => s.replace(/^enc:/, '') }
const turns: any[] = [
  { role: 'lead', text: 'Tá caro, meu telefone é 11 98888-7777' }, { role: 'agente', text: 'Entendo, posso mostrar uma opção que cabe melhor no seu bolso.' }, { role: 'lead', text: 'Mostra' },
]
const mkDb = (lead: any, rows: any[] = []) => {
  const inserts: any[][] = []
  const db: any = { query: jest.fn(async (sql: string, p: any[]) => {
    if (/FROM horizon_agent.voice_calls/.test(sql)) return { rows: lead ? [lead] : [] }
    if (/INSERT INTO horizon_agent.voice_objections/.test(sql)) { inserts.push(p); return { rowCount: 1, rows: [] } }
    return { rows }
  }) }
  return { db, inserts }
}
const svc = (canLearn: boolean) => new VoiceLearningService(undefined as any, { canLearn: async () => canLearn } as any, crypto)

describe('VoiceLearningService', () => {
  const lead = { id: 'l1', name: 'Maria', phone: '+5511988887777', opt_out: false, anonymized_at: null }
  it('com consentimento grava texto cifrado e sem telefone', async () => {
    const { db, inserts } = mkDb(lead)
    expect(await svc(true).recordCall('c1', turns, db)).toBe(1)
    expect(inserts[0][4]).toBe('preco'); expect(inserts[0][5]).toBe('superada')
    expect(inserts[0][6]).toMatch(/^enc:/); expect(inserts[0][6]).not.toMatch(/98888/)
    expect(inserts[0][7]).toMatch(/^enc:/)
  })
  it('sem consentimento guarda só categoria e resultado', async () => {
    const { db, inserts } = mkDb(lead)
    await svc(false).recordCall('c1', turns, db)
    expect(inserts[0].slice(6)).toEqual([null, null])
  })
  it('opt-out, anonimizado ou ligação inexistente: não grava nada', async () => {
    for (const l of [{ ...lead, opt_out: true }, { ...lead, anonymized_at: new Date() }, null]) {
      const { db, inserts } = mkDb(l)
      expect(await svc(true).recordCall('c1', turns, db)).toBe(0); expect(inserts).toHaveLength(0)
    }
  })
  it('dado sensível: não guarda o texto', async () => {
    const { db, inserts } = mkDb(lead)
    await svc(true).recordCall('c1', [{ role: 'lead', text: 'Tá caro, tenho diabetes' } as any, { role: 'agente', text: 'Entendo, vou chamar um atendente para ajudar.' } as any, { role: 'lead', text: 'ok' } as any], db)
    expect(inserts[0].slice(6)).toEqual([null, null])
  })
  it('learnedPrompt usa só respostas seguras, no máximo 2 por categoria; erro vira vazio', async () => {
    const mk = (c: string, r: string) => ({ category: c, agent_reply_enc: `enc:${r}` })
    const ok = 'Entendo, posso mostrar uma opção que cabe melhor no seu bolso.'
    const { db } = mkDb(lead, [mk('preco', ok), mk('preco', ok + ' Vamos ver?'), mk('preco', ok + ' Terceira.'), mk('pensar', 'Custa R$ 50 mesmo, pode confiar em mim.')])
    const out = await svc(true).learnedPrompt(db)
    expect(out.match(/acha caro/g)).toHaveLength(2); expect(out).not.toMatch(/R\$/)
    expect(await svc(true).learnedPrompt({ query: async () => { throw new Error('x') } } as any)).toBe('')
  })
})

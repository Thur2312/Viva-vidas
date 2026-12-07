import { blockUntil, noticeText } from './contact-block.rules'
import { evaluateGates, GateInput } from './voice-gates'

const NOW = new Date('2026-12-07T13:00:00Z')

describe('pausa e bloqueio de telefone', () => {
  it('pausa vence em 2 meses por padrão, ou 1 se escolhido; bloqueio não vence', () => {
    expect(blockUntil('pausa', NOW)).toEqual(new Date('2027-02-07T13:00:00Z'))
    expect(blockUntil('pausa', NOW, 1)).toEqual(new Date('2027-01-07T13:00:00Z'))
    expect(blockUntil('bloqueio', NOW, 1)).toBeNull()
  })

  it('aviso da pausa traz o primeiro nome, a data em pt-BR e o contato', () => {
    const text = noticeText({ name: 'Maria da Silva', until: new Date('2027-02-07T13:00:00Z'), contact: '(83) 90000-0000' })
    expect(text).toContain('Olá, Maria.')
    expect(text).toContain('até 07/02/2027')
    expect(text).toContain('Contato: (83) 90000-0000')
  })

  it('aviso do bloqueio não promete data; sem nome nem contato não deixa buraco', () => {
    const text = noticeText({ until: null })
    expect(text).toContain('Olá. Conforme você pediu, não vamos mais ligar para você.')
    expect(text).not.toMatch(/até|Contato|undefined|null/)
  })

  const input = (phoneBlock: GateInput['phoneBlock']): GateInput => ({
    lead: { id: 'l', phone: '5583999990000' }, canContact: { allowed: true, reason: 'ok' }, hasAtendimentoConsent: true,
    announcementText: 'aviso', window: { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '23:59', tz: 'America/Sao_Paulo' }, now: NOW,
    dncEnabled: false, dnc: null, phoneE164: '+5583999990000', policy: null, mode: 'operator', phoneBlock,
  })

  it.each([['pausa', 'telefone_em_pausa'], ['bloqueio', 'telefone_bloqueado']] as const)('a ligação é recusada com %s', (kind, code) => {
    expect(evaluateGates(input(kind))).toMatchObject({ code })
  })

  it('sem bloqueio, o portão não interfere', () => {
    expect(evaluateGates(input(null))).toMatchObject({ code: 'pais_sem_politica' })
  })
})

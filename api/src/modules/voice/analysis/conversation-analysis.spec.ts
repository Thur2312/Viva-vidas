import { analyzeConversation } from './conversation-analysis'

const seg = (speaker: string | null, text: string, start: number | null = null, end: number | null = null) => ({ speaker, text, start, end })

describe('analyzeConversation', () => {
  const talk = [
    seg('s0', 'Bom dia, aqui é da corretora, podemos falar do seu plano de saúde agora?', 0, 6),
    seg('s1', 'Pode falar. Quanto custa? Tem carência?', 6, 12),
    seg('s0', 'Depende do perfil, posso montar um estudo sem compromisso para comparar.', 12, 18),
    seg('s1', 'Acho muito caro.', 18, 20),
    seg('s0', 'Entendo, por isso o estudo compara o que você paga hoje.', 20, 25),
    seg('s1', 'Continua caro.', 25, 26),
  ]

  it('sem saber quem é o lead, devolve só os falantes (não adivinha)', () => {
    const r = analyzeConversation(talk)
    expect(r).toMatchObject({ speakersSeparated: true, leadSpeaker: null, lead: null })
    expect(r.speakers.map((s) => s.speaker)).toEqual(['s0', 's1'])
    expect(r.speakers[1].sample).toContain('Pode falar')
  })

  it('lê perguntas, objeções e sinais do lead', () => {
    const r = analyzeConversation(talk, 's1')
    expect(r.lead!.questions).toEqual(['Quanto custa?', 'Tem carência?'])
    expect(r.lead!.objections.map((o) => o.category)).toContain('preco')
    expect(r.lead!.signals).toEqual(expect.arrayContaining(['objecao_repetida', 'terminou_em_objecao']))
    expect(r.lead!.stopRequested).toBe(false)
  })

  it('objeção seguida de pedido para parar não conta como superada', () => {
    const r = analyzeConversation([
      seg('b', 'Vou pensar.'), seg('a', 'Posso retornar na próxima semana?'), seg('b', 'Não me ligue mais, por favor.'),
    ], 'b')
    expect(r.lead!.objections).toEqual([expect.objectContaining({ category: 'pensar', result: 'encerrou' })])
    expect(r.lead!.signals).toEqual(expect.arrayContaining(['pediu_para_parar', 'terminou_em_objecao']))
  })

  it('ritmo e fatia de fala por falante', () => {
    const [operator, lead] = analyzeConversation(talk, 's1').speakers
    expect(operator.seconds).toBe(17)
    expect(operator.wordsPerMinute).toBeGreaterThan(100)
    expect(operator.share + lead.share).toBeCloseTo(1, 1)
  })

  it('sem horários, ritmo é null (nunca zero)', () => {
    const r = analyzeConversation([seg('lead', 'oi'), seg('agente', 'olá')])
    expect(r.leadSpeaker).toBe('lead')
    expect(r.speakers[0]).toMatchObject({ seconds: null, wordsPerMinute: null })
  })

  it.each([
    'Não me ligue mais, por favor',
    'não me liguem',
    'Para de me ligar',
    'Quero que tirem... tira meu número',
    'me remove da lista',
    'não quero mais receber isso',
  ])('marca pedido para parar: %s', (text) => {
    const r = analyzeConversation([seg('a', 'bom dia'), seg('b', text)], 'b')
    expect(r.lead!.signals).toContain('pediu_para_parar')
  })

  it.each(['depois me liga', 'pode me ligar amanhã', 'não, pode ligar sim'])('não confunde com pedido para parar: %s', (text) => {
    expect(analyzeConversation([seg('a', 'bom dia'), seg('b', text)], 'b').lead!.stopRequested).toBe(false)
  })

  it('o que o operador diz não conta como pedido do lead', () => {
    expect(analyzeConversation([seg('a', 'se quiser, é só dizer: não me ligue mais'), seg('b', 'tudo bem')], 'b').lead!.stopRequested).toBe(false)
  })

  it('respostas curtas e queda de participação', () => {
    const r = analyzeConversation([
      seg('b', 'olha eu tenho um plano hoje e estava pensando em trocar'), seg('a', 'certo'),
      seg('b', 'ele subiu bastante no último reajuste e isso pesou'), seg('a', 'entendi'),
      seg('b', 'sei'), seg('a', 'posso explicar?'),
      seg('b', 'hum'), seg('a', 'então'),
      seg('b', 'tá bom'),
    ], 'b')
    expect(r.lead!.signals).toEqual(expect.arrayContaining(['respostas_curtas', 'participacao_caiu']))
  })

  it('um falante só: não há leitura do lead', () => {
    expect(analyzeConversation([seg(null, 'tudo junto')], 'desconhecido')).toMatchObject({ speakersSeparated: false, lead: null })
  })
})

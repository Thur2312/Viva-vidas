import { buildLearnedPrompt, detectObjection, extractObjections, safeForPrompt } from './objections'

describe('objeções', () => {
  it.each([
    ['Nossa, tá muito caro', 'preco'],
    ['Já tenho plano de saúde', 'ja_tenho'],
    ['Vou pensar e depois eu te retorno', 'pensar'],
    ['Quanto é a carência?', 'carencia'],
    ['Isso não é golpe?', 'confianca'],
    ['Agora estou ocupado', 'momento'],
    ['Não tenho interesse', 'sem_interesse'],
  ])('detecta "%s" como %s', (txt, cat) => expect(detectObjection(txt)).toBe(cat))

  it('pedido de parar de ligar não é objeção; fala neutra também não', () => {
    expect(detectObjection('Não me ligue mais')).toBeNull()
    expect(detectObjection('Pode falar')).toBeNull()
  })

  it('classifica o desfecho: superada, insistiu e encerrou', () => {
    const h: any[] = [
      { role: 'lead', text: 'Tá caro' }, { role: 'agente', text: 'Entendo, posso mostrar uma opção que cabe melhor.' },
      { role: 'lead', text: 'Mostra então' },
      { role: 'lead', text: 'Já tenho plano' }, { role: 'agente', text: 'Perfeito, dá para comparar sem compromisso.' },
      { role: 'lead', text: 'Já tenho plano sim' },
      { role: 'lead', text: 'Vou pensar' },
    ]
    expect(extractObjections(h).map((o) => [o.category, o.result])).toEqual([['preco', 'superada'], ['ja_tenho', 'insistiu'], ['ja_tenho', 'encerrou'], ['pensar', 'encerrou']])
  })

  it('só deixa virar exemplo resposta segura (sem número, preço, promessa, link; tamanho razoável)', () => {
    expect(safeForPrompt('Entendo, posso mostrar uma opção que cabe melhor no seu bolso.')).toBe(true)
    for (const r of ['Custa R$ 300 por mês, vale muito a pena.', 'Eu garanto que cobre tudo para você.', 'Acesse www.site.com e veja agora.', 'Ok.', 'Temos 20% de desconto só hoje para você fechar'])
      expect(safeForPrompt(r)).toBe(false)
  })

  it('prompt aprendido vem vazio sem exemplos e nunca quebra aspas', () => {
    expect(buildLearnedPrompt([])).toBe('')
    expect(buildLearnedPrompt([{ category: 'preco', reply: 'Ela disse "oi" aqui para você' }])).toContain("'oi'")
  })
})

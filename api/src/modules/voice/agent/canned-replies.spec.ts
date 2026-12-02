import { CachingSynthesizer, CannedReplyGenerator, CANNED_TEXTS, matchCanned } from './canned-replies'

const collect = async (it: AsyncIterable<any>) => { const o: any[] = []; for await (const x of it) o.push(x); return o }
const sig = new AbortController().signal

describe('respostas prontas', () => {
  it.each([
    ['Alô?', 'presenca'], ['Oi, tudo bem?', 'saudacao'], ['Você é um robô?', 'robo'], ['Um momento', 'espera'], ['Obrigado, tchau', 'despedida'],
  ])('"%s" => %s', (txt, id) => expect(matchCanned(txt, [])?.id).toBe(id))

  it('não usa resposta pronta em fala longa, em objeção ou fora da lista', () => {
    expect(matchCanned('Já tenho plano, obrigado', [])).toBeNull()
    expect(matchCanned('Quanto custa o plano para duas pessoas', [])).toBeNull()
    expect(matchCanned('Tchau, não tenho interesse', [])).toBeNull()
    expect(matchCanned('quero saber da cobertura', [])).toBeNull()
  })
  it('"repete" devolve a última fala do agente; sem fala anterior, vai ao LLM', () => {
    expect(matchCanned('Pode repetir?', [{ role: 'agente', text: 'Posso mostrar uma opção.' }])).toEqual({ id: 'repetir', text: 'Posso mostrar uma opção.' })
    expect(matchCanned('Pode repetir?', [])).toBeNull()
  })
  it('alterna as variações e não repete a mesma resposta seguida', () => {
    const a = matchCanned('Alô', [])!
    const b = matchCanned('Alô', [{ role: 'agente', text: a.text }])!
    expect(b.text).not.toBe(a.text)
  })
  it('as respostas prontas não prometem nada nem citam números', () => {
    for (const t of CANNED_TEXTS) expect(t).not.toMatch(/\d|R\$|garant|gr[aá]tis|desconto/i)
  })
  it('o gerador usa a resposta pronta sem chamar o LLM, e delega no resto', async () => {
    const inner: any = { stream: jest.fn(async function* () { yield 'LLM' }) }
    const g = new CannedReplyGenerator(inner)
    expect((await collect(g.stream({ history: [], userText: 'Alô', signal: sig }))).join('')).toMatch(/pode falar/i)
    expect(inner.stream).not.toHaveBeenCalled()
    expect(await collect(g.stream({ history: [], userText: 'Quanto custa o plano para duas pessoas', signal: sig }))).toEqual(['LLM'])
  })
  it('o áudio das respostas prontas vai ao TTS uma vez só; outras frases nunca são guardadas', async () => {
    const inner: any = { stream: jest.fn(async function* () { yield Buffer.from([1]) }) }
    const s = new CachingSynthesizer(inner)
    const frase = 'Tranquilo, eu espero.'
    await collect(s.stream(frase, sig)); await collect(s.stream(frase, sig))
    expect(inner.stream).toHaveBeenCalledTimes(1)
    await collect(s.stream('Frase qualquer do LLM.', sig)); await collect(s.stream('Frase qualquer do LLM.', sig))
    expect(inner.stream).toHaveBeenCalledTimes(3)
  })
})

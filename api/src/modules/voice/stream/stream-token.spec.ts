import { signStreamToken, verifyStreamToken } from './stream-token'

const CALL_ID = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b'
const OUTRO_ID = '9a8b7c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d'

describe('stream-token', () => {
  const original = process.env.SECRETKEY

  beforeEach(() => {
    process.env.SECRETKEY = 'chave-de-teste-com-mais-de-trinta-e-dois-caracteres'
  })

  afterEach(() => {
    if (original === undefined) delete process.env.SECRETKEY
    else process.env.SECRETKEY = original
  })

  it('aceita o token recém-assinado', () => {
    const agora = 1_700_000_000_000
    const token = signStreamToken(CALL_ID, agora)
    expect(verifyStreamToken(token, agora + 1000)).toBe(CALL_ID)
  })

  it('recusa expirado, adulterado, outro callId e lixo', () => {
    const agora = 1_700_000_000_000
    const token = signStreamToken(CALL_ID, agora)

    // expirado (TTL de 5 min)
    expect(verifyStreamToken(token, agora + 5 * 60 * 1000 + 1)).toBeNull()

    // adulterado: troca o callId mantendo a assinatura
    const resto = token.slice(token.indexOf(".") + 1)
    expect(verifyStreamToken(`${OUTRO_ID}.${resto}`, agora)).toBeNull()

    // adulterado: último caractere da assinatura
    const ultimo = token.slice(-1) === 'a' ? 'b' : 'a'
    expect(verifyStreamToken(token.slice(0, -1) + ultimo, agora)).toBeNull()

    // callId que não é UUID
    expect(signStreamToken.bind(null, 'nao-e-uuid', agora)).toThrow()

    // lixo
    for (const lixo of [null, undefined, '', 'abc', 'a.b.c', '..', `${CALL_ID}.x.y`]) {
      expect(verifyStreamToken(lixo as string | null | undefined, agora)).toBeNull()
    }
  })

  it('falha fechado sem SECRETKEY', () => {
    const agora = 1_700_000_000_000
    const token = signStreamToken(CALL_ID, agora)
    delete process.env.SECRETKEY
    expect(verifyStreamToken(token, agora)).toBeNull()
    expect(() => signStreamToken(CALL_ID, agora)).toThrow()
  })
})

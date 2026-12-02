import { countryOfPhone, policyFor } from './jurisdiction'
import { POLICIES_BY_PREFIX } from './policies'

describe('jurisdiction', () => {
  it('prefixos conhecidos', () => {
    expect(countryOfPhone('+5583999991234')).toBe('BR')
    expect(countryOfPhone('+12125551234')).toBe('US')
    expect(countryOfPhone('+4915112345678')).toBe('DE')
  })
  it('prefixo mais longo vence (+351 é PT, não +35x)', () => {
    expect(countryOfPhone('+351912345678')).toBe('PT')
    expect(countryOfPhone('+353851234567')).toBe('IE')
  })
  it('desconhecido ou inválido => null', () => {
    expect(countryOfPhone('+8613812345678')).toBeNull()
    expect(policyFor('+8613812345678')).toBeNull()
    expect(policyFor('abc')).toBeNull()
    expect(policyFor('')).toBeNull()
    expect(policyFor('5583999991234')).toBeNull()
  })
  it('entradas hostis => null sem lançar', () => {
    for (const x of [null, undefined, 123, {}, '+' + '1'.repeat(10_000), 'x'.repeat(10_000)]) {
      expect(policyFor(x as any)).toBeNull()
      expect(countryOfPhone(x as any)).toBeNull()
    }
  })
  it('BR mantém a janela padrão', () => {
    expect(policyFor('+5583999991234')!.window).toEqual({ days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00', tz: 'America/Sao_Paulo' })
  })
  it('validated é false em todas as políticas', () => {
    for (const p of Object.values(POLICIES_BY_PREFIX)) expect(p.validated).toBe(false)
  })
})

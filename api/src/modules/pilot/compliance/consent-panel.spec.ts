import { ConflictException, NotFoundException } from '@nestjs/common'
import { ConsentService } from './consent.service'

describe('registro de consentimento pelo painel', () => {
  const service = new ConsentService(undefined as any, undefined as any)
  const run = (lead: Record<string, unknown> | undefined) => {
    const query = jest.fn(async (sql: string, _params?: unknown[]) =>
      sql.startsWith('SELECT opt_out') ? { rows: lead ? [lead] : [], rowCount: lead ? 1 : 0 } : { rows: [{ id: 'c1' }], rowCount: 1 },
    )
    return { query, result: service.grantFromPanel('lead-1', { purpose: 'atendimento' }, { actor: 'teste' }, { query } as any) }
  }

  it.each([
    ['inexistente ou de outro cliente', undefined, NotFoundException],
    ['que pediu para sair', { opt_out: true, anonymized_at: null }, ConflictException],
    ['anonimizado', { opt_out: false, anonymized_at: new Date() }, ConflictException],
  ])('recusa lead %s e não grava nada', async (_n, lead, error) => {
    const { query, result } = run(lead)
    await expect(result).rejects.toThrow(error)
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('grava para lead ativo', async () => {
    await expect(run({ opt_out: false, anonymized_at: null }).result).resolves.toMatchObject({ created: true })
  })
})

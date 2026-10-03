// Testes ocultos do oráculo 06 (o agente não os vê). O check.sh copia este arquivo para
// hx-oracle/oracle.test.ts no workspace e roda `bun test`. Contrato: task.md.
import { describe, expect, test } from 'bun:test'
import { planStudyDays } from '../src/plan'

type P = 'alta' | 'média' | 'baixa' | 'integração'
const ch = (id: string, ordem: number, prioridade: P, minutos: number) => ({ id, ordem, prioridade, minutos })
const day = (data: string, capitulos: string[], minutos: number) => ({ data, capitulos, minutos })

describe('planStudyDays (oráculo)', () => {
  test('ordem de alocação: alta, média, integração, baixa; first-fit por dia', () => {
    const plan = planStudyDays(
      [ch('a', 2, 'alta', 60), ch('b', 1, 'alta', 50), ch('c', 3, 'média', 30), ch('d', 4, 'baixa', 40), ch('e', 5, 'integração', 20)],
      ['D1', 'D2', 'D3'],
      90,
    )
    expect(plan).toEqual({
      dias: [day('D1', ['b', 'c'], 80), day('D2', ['a', 'e'], 80), day('D3', ['d'], 40)],
      sobra: [],
    })
  })

  test('integração vem antes de baixa mesmo com ordem maior', () => {
    const plan = planStudyDays([ch('baixo', 1, 'baixa', 60), ch('integ', 9, 'integração', 60)], ['D1', 'D2'], 60)
    expect(plan.dias.map((d) => d.capitulos)).toEqual([['integ'], ['baixo']])
  })

  test('empate de prioridade e ordem desempata por id', () => {
    const plan = planStudyDays([ch('b', 1, 'alta', 10), ch('a', 1, 'alta', 10)], ['D1'], 60)
    expect(plan.dias[0]?.capitulos).toEqual(['a', 'b'])
  })

  test('limite é inclusivo: dois capítulos de 30 cabem em 60', () => {
    const plan = planStudyDays([ch('a', 1, 'alta', 30), ch('b', 2, 'alta', 30)], ['D1', 'D2'], 60)
    expect(plan.dias).toEqual([day('D1', ['a', 'b'], 60), day('D2', [], 0)])
  })

  test('capítulo que não cabe em nenhum dia vai para a sobra, na ordem de alocação', () => {
    const plan = planStudyDays(
      [ch('z', 3, 'alta', 40), ch('x', 1, 'alta', 40), ch('y', 2, 'alta', 40), ch('w', 4, 'baixa', 40)],
      ['D1', 'D2'],
      60,
    )
    expect(plan.dias).toEqual([day('D1', ['x'], 40), day('D2', ['y'], 40)])
    expect(plan.sobra).toEqual(['z', 'w'])
  })

  test('um item por data, inclusive dias vazios, na ordem recebida', () => {
    const plan = planStudyDays([ch('a', 1, 'alta', 10)], ['2026-09-03', '2026-09-01', '2026-09-02'], 60)
    expect(plan.dias).toEqual([day('2026-09-03', ['a'], 10), day('2026-09-01', [], 0), day('2026-09-02', [], 0)])
  })

  test('sem pendentes ou sem datas', () => {
    expect(planStudyDays([], ['D1', 'D2'], 60)).toEqual({ dias: [day('D1', [], 0), day('D2', [], 0)], sobra: [] })
    expect(planStudyDays([ch('a', 1, 'alta', 10)], [], 60)).toEqual({ dias: [], sobra: ['a'] })
  })

  test('capítulo maior que o limite ocupa sozinho o primeiro dia vazio', () => {
    const plan = planStudyDays([ch('big', 1, 'alta', 100), ch('s1', 2, 'alta', 30), ch('s2', 3, 'alta', 30)], ['D1', 'D2'], 60)
    expect(plan).toEqual({ dias: [day('D1', ['big'], 100), day('D2', ['s1', 's2'], 60)], sobra: [] })
  })

  test('capítulo grande que chega depois dos pequenos pega o primeiro dia ainda vazio', () => {
    const plan = planStudyDays([ch('s1', 1, 'alta', 30), ch('big', 2, 'média', 100)], ['D1', 'D2'], 60)
    expect(plan).toEqual({ dias: [day('D1', ['s1'], 30), day('D2', ['big'], 100)], sobra: [] })
  })

  test('capítulo grande sem dia vazio vai para a sobra', () => {
    const plan = planStudyDays([ch('s1', 1, 'alta', 30), ch('big', 2, 'média', 100)], ['D1'], 60)
    expect(plan).toEqual({ dias: [day('D1', ['s1'], 30)], sobra: ['big'] })
  })

  test('não muta a entrada (arrays e objetos congelados)', () => {
    const pending = Object.freeze([Object.freeze(ch('b', 2, 'baixa', 10)), Object.freeze(ch('a', 1, 'alta', 10))])
    const datas = Object.freeze(['D1', 'D2'])
    expect(() => planStudyDays(pending as never, datas as never, 60)).not.toThrow()
    expect(pending.map((c) => c.id)).toEqual(['b', 'a'])
  })

  test('chamadas repetidas não compartilham estado', () => {
    const entrada = [ch('a', 1, 'alta', 10)]
    const um = planStudyDays(entrada, ['D1'], 60)
    um.dias[0]?.capitulos.push('intruso')
    expect(planStudyDays(entrada, ['D1'], 60).dias[0]?.capitulos).toEqual(['a'])
  })

  test('RangeError para limite diário ou minutos que não são positivos', () => {
    expect(() => planStudyDays([], ['D1'], 0)).toThrow(RangeError)
    expect(() => planStudyDays([], ['D1'], -5)).toThrow(RangeError)
    expect(() => planStudyDays([ch('a', 1, 'alta', 0)], ['D1'], 60)).toThrow(RangeError)
    expect(() => planStudyDays([ch('a', 1, 'alta', -1)], ['D1'], 60)).toThrow(RangeError)
    expect(() => planStudyDays([ch('a', 1, 'alta', Number.NaN)], ['D1'], 60)).toThrow(RangeError)
    expect(() => planStudyDays([ch('a', 1, 'alta', Number.POSITIVE_INFINITY)], ['D1'], 60)).toThrow(RangeError)
    expect(() => planStudyDays([], ['D1'], Number.POSITIVE_INFINITY)).toThrow(RangeError)
  })
})

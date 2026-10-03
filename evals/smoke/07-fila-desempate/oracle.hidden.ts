// Testes ocultos do oráculo 07 (o agente não os vê). O check.sh copia este arquivo para
// hx-oracle/oracle.test.ts no workspace e roda `bun test`. Contrato: task.md.
import { describe, expect, test } from 'bun:test'
import { completeReview, getReviewStatus, historyFromReviews, sortQueue, type ReviewItem } from '../src/schedule'

const HOJE = '2026-09-10'
const rv = (chapterId: string, scheduledFor: string, extra: Partial<ReviewItem> = {}): ReviewItem => ({
  id: `${chapterId}-${scheduledFor}`,
  chapterId,
  stage: 'curta',
  scheduledFor,
  createdAt: '2026-09-01',
  ...extra,
})
const ids = (xs: ReviewItem[]) => xs.map((r) => r.id)

describe('sortQueue (oráculo)', () => {
  test('vencidas: a mais atrasada (data menor) primeiro', () => {
    const q = sortQueue([rv('ch05', '2026-09-08'), rv('ch06', '2026-09-02'), rv('ch04', '2026-09-05')], HOJE)
    expect(q.map((r) => r.chapterId)).toEqual(['ch06', 'ch04', 'ch05'])
    expect(q.every((r) => getReviewStatus(r, HOJE) === 'vencida')).toBe(true)
  })

  test('em breve: a mais próxima primeiro', () => {
    const q = sortQueue([rv('ch05', '2026-09-12'), rv('ch06', '2026-09-11'), rv('ch04', '2026-09-10')], HOJE)
    expect(q.map((r) => r.chapterId)).toEqual(['ch04', 'ch06', 'ch05'])
  })

  test('planejadas: data crescente', () => {
    const q = sortQueue([rv('ch08', '2026-09-25'), rv('ch07', '2026-09-20'), rv('ch09', '2026-09-30')], HOJE)
    expect(q.map((r) => r.chapterId)).toEqual(['ch07', 'ch08', 'ch09'])
  })

  test('mesma data e mesmo status: desempata por chapterId crescente', () => {
    const q = sortQueue([rv('ch09', '2026-09-05'), rv('ch07', '2026-09-05'), rv('ch08', '2026-09-05')], HOJE)
    expect(q.map((r) => r.chapterId)).toEqual(['ch07', 'ch08', 'ch09'])
  })

  test('concluídas ficam por último, também por data crescente', () => {
    const feita = (c: string, d: string) => completeReview(rv(c, d), HOJE, 'alta', '')
    const q = sortQueue(
      [feita('ch01', '2026-09-07'), rv('ch02', '2026-09-30'), feita('ch03', '2026-09-03'), rv('ch04', '2026-09-01')],
      HOJE,
    )
    expect(q.map((r) => r.chapterId)).toEqual(['ch04', 'ch02', 'ch03', 'ch01'])
  })

  test('fila mista: status primeiro (vencida, em breve, planejada, concluída), depois data', () => {
    const feita = completeReview(rv('ch10', '2026-09-01'), HOJE, 'media', '')
    const q = sortQueue(
      [
        rv('ch21', '2026-09-28'),
        rv('ch20', '2026-09-12'),
        feita,
        rv('ch19', '2026-09-04'),
        rv('ch18', '2026-09-09'),
        rv('ch17', '2026-09-11'),
        rv('ch22', '2026-09-21'),
      ],
      HOJE,
    )
    expect(q.map((r) => r.chapterId)).toEqual(['ch19', 'ch18', 'ch17', 'ch20', 'ch22', 'ch21', 'ch10'])
  })

  test('não altera o array recebido', () => {
    const entrada = Object.freeze([rv('ch02', '2026-09-20'), rv('ch01', '2026-09-02')])
    expect(() => sortQueue(entrada as ReviewItem[], HOJE)).not.toThrow()
    expect(ids(entrada as ReviewItem[])).toEqual(['ch02-2026-09-20', 'ch01-2026-09-02'])
  })
})

describe('historyFromReviews (oráculo)', () => {
  const feita = (c: string, d: string, concluida: string) =>
    completeReview(rv(c, d), concluida, 'alta', `nota ${c}`)

  test('resultado mais recente primeiro', () => {
    const h = historyFromReviews([
      feita('ch01', '2026-09-02', '2026-09-03'),
      feita('ch02', '2026-09-08', '2026-09-09'),
      feita('ch03', '2026-09-04', '2026-09-05'),
    ])
    expect(h.map((x) => x.completedAt)).toEqual(['2026-09-09', '2026-09-05', '2026-09-03'])
    expect(h.map((x) => x.notes)).toEqual(['nota ch02', 'nota ch03', 'nota ch01'])
  })

  test('só entram revisões concluídas com retenção', () => {
    const h = historyFromReviews([rv('ch01', '2026-09-02'), feita('ch02', '2026-09-08', '2026-09-09')])
    expect(h).toHaveLength(1)
    expect(h[0]?.reviewId).toBe('ch02-2026-09-08')
  })
})

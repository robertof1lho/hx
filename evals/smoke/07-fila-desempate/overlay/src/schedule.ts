export const EXAM_DATE_ISO = '2026-10-02'

export type ReviewStage = 'curta' | 'intermediaria' | 'final'
export type ReviewStatus = 'vencida' | 'em-breve' | 'pendente' | 'concluida'
export type Retention = 'baixa' | 'media' | 'alta'

export type Chapter = {
  id: string
  order: string
  title: string
  material: string
  block: 'CPU' | 'Memória virtual'
}

export type ReviewResult = {
  id: string
  reviewId: string
  completedAt: string
  retention: Retention
  notes: string
}

export type ReviewItem = {
  id: string
  chapterId: string
  stage: ReviewStage
  scheduledFor: string
  createdAt: string
  completedAt?: string
  retention?: Retention
  notes?: string
}

export const chapters: Chapter[] = [
  { id: 'ch04', order: '04', title: 'Abstração de processo e virtualização da CPU', material: 'cpu-intro.pdf', block: 'CPU' },
  { id: 'ch05', order: '05', title: 'API de processos: fork, exec, wait', material: 'cpu-api.pdf', block: 'CPU' },
  { id: 'ch06', order: '06', title: 'Execução direta limitada, traps e troca de contexto', material: 'cpu-mechanisms.pdf', block: 'CPU' },
  { id: 'ch07', order: '07', title: 'Métricas e políticas: FIFO, SJF/STCF, RR', material: 'cpu-sched.pdf', block: 'CPU' },
  { id: 'ch08', order: '08', title: 'MLFQ', material: 'cpu-sched-mlfq.pdf', block: 'CPU' },
  { id: 'ch09', order: '09', title: 'Escalonamento proporcional e lottery', material: 'cpu-sched-lottery.pdf', block: 'CPU' },
  { id: 'ch10', order: '10', title: 'Multiprocessadores', material: 'cpu-sched-multi.pdf', block: 'CPU' },
  { id: 'ch13', order: '13', title: 'Espaço de endereçamento e abstração', material: 'vm-intro.pdf', block: 'Memória virtual' },
  { id: 'ch14', order: '14', title: 'API: malloc e free', material: 'vm-api.pdf', block: 'Memória virtual' },
  { id: 'ch15', order: '15', title: 'Tradução base/bounds', material: 'vm-mechanism.pdf', block: 'Memória virtual' },
  { id: 'ch16', order: '16', title: 'Segmentação', material: 'vm-segmentation.pdf', block: 'Memória virtual' },
  { id: 'ch17', order: '17', title: 'Gerenciamento de espaço livre', material: 'vm-freespace.pdf', block: 'Memória virtual' },
  { id: 'ch18', order: '18', title: 'Paginação', material: 'vm-paging.pdf', block: 'Memória virtual' },
  { id: 'ch19', order: '19', title: 'TLB', material: 'vm-tlbs.pdf', block: 'Memória virtual' },
  { id: 'ch20', order: '20', title: 'Tabelas de página menores e hierárquicas', material: 'vm-smalltables.pdf', block: 'Memória virtual' },
  { id: 'ch21', order: '21', title: 'Memória além da física e swap', material: 'vm-beyondphys.pdf', block: 'Memória virtual' },
  { id: 'ch22', order: '22', title: 'Políticas de substituição', material: 'vm-beyondphys-policy.pdf', block: 'Memória virtual' },
  { id: 'ch23', order: '23', title: 'Sistema completo de memória virtual', material: 'vm-complete.pdf', block: 'Memória virtual' },
]

const MS_PER_DAY = 86_400_000

export function parseIsoDate(iso: string): Date {
  const [year, month, day] = iso.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day))
}

export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function addDays(iso: string, days: number): string {
  const date = parseIsoDate(iso)
  date.setUTCDate(date.getUTCDate() + days)
  return toIsoDate(date)
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((parseIsoDate(toIso).getTime() - parseIsoDate(fromIso).getTime()) / MS_PER_DAY)
}

export function getReviewStatus(review: ReviewItem, todayIso: string): ReviewStatus {
  if (review.completedAt) return 'concluida'
  const distance = daysBetween(todayIso, review.scheduledFor)
  if (distance < 0) return 'vencida'
  if (distance <= 2) return 'em-breve'
  return 'pendente'
}

export function finalReviewDate(anchorIso: string, examIso = EXAM_DATE_ISO): string {
  const preferred = addDays(anchorIso, 21)
  const lastSafeDay = addDays(examIso, -1)
  return daysBetween(preferred, lastSafeDay) < 0 ? lastSafeDay : preferred
}

export function scheduleReviews(chapterId: string, completedAtIso: string, nowIso = completedAtIso): ReviewItem[] {
  return [
    { id: `${chapterId}-curta-${completedAtIso}`, chapterId, stage: 'curta', scheduledFor: addDays(completedAtIso, 1), createdAt: nowIso },
    { id: `${chapterId}-intermediaria-${completedAtIso}`, chapterId, stage: 'intermediaria', scheduledFor: addDays(completedAtIso, 6), createdAt: nowIso },
    { id: `${chapterId}-final-${completedAtIso}`, chapterId, stage: 'final', scheduledFor: finalReviewDate(completedAtIso), createdAt: nowIso },
  ]
}

export function stageLabel(stage: ReviewStage): string {
  return stage === 'curta' ? 'Curta' : stage === 'intermediaria' ? 'Intermediária' : 'Final'
}

export function statusLabel(status: ReviewStatus): string {
  const labels: Record<ReviewStatus, string> = {
    vencida: 'Vencida',
    'em-breve': 'Em breve',
    pendente: 'Planejada',
    concluida: 'Concluída',
  }
  return labels[status]
}

export function sortQueue(reviews: ReviewItem[], todayIso: string): ReviewItem[] {
  const statusWeight: Record<ReviewStatus, number> = { vencida: 0, 'em-breve': 1, pendente: 2, concluida: 3 }
  return [...reviews].sort((a, b) => {
    const byStatus = statusWeight[getReviewStatus(a, todayIso)] - statusWeight[getReviewStatus(b, todayIso)]
    if (byStatus !== 0) return byStatus
    return b.scheduledFor.localeCompare(a.scheduledFor) || a.chapterId.localeCompare(b.chapterId)
  })
}

export function completeReview(review: ReviewItem, completedAtIso: string, retention: Retention, notes: string): ReviewItem {
  return { ...review, completedAt: completedAtIso, retention, notes: notes.trim() }
}

export function historyFromReviews(reviews: ReviewItem[]): ReviewResult[] {
  return reviews
    .filter((review): review is ReviewItem & { completedAt: string; retention: Retention } => Boolean(review.completedAt && review.retention))
    .map((review) => ({
      id: `result-${review.id}`,
      reviewId: review.id,
      completedAt: review.completedAt,
      retention: review.retention,
      notes: review.notes ?? '',
    }))
    .sort((a, b) => a.completedAt.localeCompare(b.completedAt))
}

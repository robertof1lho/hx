// Testes ocultos do oráculo 08 (o agente não os vê). O check.sh copia este arquivo para
// hx-oracle/oracle.test.ts no workspace e roda `bun test`. Contrato: task.md.
// Só usa exports que já existiam (db, agendarRevisao, avaliarRevisao, filaRevisaoRoutes) e o
// servidor real; a forma interna do conserto (nomes de funções novas) fica livre.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { db, initSchema } from '../server/db'
import { agendarRevisao, avaliarRevisao } from '../server/db.filaRevisao'
import { filaRevisaoRoutes } from '../server/routes/filaRevisao'

type Row = { id: string; status: string; janela: string; data_agendada: string }
const GET = filaRevisaoRoutes.GET as unknown as (r: Request) => Response | Promise<Response>

async function get(path: string) {
  const res = await GET(new Request(`http://localhost${path}`))
  return { res, body: (await res.json()) as unknown }
}

const seed: Record<string, string> = {}
function seedAll() {
  initSchema()
  db.exec('DELETE FROM fila_revisao')
  db.exec('DELETE FROM sessoes')
  seed.r1 = agendarRevisao({ data_agendada: '2026-09-03', janela: 'curta' }).id
  seed.r2 = agendarRevisao({ data_agendada: '2026-09-07', janela: 'intermediária' }).id
  seed.r3 = agendarRevisao({ data_agendada: '2026-10-01', janela: 'final' }).id
  seed.r4 = agendarRevisao({ data_agendada: '2026-09-02', janela: 'curta' }).id
  seed.r5 = agendarRevisao({ data_agendada: '2026-09-05', janela: 'final' }).id
  avaliarRevisao(seed.r4 as string, { nota: 1 })
  avaliarRevisao(seed.r5 as string, { nota: 0 })
}
const ids = (body: unknown) => (body as Row[]).map((r) => r.id)
const names = (body: unknown) => ids(body).map((id) => Object.keys(seed).find((k) => seed[k] === id))

beforeEach(seedAll)

describe('GET /api/fila_revisao com filtros (oráculo)', () => {
  test('sem filtro: tudo, pendentes primeiro e por data', async () => {
    const { res, body } = await get('/api/fila_revisao')
    expect(res.status).toBe(200)
    expect(names(body)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5'])
  })

  test('?status= filtra', async () => {
    expect(names((await get('/api/fila_revisao?status=pendente')).body)).toEqual(['r1', 'r2', 'r3'])
    expect(names((await get('/api/fila_revisao?status=realizada')).body)).toEqual(['r4', 'r5'])
  })

  test('?janela= filtra, inclusive com acento codificado', async () => {
    expect(names((await get('/api/fila_revisao?janela=curta')).body)).toEqual(['r1', 'r4'])
    expect(names((await get('/api/fila_revisao?janela=final')).body)).toEqual(['r3', 'r5'])
    const q = encodeURIComponent('intermediária')
    expect(names((await get(`/api/fila_revisao?janela=${q}`)).body)).toEqual(['r2'])
  })

  test('filtros combinados (E) e combinação sem resultado devolve [] com 200', async () => {
    expect(names((await get('/api/fila_revisao?status=realizada&janela=final')).body)).toEqual(['r5'])
    expect(names((await get('/api/fila_revisao?janela=final&status=pendente')).body)).toEqual(['r3'])
    const vazio = await get(`/api/fila_revisao?status=realizada&janela=${encodeURIComponent('intermediária')}`)
    expect(vazio.res.status).toBe(200)
    expect(vazio.body).toEqual([])
  })

  test('valor inválido ou vazio: 400 com { error }', async () => {
    for (const q of ['status=feito', 'janela=semanal', 'status=', 'janela=', 'status=pendente&janela=x']) {
      const { res, body } = await get(`/api/fila_revisao?${q}`)
      expect(res.status).toBe(400)
      expect(typeof (body as { error?: unknown }).error).toBe('string')
    }
  })

  test('parâmetro desconhecido é ignorado', async () => {
    expect(names((await get('/api/fila_revisao?foo=bar')).body)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5'])
  })
})

describe('GET /api/fila_revisao/resumo (oráculo)', () => {
  test('conta total, pendentes, realizadas e por janela (zeros incluídos)', async () => {
    const { res, body } = await get('/api/fila_revisao/resumo')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type') ?? '').toContain('json')
    expect(body).toEqual({
      total: 5,
      pendentes: 3,
      realizadas: 2,
      por_janela: { curta: 2, intermediária: 1, final: 2 },
    })
  })

  test('fila vazia: tudo zero', async () => {
    db.exec('DELETE FROM fila_revisao')
    expect((await get('/api/fila_revisao/resumo')).body).toEqual({
      total: 0,
      pendentes: 0,
      realizadas: 0,
      por_janela: { curta: 0, intermediária: 0, final: 0 },
    })
  })

  test('o resumo ignora filtros na query', async () => {
    expect(((await get('/api/fila_revisao/resumo?status=pendente')).body as { total: number }).total).toBe(5)
  })
})

describe('pelo servidor real (oráculo)', () => {
  let proc: ReturnType<typeof Bun.spawn> | undefined
  let base = ''

  beforeAll(async () => {
    proc = Bun.spawn(['bun', 'server/index.ts'], {
      cwd: `${import.meta.dir}/..`,
      env: { ...process.env, API_PORT: '0' },
      stdout: 'pipe',
      stderr: 'ignore',
    })
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader()
    const decoder = new TextDecoder()
    let seen = ''
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline && !base) {
      const { value, done } = await reader.read()
      if (done) break
      seen += decoder.decode(value)
      const m = /https?:\/\/[^\s]+/.exec(seen)
      if (m) base = m[0].replace(/\/$/, '')
    }
  }, 20_000)

  afterAll(() => {
    proc?.kill()
  })

  test('rotas /api/fila_revisao e /api/fila_revisao/resumo respondem pelo Bun.serve', async () => {
    expect(base).not.toBe('')
    const resumo = await fetch(`${base}/api/fila_revisao/resumo`)
    expect(resumo.status).toBe(200)
    expect(await resumo.json()).toEqual({
      total: 5,
      pendentes: 3,
      realizadas: 2,
      por_janela: { curta: 2, intermediária: 1, final: 2 },
    })
    const pendentes = await fetch(`${base}/api/fila_revisao?status=pendente`)
    expect(names(await pendentes.json())).toEqual(['r1', 'r2', 'r3'])
    expect((await fetch(`${base}/api/fila_revisao?status=nope`)).status).toBe(400)
  }, 20_000)
})

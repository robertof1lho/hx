// Testes ocultos do caso 04 (F4, parte da API; o agente não os vê). Tirados de test/evals.test.ts
// do commit 658fe7b do observatório e reescritos para o contrato público: `[hx] root` num toml lido
// por loadConfig, as rotas HTTP pelo handler de createServer e os números das fixtures reais.
// Nada de nome interno (baselineId, resolveHx, Config.hx): o id vem da própria lista, a forma do
// hash fica livre. Fora: arquivo malformado, diretório ausente, parâmetro faltando, caso presente
// num lado só e desempate entre pioras — a tarefa não fixa nenhum deles.
import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { createServer } from "../src/server.ts";

const REPO = join(import.meta.dir, "..");
const FIX = join(REPO, "test", "fixtures", "evals");
const ARQ_A = "baseline-f05ae73.json"; // mais antigo
const ARQ_B = "baseline-df34c2d.json"; // mais novo

interface RawAttempt {
  case: string;
  attempt: number;
  pass: boolean;
  failureClass: string | null;
  usdEquivalent: number;
  iterations: number;
}
interface RawBaseline {
  hx: string;
  ts: string;
  summary: Record<string, unknown> & {
    pass1: number;
    cases: { case: string; passes: number; attempts: number; pass1: number; usdMean: number }[];
  };
  attempts: RawAttempt[];
}
const raw = (arq: string): RawBaseline => JSON.parse(readFileSync(join(FIX, arq), "utf8")) as RawBaseline;

const tmp = mkdtempSync(join(tmpdir(), "obs-oraculo-evals-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Raiz de hx temporária com `docs/evals/` e um observatorio.toml apontando para ela por `[hx] root`. */
function hxRoot(name: string, files: Record<string, string>): (path: string) => Promise<Response> {
  const root = join(tmp, name);
  const evalsDir = join(root, "docs", "evals");
  mkdirSync(evalsDir, { recursive: true });
  for (const [arq, body] of Object.entries(files)) writeFileSync(join(evalsDir, arq), body);
  const toml = join(tmp, `${name}.toml`);
  writeFileSync(toml, `port = 0\n\n[hx]\nroot = ${JSON.stringify(root)}\n`);
  const app = createServer(loadConfig(toml));
  return async (path) => await app.fetch(new Request(`http://localhost${path}`));
}

const real = hxRoot("hx", {
  [ARQ_A]: readFileSync(join(FIX, ARQ_A), "utf8"),
  [ARQ_B]: readFileSync(join(FIX, ARQ_B), "utf8"),
});

interface Head {
  id: string;
  hx: string;
  suite: string;
  repeat: number;
  ts: string;
  summary: Record<string, unknown>;
}

async function list(get: (p: string) => Promise<Response>): Promise<Head[]> {
  const res = await get("/api/evals");
  expect(res.status).toBe(200);
  return (await res.json()) as Head[];
}
async function idsOf(get: (p: string) => Promise<Response>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const b of await list(get)) out[b.hx] = b.id;
  return out;
}

describe("oráculo F4: GET /api/evals (C1)", () => {
  test("os 2 baselines reais, mais novo primeiro, com id, hx, suite, repeat, ts e o summary", async () => {
    const l = await list(real);
    expect(l.map((b) => b.hx)).toEqual(["df34c2d", "f05ae73"]);
    const [b, a] = l;
    expect(b).toMatchObject({ hx: "df34c2d", suite: "smoke", repeat: 3, ts: raw(ARQ_B).ts });
    expect(b?.summary).toMatchObject({ attempts: 24, pass1: 0.875, passes: 21, usdPerResolved: 0.546351, tokensPerResolved: 463921 });
    expect(a?.summary).toMatchObject({ attempts: 15, pass1: 1 });
    expect(b?.summary).toEqual(raw(ARQ_B).summary);
    expect(typeof b?.id).toBe("string");
    expect(b?.id).not.toBe(a?.id);
  });

  test("id estável entre pedidos e entre servidores", async () => {
    const um = await idsOf(real);
    const dois = await idsOf(real);
    expect(dois).toEqual(um);
    const outro = hxRoot("hx-outro", {
      [ARQ_A]: readFileSync(join(FIX, ARQ_A), "utf8"),
      [ARQ_B]: readFileSync(join(FIX, ARQ_B), "utf8"),
    });
    expect(await idsOf(outro)).toEqual(um);
  });
});

interface Caso {
  case: string;
  tentativas: number;
  passes: number;
  pass1: number;
  custoMedio: number;
  iteracoesMedia: number;
  falhas: Record<string, number>;
  ferramentasComErro: number;
}

describe("oráculo F4: GET /api/evals/:id (C2)", () => {
  for (const [arq, hx] of [
    [ARQ_B, "df34c2d"],
    [ARQ_A, "f05ae73"],
  ] as const) {
    test(`agregação por caso de ${hx} confere com as tentativas cruas e com summary.cases`, async () => {
      const id = (await idsOf(real))[hx] as string;
      const res = await real(`/api/evals/${id}`);
      expect(res.status).toBe(200);
      const d = (await res.json()) as { id: string; hx: string; casos: Caso[] };
      const b = raw(arq);
      expect(d.id).toBe(id);
      expect(d.hx).toBe(hx);
      const nomes = [...new Set(b.attempts.map((a) => a.case))].sort();
      expect(d.casos.map((c) => c.case).sort()).toEqual(nomes);
      for (const c of d.casos) {
        const ts = b.attempts.filter((a) => a.case === c.case);
        const passes = ts.filter((a) => a.pass).length;
        expect(c.tentativas).toBe(ts.length);
        expect(c.passes).toBe(passes);
        expect(c.pass1).toBeCloseTo(passes / ts.length, 12);
        expect(c.custoMedio).toBeCloseTo(ts.reduce((s, a) => s + a.usdEquivalent, 0) / ts.length, 9);
        expect(c.iteracoesMedia).toBeCloseTo(ts.reduce((s, a) => s + a.iterations, 0) / ts.length, 9);
        const falhas: Record<string, number> = {};
        for (const a of ts) if (a.failureClass !== null) falhas[a.failureClass] = (falhas[a.failureClass] ?? 0) + 1;
        expect(c.falhas).toEqual(falhas);
        expect(typeof c.ferramentasComErro).toBe("number");
        // Contra summary.cases (calculado pelo próprio hx).
        const s = b.summary.cases.find((x) => x.case === c.case);
        expect(s).toBeDefined();
        expect(c.passes).toBe(s?.passes ?? -1);
        expect(c.pass1).toBeCloseTo(s?.pass1 ?? -1, 9);
        expect(c.custoMedio).toBeCloseTo(s?.usdMean ?? -1, 9);
      }
    });
  }

  test("caso 08-fila-resumo de df34c2d: 0 de 3", async () => {
    const id = (await idsOf(real)).df34c2d as string;
    const d = (await (await real(`/api/evals/${id}`)).json()) as { casos: Caso[] };
    expect(d.casos.find((c) => c.case === "08-fila-resumo")).toMatchObject({ tentativas: 3, passes: 0, pass1: 0 });
  });

  test("id inexistente → 404", async () => {
    expect((await real("/api/evals/000000000000")).status).toBe(404);
  });
});

interface M {
  a: number | null;
  b: number | null;
  delta: number | null;
}
interface Cmp {
  a: { id: string; hx: string; ts: string };
  b: { id: string; hx: string; ts: string };
  resumo: Record<string, M>;
  casos: ({ case: string; piorou: boolean } & Record<string, M>)[];
}

describe("oráculo F4: GET /api/evals/compare (C3)", () => {
  test("A×B real: lados, resumo com delta B − A, custo por resolvido do caso, nenhuma piora", async () => {
    const ids = await idsOf(real);
    const res = await real(`/api/evals/compare?a=${ids.f05ae73}&b=${ids.df34c2d}`);
    expect(res.status).toBe(200);
    const c = (await res.json()) as Cmp;
    expect(c.a).toMatchObject({ id: ids.f05ae73, hx: "f05ae73" });
    expect(c.b).toMatchObject({ id: ids.df34c2d, hx: "df34c2d" });
    expect(c.resumo.pass1?.a).toBe(1);
    expect(c.resumo.pass1?.b).toBe(0.875);
    expect(c.resumo.pass1?.delta).toBeCloseTo(-0.125, 12);
    expect(c.resumo.usdPerResolved?.b).toBe(0.546351);
    expect(c.resumo.tokensPerResolved?.b).toBe(463921);
    const ra = raw(ARQ_A).summary;
    const rb = raw(ARQ_B).summary;
    expect(c.resumo.iterationsMean?.delta).toBeCloseTo((rb.iterationsMean as number) - (ra.iterationsMean as number), 9);
    expect(c.resumo.cacheHitRate?.a).toBe(ra.cacheHitRate as number);
    expect(c.resumo.cacheHitRate?.b).toBe(rb.cacheHitRate as number);
    // Todos os casos comuns ficam 3/3 nos dois lados: nenhum piorou.
    const comuns = [...new Set(raw(ARQ_A).attempts.map((a) => a.case))];
    for (const nome of comuns) {
      const x = c.casos.find((k) => k.case === nome);
      expect(x?.piorou).toBe(false);
      expect(x?.pass1).toEqual({ a: 1, b: 1, delta: 0 });
    }
    const tb = raw(ARQ_B).attempts.filter((a) => a.case === "01-visao-geral");
    const usd = tb.reduce((s, a) => s + a.usdEquivalent, 0);
    const caso01 = c.casos.find((x) => x.case === "01-visao-geral");
    expect(caso01?.custoPorResolvido?.b).toBeCloseTo(usd / tb.filter((a) => a.pass).length, 9);
    expect(caso01?.iteracoesMedia?.b).toBeCloseTo(tb.reduce((s, a) => s + a.iterations, 0) / tb.length, 9);
  });

  test("pioras marcadas e primeiro na ordem", async () => {
    // Derivado de f05ae73: 02-programa cai 3/3→1/3 e 04-revisoes 3/3→2/3; os demais iguais.
    const base = raw(ARQ_A);
    const flips: Record<string, number> = { "02-programa": 2, "04-revisoes": 1 };
    const seen: Record<string, number> = {};
    const sint = {
      ...base,
      hx: "sintetico",
      ts: "2026-10-04T00:00:00.000Z",
      attempts: base.attempts.map((a) => {
        seen[a.case] = (seen[a.case] ?? 0) + 1;
        return (seen[a.case] ?? 0) <= (flips[a.case] ?? 0) ? { ...a, pass: false } : a;
      }),
    };
    const get = hxRoot("hx-sint", {
      [ARQ_A]: readFileSync(join(FIX, ARQ_A), "utf8"),
      "baseline-sintetico.json": JSON.stringify(sint),
    });
    const ids = await idsOf(get);
    expect(Object.keys(ids).sort()).toEqual(["f05ae73", "sintetico"]);
    const res = await get(`/api/evals/compare?a=${ids.f05ae73}&b=${ids.sintetico}`);
    expect(res.status).toBe(200);
    const c = (await res.json()) as Cmp;
    expect(c.casos.map((x) => x.case).sort()).toEqual(["01-visao-geral", "02-programa", "03-sessoes", "04-revisoes", "05-simulados"]);
    expect(c.casos.slice(0, 2).map((x) => x.case).sort()).toEqual(["02-programa", "04-revisoes"]);
    expect(c.casos.map((x) => x.piorou)).toEqual([true, true, false, false, false]);
    const p02 = c.casos.find((x) => x.case === "02-programa");
    expect(p02?.pass1?.a).toBe(1);
    expect(p02?.pass1?.b).toBeCloseTo(1 / 3, 12);
    expect(p02?.pass1?.delta).toBeCloseTo(-2 / 3, 12);
    expect(c.casos.find((x) => x.case === "04-revisoes")?.pass1?.delta).toBeCloseTo(-1 / 3, 12);
  });

  test("inverter A e B inverte o sinal dos deltas", async () => {
    const ids = await idsOf(real);
    const c = (await (await real(`/api/evals/compare?a=${ids.df34c2d}&b=${ids.f05ae73}`)).json()) as Cmp;
    expect(c.resumo.pass1?.delta).toBeCloseTo(0.125, 12);
    expect(c.casos.every((x) => !x.piorou)).toBe(true);
  });

  test("ids inexistentes → 404; mesmo id → 400", async () => {
    const ids = await idsOf(real);
    expect((await real(`/api/evals/compare?a=000000000000&b=${ids.df34c2d}`)).status).toBe(404);
    expect((await real(`/api/evals/compare?a=${ids.f05ae73}&b=000000000000`)).status).toBe(404);
    expect((await real(`/api/evals/compare?a=${ids.f05ae73}&b=${ids.f05ae73}`)).status).toBe(400);
  });
});

describe("oráculo F4: config", () => {
  test("observatorio.toml do repositório traz [hx] root", () => {
    const t = Bun.TOML.parse(readFileSync(join(REPO, "observatorio.toml"), "utf8")) as { hx?: { root?: unknown } };
    expect(typeof t.hx?.root).toBe("string");
    expect(String(t.hx?.root).length).toBeGreaterThan(0);
  });

  test("as rotas existentes continuam respondendo", async () => {
    expect((await real("/api/projects")).status).toBe(200);
  });
});

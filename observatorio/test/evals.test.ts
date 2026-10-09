// Evals do hx: leitor de baselines, rotas /api/evals e config `[hx] root`.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_HX_ROOT, loadConfig, resolveHx, type Config } from "../src/config.ts";
import { createServer } from "../src/server.ts";
import { baselineId } from "../src/sources/evals.ts";

const FIX = join(import.meta.dir, "fixtures", "evals");
const ARQ_A = "baseline-f05ae73.json"; // mais antigo
const ARQ_B = "baseline-df34c2d.json"; // mais novo
const ID_A = baselineId(ARQ_A);
const ID_B = baselineId(ARQ_B);

interface RawAttempt {
  case: string;
  attempt: number;
  pass: boolean;
  failureClass: string | null;
  usdEquivalent: number;
  iterations: number;
  tokens: number;
  tokensCached: number;
  tools: Record<string, { calls: number; erro: number; bloqueado: number }>;
}
interface RawBaseline {
  hx: string;
  summary: { pass1: number; passK: number; cases: { case: string; passes: number; attempts: number; pass1: number; usdMean: number }[] };
  attempts: RawAttempt[];
}

const raw = (arq: string): RawBaseline => JSON.parse(readFileSync(join(FIX, arq), "utf8")) as RawBaseline;

const tmp = mkdtempSync(join(tmpdir(), "obs-evals-"));
const hxRoot = join(tmp, "hx");
const evalsDir = join(hxRoot, "docs", "evals");

function app(root: string = hxRoot) {
  const config: Config = { port: 0, projects: [], hx: { root } };
  return createServer(config);
}

async function get(path: string, root?: string): Promise<{ status: number; body: unknown }> {
  const res = await app(root).fetch(new Request(`http://localhost${path}`));
  return { status: res.status, body: await res.json() };
}

beforeAll(() => {
  mkdirSync(evalsDir, { recursive: true });
  copyFileSync(join(FIX, ARQ_A), join(evalsDir, ARQ_A));
  copyFileSync(join(FIX, ARQ_B), join(evalsDir, ARQ_B));
  writeFileSync(join(evalsDir, "baseline-quebrado.json"), "{ não é json");
  writeFileSync(join(evalsDir, "baseline-sem-campos.json"), JSON.stringify({ hx: "x" }));
  writeFileSync(join(evalsDir, "outro.json"), "{}");
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("GET /api/evals", () => {
  test("lista os 2 baselines reais, mais novo primeiro, com o summary; ignora malformados", async () => {
    const { status, body } = await get("/api/evals");
    expect(status).toBe(200);
    const list = body as { id: string; hx: string; suite: string; repeat: number; ts: string; summary: Record<string, number> }[];
    expect(list.map((b) => b.hx)).toEqual(["df34c2d", "f05ae73"]);
    expect(list[0]?.id).toBe(ID_B);
    expect(list[1]?.id).toBe(ID_A);
    expect(ID_B).toMatch(/^[0-9a-f]{12}$/);
    expect(list[0]?.suite).toBe("smoke");
    expect(list[0]?.repeat).toBe(3);
    expect(list[0]?.summary.attempts).toBe(24);
    expect(list[0]?.summary.pass1).toBe(0.875);
    expect(list[0]?.summary.passes).toBe(21);
    expect(list[0]?.summary.usdPerResolved).toBe(0.546351);
    expect(list[0]?.summary.tokensPerResolved).toBe(463921);
    expect(list[1]?.summary.attempts).toBe(15);
    expect(list[1]?.summary.pass1).toBe(1);
    expect(Object.keys(list[0] ?? {}).sort()).toEqual(["hx", "id", "repeat", "suite", "summary", "ts"]);
  });

  test("id é determinístico (hash do nome do arquivo)", () => {
    expect(baselineId(ARQ_B)).toBe(ID_B);
    expect(ID_A).not.toBe(ID_B);
  });

  test("diretório ausente → []", async () => {
    const { status, body } = await get("/api/evals", join(tmp, "nao-existe"));
    expect(status).toBe(200);
    expect(body).toEqual([]);
  });
});

describe("GET /api/evals/:id", () => {
  for (const [arq, id] of [[ARQ_B, ID_B], [ARQ_A, ID_A]] as const) {
    test(`agregação por caso de ${arq} confere com as tentativas cruas e com summary.cases`, async () => {
      const { status, body } = await get(`/api/evals/${id}`);
      expect(status).toBe(200);
      const d = body as {
        id: string;
        hx: string;
        casos: {
          case: string;
          tentativas: number;
          passes: number;
          pass1: number;
          custoMedio: number;
          iteracoesMedia: number;
          falhas: Record<string, number>;
          ferramentasComErro: number;
          tentativasDetalhe: { attempt: number; pass: boolean; outcome: string; failureClass: string | null; oracleExit: number; usd: number; iterations: number; tokens: number }[];
        }[];
      };
      const b = raw(arq);
      expect(d.id).toBe(id);
      expect(d.hx).toBe(b.hx);
      const nomes = [...new Set(b.attempts.map((a) => a.case))].sort();
      expect(d.casos.map((c) => c.case)).toEqual(nomes);
      let totalTentativas = 0;
      for (const c of d.casos) {
        const ts = b.attempts.filter((a) => a.case === c.case);
        totalTentativas += c.tentativas;
        const passes = ts.filter((a) => a.pass).length;
        expect(c.tentativas).toBe(ts.length);
        expect(c.passes).toBe(passes);
        expect(c.pass1).toBeCloseTo(passes / ts.length, 12);
        expect(c.custoMedio).toBeCloseTo(ts.reduce((s, a) => s + a.usdEquivalent, 0) / ts.length, 9);
        expect(c.iteracoesMedia).toBeCloseTo(ts.reduce((s, a) => s + a.iterations, 0) / ts.length, 9);
        let erros = 0;
        for (const a of ts) for (const t of Object.values(a.tools)) erros += t.erro;
        expect(c.ferramentasComErro).toBe(erros);
        const falhas: Record<string, number> = {};
        for (const a of ts) if (a.failureClass !== null) falhas[a.failureClass] = (falhas[a.failureClass] ?? 0) + 1;
        expect(c.falhas).toEqual(falhas);
        expect(c.tentativasDetalhe.length).toBe(ts.length);
        expect(c.tentativasDetalhe.map((t) => t.attempt)).toEqual(ts.map((a) => a.attempt));
        // Contra summary.cases (calculado pelo próprio hx).
        const s = b.summary.cases.find((x) => x.case === c.case);
        expect(s).toBeDefined();
        expect(c.passes).toBe(s?.passes ?? -1);
        expect(c.tentativas).toBe(s?.attempts ?? -1);
        expect(c.pass1).toBeCloseTo(s?.pass1 ?? -1, 9);
        expect(c.custoMedio).toBeCloseTo(s?.usdMean ?? -1, 9);
      }
      expect(totalTentativas).toBe(b.attempts.length);
    });
  }

  test("caso 08-fila-resumo de df34c2d: 0/3, 1 ferramenta com erro, detalhe com oracleExit", async () => {
    const { body } = await get(`/api/evals/${ID_B}`);
    const caso = (body as { casos: { case: string; passes: number; pass1: number; ferramentasComErro: number; tentativasDetalhe: { pass: boolean; oracleExit: number; usd: number; iterations: number; tokens: number }[] }[] }).casos.find(
      (c) => c.case === "08-fila-resumo",
    );
    expect(caso?.passes).toBe(0);
    expect(caso?.pass1).toBe(0);
    expect(caso?.ferramentasComErro).toBe(1);
    expect(caso?.tentativasDetalhe.map((t) => t.oracleExit)).toEqual([1, 1, 1]);
    expect(caso?.tentativasDetalhe[1]).toMatchObject({ pass: false, usd: 0.652539, iterations: 31, tokens: 445045 });
  });

  test("id inexistente → 404 no formato { error }", async () => {
    const { status, body } = await get("/api/evals/000000000000");
    expect(status).toBe(404);
    expect(typeof (body as { error: string }).error).toBe("string");
  });
});

describe("GET /api/evals/compare", () => {
  interface M {
    a: number | null;
    b: number | null;
    delta: number | null;
  }
  interface Cmp {
    a: { id: string; hx: string; ts: string };
    b: { id: string; hx: string; ts: string };
    resumo: Record<"pass1" | "passK" | "usdPerResolved" | "tokensPerResolved" | "cacheHitRate" | "iterationsMean", M>;
    casos: { case: string; piorou: boolean; pass1: M; custoMedio: M; custoPorResolvido: M; tokensPorResolvido: M; cacheHitRate: M; iteracoesMedia: M }[];
  }

  test("A×B: resumo com deltas (b − a) e pioras primeiro", async () => {
    const { status, body } = await get(`/api/evals/compare?a=${ID_A}&b=${ID_B}`);
    expect(status).toBe(200);
    const c = body as Cmp;
    expect(c.a).toMatchObject({ id: ID_A, hx: "f05ae73" });
    expect(c.b).toMatchObject({ id: ID_B, hx: "df34c2d" });
    const ra = raw(ARQ_A).summary;
    expect(c.resumo.pass1.a).toBe(ra.pass1);
    expect(c.resumo.pass1.b).toBe(0.875);
    expect(c.resumo.pass1.delta).toBeCloseTo(0.875 - 1, 12);
    expect(c.resumo.usdPerResolved).toMatchObject({ a: 0, b: 0.546351 });
    expect(c.resumo.tokensPerResolved.b).toBe(463921);
    expect(c.resumo.iterationsMean.delta).toBeCloseTo(22.541666666666668 - 27.8, 9);
    // f05ae73 não tem tokensPerResolved no summary → lado ausente → delta null.
    expect(c.resumo.tokensPerResolved.a).toBeNull();
    expect(c.resumo.tokensPerResolved.delta).toBeNull();

    // Casos: união dos nomes; piorou = pass1 de B < pass1 de A.
    // No par real nenhum caso comum piora (todos 3/3 nos dois lados).
    expect(c.casos.some((x) => x.piorou)).toBe(false);
    const nomes = [...new Set([...raw(ARQ_A).attempts, ...raw(ARQ_B).attempts].map((x) => x.case))].sort();
    expect(c.casos.map((x) => x.case)).toEqual(nomes);
    // Caso só em B (08-fila-resumo, 0/3): lado A nulo, delta nulo, não conta como piora.
    const soB = c.casos.find((x) => x.case === "08-fila-resumo");
    expect(soB?.pass1).toEqual({ a: null, b: 0, delta: null });
    expect(soB?.custoMedio.a).toBeNull();
    expect(soB?.custoMedio.delta).toBeNull();
    expect(soB?.piorou).toBe(false);
    // Custo por resolvido do caso = soma usd / passes (calculado das tentativas cruas).
    const tb = raw(ARQ_B).attempts.filter((a) => a.case === "01-visao-geral");
    const esperado = tb.reduce((s, a) => s + a.usdEquivalent, 0) / tb.filter((a) => a.pass).length;
    const caso01 = c.casos.find((x) => x.case === "01-visao-geral");
    expect(caso01?.custoPorResolvido.b).toBeCloseTo(esperado, 9);
    // Caso sem passes → custo por resolvido null.
    expect(soB?.custoPorResolvido.b).toBeNull();
    const cacheB = tb.reduce((s, a) => s + a.tokensCached, 0) / tb.reduce((s, a) => s + a.tokens, 0);
    expect(caso01?.cacheHitRate.b).toBeCloseTo(cacheB, 12);
  });

  test("pioras primeiro (maior queda primeiro), depois por nome; caso só em A tem B nulo", async () => {
    // Baseline sintético derivado da fixture f05ae73: 02 cai 3/3→1/3, 04 cai 3/3→2/3, 01 sobe/igual, 05 removido.
    const sintetico = raw(ARQ_A) as RawBaseline & { ts: string };
    const flips: Record<string, number> = { "02-programa": 2, "04-revisoes": 1 };
    const seen: Record<string, number> = {};
    sintetico.attempts = sintetico.attempts
      .filter((a) => a.case !== "05-simulados")
      .map((a) => {
        const n = (seen[a.case] = (seen[a.case] ?? 0) + 1);
        return n <= (flips[a.case] ?? 0) ? { ...a, pass: false } : a;
      });
    sintetico.hx = "sintetico";
    sintetico.ts = "2026-10-04T00:00:00.000Z";
    const arq = "baseline-sintetico.json";
    const dir = join(tmp, "hx-sint", "docs", "evals");
    mkdirSync(dir, { recursive: true });
    copyFileSync(join(FIX, ARQ_A), join(dir, ARQ_A));
    writeFileSync(join(dir, arq), JSON.stringify(sintetico));
    const idS = baselineId(arq);
    const { status, body } = await get(`/api/evals/compare?a=${ID_A}&b=${idS}`, join(tmp, "hx-sint"));
    expect(status).toBe(200);
    const c = body as Cmp;
    expect(c.casos.map((x) => x.case)).toEqual(["02-programa", "04-revisoes", "01-visao-geral", "03-sessoes", "05-simulados"]);
    expect(c.casos.map((x) => x.piorou)).toEqual([true, true, false, false, false]);
    expect(c.casos[0]?.pass1.delta).toBeCloseTo(-2 / 3, 12);
    expect(c.casos[1]?.pass1.delta).toBeCloseTo(-1 / 3, 12);
    expect(c.casos[0]?.custoPorResolvido.b).toBeCloseTo(0, 12); // usd = 0 nesta fixture
    expect(c.casos[4]?.pass1).toEqual({ a: 1, b: null, delta: null });
  });

  test("inverter A e B inverte o sinal dos deltas", async () => {
    const { body } = await get(`/api/evals/compare?a=${ID_B}&b=${ID_A}`);
    const c = body as Cmp;
    expect(c.resumo.pass1.delta).toBeCloseTo(0.125, 12);
    expect(c.casos.every((x) => !x.piorou)).toBe(true);
  });

  test("ids inexistentes → 404; mesmo id → 400; parâmetro faltando → 400", async () => {
    expect((await get(`/api/evals/compare?a=000000000000&b=${ID_B}`)).status).toBe(404);
    expect((await get(`/api/evals/compare?a=${ID_A}&b=000000000000`)).status).toBe(404);
    const igual = await get(`/api/evals/compare?a=${ID_A}&b=${ID_A}`);
    expect(igual.status).toBe(400);
    expect(typeof (igual.body as { error: string }).error).toBe("string");
    expect((await get(`/api/evals/compare?a=${ID_A}`)).status).toBe(400);
    expect((await get(`/api/evals/compare?b=${ID_A}`)).status).toBe(400);
    expect((await get("/api/evals/compare")).status).toBe(400);
  });
});

describe("config [hx] root", () => {
  test("relativo à pasta do toml e com ~ expandido", () => {
    const sub = join(tmp, "cfg");
    mkdirSync(sub, { recursive: true });
    const f1 = join(sub, "a.toml");
    writeFileSync(f1, '[hx]\nroot = "../hx-rel"\n');
    expect(loadConfig(f1).hx).toEqual({ root: join(tmp, "hx-rel") });
    const f2 = join(sub, "b.toml");
    writeFileSync(f2, '[hx]\nroot = "~/algum/hx"\n');
    expect(loadConfig(f2).hx).toEqual({ root: join(homedir(), "algum", "hx") });
    expect(resolveHx(loadConfig(f1))).toEqual({ root: join(tmp, "hx-rel"), evalsDir: join(tmp, "hx-rel", "docs", "evals") });
  });

  test("ausente → padrão = repositório que contém o observatório; malformado → aviso e padrão", () => {
    const sub = join(tmp, "cfg");
    mkdirSync(sub, { recursive: true });
    const f = join(sub, "c.toml");
    writeFileSync(f, "port = 1\n");
    const cfg = loadConfig(f);
    expect(cfg.hx).toBeUndefined();
    // O observatório vive em `<hx>/observatorio/`: o padrão é o pai desta pasta.
    const padrao = resolve(import.meta.dir, "..", "..");
    expect(DEFAULT_HX_ROOT).toBe(padrao);
    expect(resolveHx(cfg).root).toBe(padrao);
    const novo = join(padrao, "evals", "baselines");
    expect(resolveHx(cfg).evalsDir).toBe(existsSync(novo) ? novo : join(padrao, "docs", "evals"));
    const g = join(sub, "d.toml");
    writeFileSync(g, "[hx]\nroot = 3\n");
    const bad = loadConfig(g);
    expect(bad.hx).toBeUndefined();
    expect(bad.warnings?.some((w) => w.includes("hx.root"))).toBe(true);
    expect(resolveHx(bad).root).toBe(padrao);
  });

  test("observatorio.toml do repositório não fixa [hx] root: vale o repositório que o contém", () => {
    const cfg = loadConfig(join(import.meta.dir, "..", "observatorio.toml"));
    expect(cfg.hx).toBeUndefined();
    expect(resolveHx(cfg).root).toBe(resolve(import.meta.dir, "..", ".."));
  });
});

test("resolveHx prefere evals/baselines/ e cai em docs/evals/ quando ela não existe", () => {
  const raiz = mkdtempSync(join(tmpdir(), "obs-hxroot-"));
  const cfg: Config = { port: 0, projects: [], hx: { root: raiz } };
  expect(resolveHx(cfg).evalsDir).toBe(join(raiz, "docs", "evals"));
  mkdirSync(join(raiz, "evals", "baselines"), { recursive: true });
  expect(resolveHx(cfg).evalsDir).toBe(join(raiz, "evals", "baselines"));
});

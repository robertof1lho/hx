// Métricas de ferramentas, skills, taxas de erro, tokens por modelo, aprovação de primeira,
// custo por run concluído, bloqueios por motivo e portões, sobre uma fixture de eventos.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Aggregates, computeAggregates, createAggCache, type FileReader, fsReader } from "../src/aggregates";
import { classeDeBloqueio } from "../src/aggregates/scan.ts";

const failGit = (): null => null;
const NOW = Date.parse("2026-10-05T23:00:00Z");
const D5 = Date.parse("2026-10-05T10:00:00Z") / 1000;
const D4 = Date.parse("2026-10-04T10:00:00Z") / 1000;
// Fora da janela de 10 dias (2026-09-26 a 2026-10-05).
const FORA = Date.parse("2026-09-20T10:00:00Z") / 1000;

const root = mkdtempSync(join(tmpdir(), "agg-metricas-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

type Ev = Record<string, unknown>;
const tc = (ts: number, tool: string, result: string, args = "{}"): Ev => ({ ts, kind: "tool_call", agent: "main", tool, args, result });
const llm = (ts: number, model: string, inTokens: number, cachedTokens: number, outTokens: number, usd: number): Ev => ({
  ts,
  kind: "llm_call",
  agent: "main",
  model,
  inTokens,
  outTokens,
  usd,
  ...(cachedTokens > 0 ? { cachedTokens } : {}),
});

const RUNS: Record<string, Ev[]> = {
  // Concluído, mas a REVIEW veio depois de um CORRECT: não é aprovação de primeira.
  A: [
    { ts: D5, kind: "run_start", task: "A" },
    { ts: D5, kind: "agent_start", agent: "main", eagerSkills: ["wiki"] },
    tc(D5, "read_file", "ok 1"),
    tc(D5, "read_file", "ok 2"),
    tc(D5, "read_file", "ok 3"),
    tc(D5, "run_command", "ERROR: exit 1"),
    { ts: D5, kind: "tool_call_blocked", agent: "main", tool: "run_command", reason: "BLOCKED: the command cannot be checked (redirection '>' is not allowed). In auto mode…", target: "cat > x" },
    tc(D5, "run_command", "BLOCKED: the command cannot be checked (redirection '>' is not allowed).", '{"command": "cat > x"}'),
    tc(D5, "skill_open", "# SKILL: tdd", '{"name": "tdd"}'),
    tc(D5, "skill_open", "conteúdo do arquivo", '{"name": "tdd", "file": "ref.md"}'),
    tc(D5, "skill_open", "ERROR: unknown skill", '{"name": "nope"}'),
    llm(D5, "m1", 100, 60, 10, 1),
    { ts: D5, kind: "llm_error", agent: "main", message: "timeout" },
    { ts: D5, kind: "validation", summary: "tipos=ok | testes=FALHOU", passed: false },
    { ts: D5, kind: "correction_loop", n: 1 },
    { ts: D5, kind: "checkpoint", n: 3, phase: "CORRECT", changed: 2 },
    { ts: D5, kind: "validation", summary: "tipos=ok | testes=ok", passed: true },
    { ts: D5, kind: "review", approved: true, notes: "APPROVED" },
    { ts: D5, kind: "run_end", outcome: "completed" },
  ],
  // Aprovado de primeira; preço desconhecido.
  B: [
    { ts: D4, kind: "run_start", task: "B" },
    { ts: D4, kind: "agent_start", agent: "main", eagerSkills: ["wiki", "tdd"] },
    llm(D4, "m2", 50, 0, 5, 2),
    { ts: D4, kind: "cost_unknown", model: "m2" },
    { ts: D4, kind: "validation", summary: "tipos=ok | testes=ok", passed: true },
    { ts: D4, kind: "review", approved: true, notes: "APPROVED" },
    { ts: D4, kind: "run_end", outcome: "completed" },
  ],
  // Primeiro veredito inconclusivo; termina parado (falha).
  C: [
    { ts: D4, kind: "run_start", task: "C" },
    { ts: D4, kind: "tool_call_blocked", agent: "main", tool: "write_file", reason: "BLOCKED: write_file on 'docs/adr/x.md': the path matches the protected pattern 'docs/adr/**'", target: "docs/adr/x.md" },
    tc(D4, "write_file", "BLOCKED: write_file on 'docs/adr/x.md': the path matches the protected pattern 'docs/adr/**'", '{"path": "docs/adr/x.md", "content": "…'),
    llm(D4, "m1", 40, 40, 4, 0.5),
    { ts: D4, kind: "validation", summary: "tipos=ok | lint=FALHOU | e2e=skip", passed: false },
    { ts: D4, kind: "review_inconclusive", reason: "interrupted" },
    { ts: D4, kind: "review", approved: true, notes: "APPROVED" },
    { ts: D4, kind: "run_end", outcome: "halted_no_progress" },
  ],
  // Parada do operador: encerrado, não falho; sem REVIEW.
  D: [
    { ts: D5, kind: "run_start", task: "D" },
    { ts: D5, kind: "run_end", outcome: "halted_user" },
  ],
  // Ainda rodando: entra no custo e nas chamadas, não nos encerrados.
  F: [
    { ts: D5, kind: "run_start", task: "F" },
    llm(D5, "m1", 10, 0, 1, 0.25),
  ],
  // Inteiro fora da janela: nada dele aparece.
  E: [
    { ts: FORA, kind: "run_start", task: "E" },
    { ts: FORA, kind: "agent_start", agent: "main", eagerSkills: ["velha"] },
    tc(FORA, "grep", "ERROR: x"),
    tc(FORA, "skill_open", "# SKILL: velha", '{"name": "velha"}'),
    llm(FORA, "m3", 999, 999, 9, 9),
    { ts: FORA, kind: "llm_error", message: "x" },
    tc(FORA, "run_command", "BLOCKED: potentially destructive (rm -rf)", '{"command": "rm -rf /"}'),
    { ts: FORA, kind: "validation", summary: "velho=FALHOU", passed: false },
    { ts: FORA, kind: "review", approved: true },
    { ts: FORA, kind: "run_end", outcome: "failed_x" },
  ],
};

let dir = "";
beforeAll(() => {
  dir = join(root, "p");
  for (const [id, evs] of Object.entries(RUNS)) {
    const run = join(dir, ".ai", "runs", id);
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, "events.jsonl"), evs.map((e) => JSON.stringify(e)).join("\n") + "\n");
  }
});

const agg = (opts: { reader?: FileReader; cache?: ReturnType<typeof createAggCache> } = {}): Aggregates =>
  computeAggregates([{ name: "p", root: dir }], { dias: 10, now: NOW, git: failGit, ...opts });

describe("métricas da janela de 10 dias", () => {
  test("janela: 10 dias terminando hoje", () => {
    const a = agg();
    expect(a.janelaDias).toBe(10);
    expect(a.porDia).toHaveLength(10);
    expect(a.porDia[0]?.dia).toBe("2026-09-26");
    expect(a.taxasErro.porDia.map((d) => d.dia)).toEqual(a.porDia.map((d) => d.dia));
  });

  test("ferramentas: chamadas, erros, bloqueados, taxa e parcela; top por chamadas; fora da janela some", () => {
    const f = agg().ferramentas;
    expect(f.map((t) => t.ferramenta)).toEqual(["read_file", "skill_open", "run_command", "write_file"]);
    expect(f[0]).toEqual({ ferramenta: "read_file", chamadas: 3, erros: 0, bloqueados: 0, taxaErro: 0, parcela: 3 / 9 });
    expect(f[1]).toMatchObject({ chamadas: 3, erros: 1, bloqueados: 0 });
    expect(f[1]?.taxaErro).toBeCloseTo(1 / 3, 9);
    expect(f[2]).toMatchObject({ ferramenta: "run_command", chamadas: 2, erros: 1, bloqueados: 1, taxaErro: 0.5 });
    expect(f[3]).toMatchObject({ ferramenta: "write_file", chamadas: 1, erros: 0, bloqueados: 1 });
    expect(f.reduce((s, t) => s + t.parcela, 0)).toBeCloseTo(1, 9);
  });

  test("skills: explícitas (skill_open ok, sem file) e eager (agent_start) separadas, com runs", () => {
    expect(agg().skills.map(({ skill, explicitas, eager, runs }) => ({ skill, explicitas, eager, runs }))).toEqual([
      { skill: "tdd", explicitas: 1, eager: 1, runs: 2 },
      { skill: "wiki", explicitas: 0, eager: 2, runs: 2 },
    ]);
  });

  test("taxas de erro por dia e na janela", () => {
    const t = agg().taxasErro;
    const d5 = t.porDia.find((d) => d.dia === "2026-10-05");
    expect(d5).toMatchObject({
      chamadasFerramenta: 8,
      errosFerramenta: 2,
      bloqueadosFerramenta: 1,
      taxaErroFerramenta: 2 / 8,
      taxaBloqueio: 1 / 8,
      chamadasLlm: 3,
      errosLlm: 1,
      runsEncerrados: 2,
      runsFalhos: 0,
      taxaFalhaRuns: 0,
    });
    expect(d5?.taxaErroLlm).toBeCloseTo(1 / 3, 9);
    const d4 = t.porDia.find((d) => d.dia === "2026-10-04");
    expect(d4).toMatchObject({ chamadasFerramenta: 1, bloqueadosFerramenta: 1, chamadasLlm: 2, errosLlm: 0, runsEncerrados: 2, runsFalhos: 1, taxaFalhaRuns: 0.5 });
    // dia sem nada: taxas nulas, não 0%
    expect(t.porDia[0]).toMatchObject({ chamadasFerramenta: 0, taxaErroFerramenta: null, taxaErroLlm: null, taxaFalhaRuns: null });
    expect(t.total).toMatchObject({ chamadasFerramenta: 9, errosFerramenta: 2, bloqueadosFerramenta: 2, chamadasLlm: 5, errosLlm: 1, runsEncerrados: 4, runsFalhos: 1 });
    expect(t.total.taxaErroLlm).toBeCloseTo(0.2, 9);
    expect(t.total.taxaFalhaRuns).toBeCloseTo(0.25, 9);
  });

  test("tokens por modelo: entrada, cache, saída e parcela de cache; campos antigos mantidos", () => {
    const pm = agg().porModelo;
    expect(pm.map((m) => m.modelo).sort()).toEqual(["m1", "m2"]);
    const m1 = pm.find((m) => m.modelo === "m1");
    expect(m1).toMatchObject({ chamadas: 3, inTokens: 150, cachedTokens: 100, outTokens: 15, tokens: 165 });
    expect(m1?.cacheHitRate).toBeCloseTo(100 / 150, 9);
    expect(m1?.usd).toBeCloseTo(1.75, 9);
    expect(pm.find((m) => m.modelo === "m2")).toMatchObject({ inTokens: 50, cachedTokens: 0, outTokens: 5, cacheHitRate: 0 });
  });

  test("aprovação de primeira: só a REVIEW aprovada antes de qualquer CORRECT; inconclusiva não conta", () => {
    const a = agg().aprovacaoPrimeira;
    expect(a.total).toEqual({ revisados: 3, dePrimeira: 1, taxa: 1 / 3 });
    expect(a.porDia.find((d) => d.dia === "2026-10-04")).toEqual({ dia: "2026-10-04", revisados: 2, dePrimeira: 1, taxa: 0.5 });
    expect(a.porDia.find((d) => d.dia === "2026-10-05")).toEqual({ dia: "2026-10-05", revisados: 1, dePrimeira: 0, taxa: 0 });
    expect(a.porDia[0]?.taxa).toBeNull();
  });

  test("custo por run concluído: US$ de todos os runs da janela / concluídos; preço desconhecido marca", () => {
    const c = agg().custoPorConcluido;
    expect(c.runs).toBe(5);
    expect(c.concluidos).toBe(2);
    expect(c.usdTotal).toBeCloseTo(3.75, 9);
    expect(c.usdPorConcluido).toBeCloseTo(1.875, 9);
    expect(c.custoConhecido).toBe(false);
  });

  test("bloqueios (tool_call BLOCKED, sem contar o tool_call_blocked de novo) por classe, com o alvo mais repetido", () => {
    expect(agg().bloqueiosPorMotivo).toEqual([
      { classe: "caminho_protegido", n: 1, exemplo: "docs/adr/x.md", exemploN: 1 },
      { classe: "nao_verificavel", n: 1, exemplo: "cat > x", exemploN: 1 },
    ]);
  });

  test("portões: execuções, falhas e runs; skip fica fora; ordem por falhas", () => {
    expect(agg().portoes).toEqual([
      { portao: "testes", execucoes: 3, falhas: 1, taxaFalha: 1 / 3, runs: 2, runsComFalha: 1 },
      { portao: "lint", execucoes: 1, falhas: 1, taxaFalha: 1, runs: 1, runsComFalha: 1 },
      { portao: "tipos", execucoes: 4, falhas: 0, taxaFalha: 0, runs: 3, runsComFalha: 0 },
    ]);
  });

  test("a 2ª agregação com o mesmo cache não relê nenhum events.jsonl", () => {
    const reads: string[] = [];
    const reader: FileReader = {
      stat: (p) => fsReader.stat(p),
      readFrom: (p, off) => {
        reads.push(p);
        return fsReader.readFrom(p, off);
      },
    };
    const cache = createAggCache();
    const a1 = agg({ reader, cache });
    const n = reads.filter((p) => p.endsWith("events.jsonl")).length;
    expect(n).toBe(Object.keys(RUNS).length);
    const a2 = agg({ reader, cache });
    expect(reads.filter((p) => p.endsWith("events.jsonl")).length).toBe(n);
    expect(a2).toEqual(a1);
  });
});

describe("classeDeBloqueio", () => {
  test("a causa mais específica vence", () => {
    expect(classeDeBloqueio("BLOCKED: hard floor of auto mode: '.env' is a secret path")).toBe("segredo");
    expect(classeDeBloqueio("BLOCKED: write_file on '/etc/x': the path is outside the project root")).toBe("fora_da_raiz");
    expect(classeDeBloqueio("BLOCKED: needs authorization from the manager: the command cannot be checked (redirection)")).toBe("nao_verificavel");
    expect(classeDeBloqueio("BLOCKED: needs authorization from the manager: potentially destructive: rm -rf")).toBe("destrutivo");
    expect(classeDeBloqueio("BLOCKED: hard floor of auto mode: sudo")).toBe("piso");
    expect(classeDeBloqueio("BLOCKED: in this phase run_command runs only bun test; 'ls' is outside that.")).toBe("fora_da_fase");
    expect(classeDeBloqueio("BLOCKED: needs authorization from the manager: git push")).toBe("precisa_autorizacao");
    expect(classeDeBloqueio("BLOCKED: hook: hook_failed_closed: boom")).toBe("hook_falhou");
    expect(classeDeBloqueio("BLOCKED: 'grep -rn secret src' is not in the allowlist (command: 'grep -rn secret src')")).toBe("fora_da_allowlist");
    expect(classeDeBloqueio("BLOCKED: hook: algo")).toBe("outro");
  });
});

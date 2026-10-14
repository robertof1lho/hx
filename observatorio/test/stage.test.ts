// Etapa atual de um run vivo (`▶ etapa (agente)`), igual à statusline do Claude Code do operador.
// Fixa as saídas da regra (src/sources/stage.ts) para sequências de eventos típicas, confere com o
// jq da statusline (copiado abaixo) e grava `tui/testdata/stage-cases.json`, que o teste Go
// (`tui/stage_test.go`) lê para provar que a TUI escreve o mesmo texto.
//   STAGE_UPDATE=1 bun test test/stage.test.ts   (regrava a testdata)
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRunCache } from "../src/sources/run-cache.ts";
import { readRun } from "../src/sources/runs.ts";
import { deriveStage, stageLine } from "../src/sources/stage.ts";

type Ev = Record<string, unknown>;

interface Caso {
  name: string;
  events: Ev[];
  state?: Record<string, unknown>;
  pause?: boolean;
  /** Texto esperado; null = run não está em andamento. */
  line: string | null;
}

const start: Ev = { kind: "run_start", task: "Goal: x" };
const llm = (agent: string): Ev => ({ kind: "llm_call", agent, model: "m", inTokens: 1, outTokens: 1, usd: 0 });

const CASOS: Caso[] = [
  {
    name: "fase nova: next do último phase_done e o agente da última chamada",
    events: [
      start,
      { kind: "agent_start", agent: "implementer" },
      llm("implementer"),
      { kind: "phase_done", workflow: "w", phase: "implement", next: "completion-judge", ok: true },
      { kind: "agent_start", agent: "completion-judge" },
      llm("completion-judge"),
    ],
    line: "▶ completion-judge (completion-judge)",
  },
  {
    name: "delegação: a etapa fica, o agente é o delegado",
    events: [
      start,
      { kind: "phase_done", workflow: "w", phase: "plan", next: "implement", ok: true },
      { kind: "agent_start", agent: "implementer" },
      llm("implementer"),
      { kind: "delegate", agent: "reader" },
      { kind: "agent_start", agent: "reader" },
      llm("reader"),
    ],
    line: "▶ implement (reader)",
  },
  {
    name: "fase já começou mas sem chamada ainda: agente do último agent_start",
    events: [
      start,
      llm("planner"),
      { kind: "phase_done", workflow: "w", phase: "plan", next: "implement", ok: true },
    ],
    line: "▶ implement (planner)",
  },
  {
    name: "sem phase_done: fase do state.json",
    events: [start, { kind: "agent_start", agent: "planner" }],
    state: { phase: "plan" },
    line: "▶ plan (planner)",
  },
  {
    name: "run agêntico (sem fases): o agente vira a etapa e main não aparece",
    events: [start, { kind: "agent_start", agent: "main" }, llm("main")],
    line: "▶ main",
  },
  {
    name: "último phase_done sem next: cai para o state.json (o jq não volta aos anteriores)",
    events: [
      start,
      { kind: "phase_done", phase: "plan", next: "implement" },
      { kind: "phase_done", phase: "implement" },
      { kind: "agent_start", agent: "reviewer" },
    ],
    state: { phase: "review" },
    line: "▶ review (reviewer)",
  },
  { name: "nada ainda", events: [start], state: { phase: "" }, line: "▶ …" },
  {
    name: "run terminado: sem etapa",
    events: [start, { kind: "agent_start", agent: "main" }, llm("main"), { kind: "run_end", outcome: "completed" }],
    line: null,
  },
  {
    name: "run congelado por hx pause: sem etapa",
    events: [start, { kind: "agent_start", agent: "main" }, llm("main")],
    pause: true,
    line: null,
  },
];

function montar(c: Caso): string {
  const root = mkdtempSync(join(tmpdir(), "obs-stage-"));
  const dir = join(root, ".ai", "runs", "20261014T000000-abc123");
  mkdirSync(dir, { recursive: true });
  const lines = c.events.map((e, i) => JSON.stringify({ ts: 1791800000 + i, seq: i + 1, ...e }));
  writeFileSync(join(dir, "events.jsonl"), `${lines.join("\n")}\n`);
  if (c.state !== undefined) writeFileSync(join(dir, "state.json"), JSON.stringify(c.state));
  if (c.pause === true) writeFileSync(join(dir, "pause.json"), JSON.stringify({ paused: true }));
  return dir;
}

// Colunas 1 e 2 do jq da linha 3 de `~/.claude/statusline.sh` (etapa, agente), copiadas sem mudança,
// com o mesmo filtro de tipos do `grep -E` que o antecede.
const JQ_STATUSLINE = `
  def k($t): map(select(.kind==$t));
  (k("llm_call")) as $l |
  [ ((k("phase_done")|last|.next) // (if $st=="" then null else $st end) // (k("agent_start")|last|.agent) // "…"),
    (($l|last|.agent) // (k("agent_start")|last|.agent) // "")
  ] | @tsv`;
const KINDS =
  /"kind":"(llm_call|phase_done|agent_start|workflow_start|correction_loop|validation|review|model_fallback|llm_error|subscription_quota_stop|tool_call_blocked|auto_blocked|agent_stalled|repetition_warning|budget_warning)"/;

/** O texto que a statusline monta (sem cores) para a pasta do run, rodando o jq dela. */
function statuslineDe(dir: string, c: Caso): string {
  const filtradas = readFileSync(join(dir, "events.jsonl"), "utf8")
    .split("\n")
    .filter((l) => KINDS.test(l))
    .join("\n");
  const st = typeof c.state?.phase === "string" ? c.state.phase : "";
  const r = Bun.spawnSync(["jq", "-rs", "--arg", "st", st, JQ_STATUSLINE], { stdin: new TextEncoder().encode(filtradas) });
  const [phase = "", agent = ""] = r.stdout.toString().replace(/\n$/, "").split("\t");
  // `L3=… ▶ ${HX_PHASE}` e `[[ -n "$HX_AGENT" && "$HX_AGENT" != "main" ]] && L3+=" (${HX_AGENT})"`.
  return agent !== "" && agent !== "main" ? `▶ ${phase} (${agent})` : `▶ ${phase}`;
}

const STAGE_TESTDATA = join(import.meta.dir, "..", "tui", "testdata", "stage-cases.json");

describe("etapa atual do run (statusline)", () => {
  for (const c of CASOS) {
    test(c.name, () => {
      const dir = montar(c);
      const s = readRun(dir);
      expect(s.stage === null ? null : stageLine(s.stage)).toBe(c.line);
      // O cache do servidor dá o mesmo resumo.
      expect(createRunCache().summary(dir)).toEqual(s);
    });
  }

  test("o jq da statusline dá o mesmo texto nos runs em andamento", () => {
    expect(Bun.which("jq")).not.toBeNull();
    for (const c of CASOS.filter((x) => x.line !== null)) {
      expect(statuslineDe(montar(c), c)).toBe(c.line as string);
    }
  });

  test("regra pura: agente vazio ou main some; state.json vazio não conta", () => {
    expect(deriveStage({ phaseNext: null, statePhase: "", agentStart: null, llmAgent: "" })).toEqual({ stage: "…", agent: null });
    expect(stageLine({ stage: "plan", agent: "planner" })).toBe("▶ plan (planner)");
  });

  test("run em andamento que termina: a etapa some no cache", () => {
    const c = CASOS[0] as Caso;
    const dir = montar(c);
    const cache = createRunCache();
    expect(cache.summary(dir).stage).toEqual({ stage: "completion-judge", agent: "completion-judge" });
    writeFileSync(join(dir, "events.jsonl"), `${readFileSync(join(dir, "events.jsonl"), "utf8")}${JSON.stringify({ ts: 1791900000, seq: 99, kind: "run_end", outcome: "completed" })}\n`);
    expect(cache.summary(dir).stage).toBeNull();
  });

  test("tui/testdata/stage-cases.json bate com o código real", () => {
    const gerado = `${JSON.stringify(
      CASOS.map((c) => ({ name: c.name, summary: readRun(montar(c)), line: c.line })),
      (k, v) => (k === "worktree" ? "test" : v),
      2,
    )}\n`;
    if (process.env.STAGE_UPDATE === "1") writeFileSync(STAGE_TESTDATA, gerado);
    expect(readFileSync(STAGE_TESTDATA, "utf8")).toBe(gerado);
  });
});

// SPEC-0013 Q11: `hx eval` — suíte de regressão com oráculo, baseline e A×B.
//
//   hx eval <suite> [--repeat k] [--only id,id] [--repos-root dir] [--budget-usd x] [--baseline out.json]
//   hx eval <suite> --check-oracles [--repos-root dir]
//   hx eval --compare <A.jsonl|baseline.json> <B.jsonl|baseline.json>
//   hx eval skills [skill…] [--models a,b] [--arms with,without] [--repeat k] [--only id,id] [--budget-usd x]
//   hx eval skills [skill…] --check-oracles
//
// A suíte smoke tem 8 casos: 01–05 (salas de UI) e 06–08 (código com teste: função pura,
// bug plantado, rota da API). Cada caso é um oráculo `check.sh` com portões, estrutura e,
// nos casos de código, testes ocultos (evals/smoke/lib.sh). No proxy por assinatura o USD
// equivalente é 0: o resumo e o comparador usam tokens como métrica de custo.
//
// O dispatch em src/cli.ts é da W2-T3; até lá: `bun src/cli-commands/eval.ts …`.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { hxAgent } from "../eval/agent.ts";
import { compareRuns, formatComparison } from "../eval/compare.ts";
import { oracleFailures } from "../eval/oracle.ts";
import { checkOracles, runSuite } from "../eval/runner.ts";
import {
  DEFAULT_SKILL_MODELS,
  SKILL_ARMS,
  type SkillArm,
  checkSkillOracles,
  formatSkillSummary,
  listSkillSuites,
  loadSkillSuite,
  runSkillEval,
  summarizeSkillEval,
} from "../eval/skill.ts";
import { findReposRoot, loadSuite } from "../eval/suite.ts";
import { formatSummary, summarize } from "../eval/summary.ts";
import type { AgentRunner, Attempt, Workspaces } from "../eval/types.ts";
import { gitWorkspaces } from "../eval/workspace.ts";

const HX_ROOT = resolve(import.meta.dir, "..", "..");

export interface EvalDeps {
  evalsDir: string;
  resultsDir: string;
  runAgent: AgentRunner;
  workspaces: Workspaces;
  now: () => Date;
  log: (line: string) => void;
}

const VALUE_FLAGS = new Set([
  "--repeat",
  "--repos-root",
  "--budget-usd",
  "--baseline",
  "--only",
  "--models",
  "--arms",
]);

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function positionals(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === undefined) continue;
    if (a.startsWith("--")) {
      if (VALUE_FLAGS.has(a)) i += 1;
      continue;
    }
    out.push(a);
  }
  return out;
}

/** `20261003T120000Z` — nome do arquivo de resultados. */
export function stamp(d: Date): string {
  return d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
}

/** Lê tentativas de um JSONL de resultados ou de um baseline JSON (`attempts`). */
export function readAttempts(path: string): Attempt[] {
  const text = readFileSync(path, "utf8");
  if (path.endsWith(".json")) {
    const v = JSON.parse(text) as { attempts?: Attempt[] };
    return v.attempts ?? [];
  }
  return text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Attempt);
}

async function hxSha(): Promise<string> {
  const proc = Bun.spawn(["git", "rev-parse", "--short", "HEAD"], {
    cwd: HX_ROOT,
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const out = await new Response(proc.stdout).text();
  return (await proc.exited) === 0 ? out.trim() : "desconhecido";
}

export async function evalCommand(argv: string[], deps: Partial<EvalDeps> = {}): Promise<number> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const now = deps.now ?? (() => new Date());

  if (argv.includes("--compare")) {
    const [a, b] = positionals(argv);
    if (!a || !b) {
      log("uso: hx eval --compare <A.jsonl|baseline.json> <B.jsonl|baseline.json>");
      return 2;
    }
    const ra = readAttempts(a);
    const rb = readAttempts(b);
    const sa = summarize(ra);
    const sb = summarize(rb);
    const cmp = compareRuns(ra, rb);
    log(formatComparison(cmp));
    if (sa.invalid || sb.invalid) {
      log("comparação inválida: > 1/3 das tentativas excluídas (provider/config)");
      return 2;
    }
    return cmp.regression ? 1 : 0;
  }

  const [name] = positionals(argv);
  if (!name) {
    log("uso: hx eval <suite> [--repeat k] [--agentic] [--check-oracles] | hx eval --compare A B");
    return 2;
  }
  const evalsDir = deps.evalsDir ?? join(HX_ROOT, "evals");
  if (name === "skills") return skillsCommand(argv, evalsDir, deps, log, now);
  const suite = loadSuite(evalsDir, name);
  const only = flag(argv, "--only");
  if (only) {
    const ids = new Set(only.split(","));
    suite.cases = suite.cases.filter((c) => ids.has(c.id));
  }
  const firstRepo = suite.cases[0]?.repo ?? "";
  const reposRoot =
    flag(argv, "--repos-root") ??
    process.env.HX_EVAL_REPOS ??
    findReposRoot(HX_ROOT, firstRepo) ??
    dirname(HX_ROOT);
  const workspaces = deps.workspaces ?? gitWorkspaces(reposRoot, suite.overlayDir);

  if (argv.includes("--check-oracles")) {
    // Q11.2: todos os oráculos devem falhar no repo inicial; Q59: e passar com reference/.
    const res = await checkOracles(suite, workspaces);
    for (const r of res) {
      log(
        `${r.id}  inicial exit=${r.exit}${r.reference ? `  referência exit=${r.reference.exit}` : ""}`,
      );
      // a prova de que o oráculo falha pelo motivo certo: as linhas FALHA do repo inicial
      for (const f of oracleFailures(r.output)
        .filter((l) => l.startsWith("FALHA"))
        .slice(0, 8))
        log(`    inicial: ${f}`);
      if (r.reference && r.reference.exit !== 0) {
        for (const f of oracleFailures(r.reference.output).slice(0, 10)) log(`    ${f}`);
      }
    }
    const failsAtStart = res.every((r) => r.exit !== 0);
    const passesAtRef = res.every((r) => !r.reference || r.reference.exit === 0);
    log(
      failsAtStart
        ? "ok: todos os oráculos falham no repo inicial"
        : "ERRO: oráculo passa no repo inicial",
    );
    if (res.some((r) => r.reference)) {
      log(
        passesAtRef
          ? "ok: todos os oráculos passam com a solução de referência"
          : "ERRO: oráculo reprova a solução de referência",
      );
    }
    return failsAtStart && passesAtRef ? 0 : 1;
  }

  const repeat = Math.max(1, Number(flag(argv, "--repeat") ?? "1") || 1);
  const resultsDir = deps.resultsDir ?? join(evalsDir, "results");
  mkdirSync(resultsDir, { recursive: true });
  const outPath = join(resultsDir, `${stamp(now())}.jsonl`);
  const runAgent =
    deps.runAgent ??
    hxAgent(join(HX_ROOT, "src", "cli.ts"), {
      budgetUsd: flag(argv, "--budget-usd"),
      agentic: argv.includes("--agentic"),
    });

  const attempts = await runSuite({
    suite,
    repeat,
    runAgent,
    workspaces,
    now,
    archiveDir: outPath.replace(/\.jsonl$/, ""),
    onAttempt: (a) => {
      appendFileSync(outPath, `${JSON.stringify(a)}\n`, "utf8");
      log(
        `${a.case} #${a.attempt}: ${a.pass ? "PASS" : "FAIL"} (${a.outcome}${a.failureClass ? `/${a.failureClass}` : ""}) USD ${a.usdEquivalent.toFixed(4)} tokens ${a.tokens} ${a.wall_s}s`,
      );
      if (a.stderrTail)
        log(`    hx run sem resumo; stderr: ${a.stderrTail.split("\n").slice(-3).join(" | ")}`);
      if (a.falseApproval) log("    ⚠ M2: o revisor aprovou e o oráculo reprovou");
      for (const f of (a.oracleFailures ?? []).slice(0, 6)) log(`    ${f}`);
    },
  });
  const summary = summarize(attempts);
  log(`\nresultados: ${outPath}`);
  log(formatSummary(summary));

  const baseline = flag(argv, "--baseline");
  if (baseline) {
    const sha = await hxSha();
    const path = baseline.replace("<sha>", sha);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      `${JSON.stringify({ hx: sha, suite: suite.name, repeat, ts: now().toISOString(), summary, attempts }, null, 2)}\n`,
      "utf8",
    );
    log(`baseline: ${path}`);
  }
  return existsSync(outPath) ? 0 : 1;
}

const list = (v: string | undefined): string[] =>
  (v ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

/**
 * RESEARCH-0004: `hx eval skills` — cada cenário de `evals/skills/<skill>/` com e sem a skill no
 * catálogo, em cada modelo de `--models` (padrão: um barato e um forte). Sem skill nomeada, roda
 * todas as que têm suíte.
 */
async function skillsCommand(
  argv: string[],
  evalsDir: string,
  deps: Partial<EvalDeps>,
  log: (line: string) => void,
  now: () => Date,
): Promise<number> {
  const named = positionals(argv).slice(1);
  const skills = named.length ? named : listSkillSuites(evalsDir);
  if (!skills.length) {
    log(`nenhuma suíte de skill em ${join(evalsDir, "skills")}`);
    return 2;
  }
  const only = flag(argv, "--only");
  const suites = skills.map((skill) => {
    const suite = loadSkillSuite(evalsDir, skill);
    if (only) {
      const ids = new Set(list(only));
      suite.cases = suite.cases.filter((c) => ids.has(c.id));
    }
    return { skill, suite };
  });
  const wsFor = (overlay: string | null) => deps.workspaces ?? gitWorkspaces("", overlay);

  if (argv.includes("--check-oracles")) {
    let failsAtStart = true;
    let passesAtRef = true;
    for (const { skill, suite } of suites) {
      for (const r of await checkSkillOracles(suite, skill, wsFor(suite.overlayDir))) {
        log(
          `${skill}/${r.id}  inicial exit=${r.exit}  referência exit=${r.reference?.exit ?? "—"}`,
        );
        for (const f of oracleFailures(r.output)
          .filter((l) => l.startsWith("FALHA"))
          .slice(0, 8))
          log(`    inicial: ${f}`);
        if (r.reference && r.reference.exit !== 0)
          for (const f of oracleFailures(r.reference.output).slice(0, 10)) log(`    ${f}`);
        failsAtStart &&= r.exit !== 0;
        passesAtRef &&= r.reference?.exit === 0;
      }
    }
    log(
      failsAtStart
        ? "ok: todos os oráculos falham na sala inicial"
        : "ERRO: oráculo passa na sala inicial",
    );
    log(
      passesAtRef
        ? "ok: todos os oráculos passam com a solução de referência"
        : "ERRO: oráculo reprova a solução de referência (ou caso sem reference/)",
    );
    return failsAtStart && passesAtRef ? 0 : 1;
  }

  const models = list(flag(argv, "--models"));
  const arms = list(flag(argv, "--arms"));
  const badArm = arms.find((a) => !SKILL_ARMS.includes(a as SkillArm));
  if (badArm) {
    log(`--arms aceita with e without, veio '${badArm}'`);
    return 2;
  }
  const repeat = Math.max(1, Number(flag(argv, "--repeat") ?? "1") || 1);
  const resultsDir = deps.resultsDir ?? join(evalsDir, "results");
  mkdirSync(resultsDir, { recursive: true });
  const outPath = join(resultsDir, `${stamp(now())}.jsonl`);
  const runAgent =
    deps.runAgent ??
    hxAgent(join(HX_ROOT, "src", "cli.ts"), { budgetUsd: flag(argv, "--budget-usd") });
  const attempts: Attempt[] = [];
  for (const { skill, suite } of suites) {
    attempts.push(
      ...(await runSkillEval({
        suite,
        skill,
        models: models.length ? models : DEFAULT_SKILL_MODELS,
        arms: arms.length ? (arms as SkillArm[]) : SKILL_ARMS,
        repeat,
        runAgent,
        workspaces: wsFor(suite.overlayDir),
        now,
        archiveDir: join(outPath.replace(/\.jsonl$/, ""), skill),
        onAttempt: (a) => {
          appendFileSync(outPath, `${JSON.stringify(a)}\n`, "utf8");
          log(
            `${a.skill}/${a.case} ${a.model} ${a.arm} #${a.attempt}: ${a.pass ? "PASS" : "FAIL"} (${a.outcome}${a.failureClass ? `/${a.failureClass}` : ""}) tokens ${a.tokens} ${a.wall_s}s`,
          );
          if (a.stderrTail)
            log(`    hx run sem resumo; stderr: ${a.stderrTail.split("\n").slice(-3).join(" | ")}`);
          for (const f of (a.oracleFailures ?? []).slice(0, 6)) log(`    ${f}`);
        },
      })),
    );
  }
  log(`\nresultados: ${outPath}`);
  log(formatSkillSummary(summarizeSkillEval(attempts)));
  return existsSync(outPath) ? 0 : 1;
}

if (import.meta.main) {
  process.exit(await evalCommand(process.argv.slice(2)));
}

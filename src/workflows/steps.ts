// ADR-0032: passos opcionais do workflow `implement`, todos desligados por padrão (`[workflow]`):
// `oracle` depois de N correções, REPRODUCE (`test-engineer`) antes do IMPLEMENT, SIMPLIFY
// (`simplifier`) entre o VALIDATE verde e o REVIEW, e os passes de revisão `security-reviewer` e
// `silent-failure-hunter` ao lado do `reviewer`. O código decide quando cada um roda e o que o
// resultado significa; o modelo só entrega o JSON do `output_schema`. Um passo que falha (erro
// de LLM, schema) vira evento e o run segue como se ele não existisse.
// decisão: ADR-0032
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "../config/index.ts";
import { REVIEW_PASS_PROFILE, type ReviewPass } from "../config/sections.ts";
import { BudgetExceeded } from "../kernel/budget.ts";
import { capText, formatDiff, repoDiff } from "../orchestrator/handoff.ts";
import { taskBlock } from "../prompts/run-context.ts";
import { commandAllowed } from "../tools/confine.ts";
import { type GateResult, ValidationReport } from "../validation/gates.ts";
import type { Ctx, PhaseResult } from "./types.ts";
import { changedFiles } from "./wiki.ts";

/** Desfecho do run quando o `oracle` diz `blocker` com confiança alta. */
export const HALTED_ADVISOR_BLOCKER = "halted_advisor_blocker";

const OUTPUT_MAX_CHARS = 4_000;

function task(ctx: Ctx): string {
  const value = ctx.input.task;
  return typeof value === "string" ? value : "";
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

type StepCall = { ok: true; value: Record<string, unknown> } | { ok: false; reason: string };

/**
 * Passos que recebem o catálogo `<wiki>`: o `oracle` pode citar um ADR no diagnóstico. Os demais
 * (`test-engineer`, `simplifier`, passes de revisão) leem código e devolvem JSON; nunca escrevem
 * página, e o catálogo era ~2,4k tokens por chamada.
 */
const WIKI_STEPS = new Set(["oracle"]);

/**
 * Agente de um passo opcional: devolve o objeto JSON da resposta ou o motivo da falha. Orçamento
 * estourado continua parando o run; qualquer outra exceção (perfil ausente, LLM `BLOCKED:` por
 * família, ADR-0030) é falha do passo, não do run.
 */
async function stepAgent(
  ctx: Ctx,
  profile: string,
  instruction: string,
  opts: Parameters<Ctx["agent"]>[2] = {},
): Promise<StepCall> {
  let result: Awaited<ReturnType<Ctx["agent"]>>;
  try {
    result = await ctx.agent(profile, instruction, {
      extraContext: ctx.state.data.context as string,
      wiki: WIKI_STEPS.has(profile),
      ...opts,
    });
  } catch (e) {
    if (e instanceof BudgetExceeded) throw e;
    return {
      ok: false,
      reason: `exception: ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}`,
    };
  }
  if (!result.ok) return { ok: false, reason: result.reason || "not_ok" };
  try {
    const value: unknown = JSON.parse(result.output);
    return isObject(value) ? { ok: true, value } : { ok: false, reason: "output_not_object" };
  } catch {
    return { ok: false, reason: "output_not_json" };
  }
}

/** Arquivos do projeto lidos e escritos pelo orquestrador: só com operações locais (jail/local). */
function localFiles(ctx: Ctx, step: string): boolean {
  const backend = ctx.cfg.operations.backend;
  if (backend === "local" || backend === "jail") return true;
  ctx.log.emit("workflow_step_unsupported", { step, backend });
  return false;
}

const READ_GIT = /^git (status|diff|log|show)\b/;

/**
 * Comandos do REPRODUCE/SIMPLIFY: os do agente principal e os dos portões, menos o git que
 * escreve (`git add`/`git commit` numa fase confinada sairiam do escopo).
 */
export function phaseCommands(cfg: Pick<Config, "allowCommands" | "gates">): string[] {
  const gates = cfg.gates.filter((g) => g.enabled !== false).map((g) => g.cmd.trim());
  return [
    ...new Set(
      [...cfg.allowCommands, ...gates]
        .map((c) => c.trim())
        .filter((c) => c !== "" && (!c.startsWith("git ") || READ_GIT.test(c))),
    ),
  ];
}

const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

function readOrNull(path: string): Buffer | null {
  try {
    return existsSync(path) ? readFileSync(path) : null;
  } catch {
    return null;
  }
}

// ---------- oracle ----------

export interface OracleAdvice {
  assessment: "on_track" | "change_course" | "blocker";
  diagnosis: string;
  next_steps: string[];
  verify_with: string;
  confidence: string;
}

const ASSESSMENTS = new Set(["on_track", "change_course", "blocker"]);

/** Instrução do `oracle` (texto para o modelo, PROMPTING.md). */
export function oracleInstruction(original: string, failed: number): string {
  return [
    taskBlock(original),
    "",
    `The implementing agent has now failed ${failed} correction round(s) on the task above: the gates or the reviewer keep rejecting its change. <handoff> in <run_context> holds why it is correcting now, the current diff and its run notes.`,
    "",
    "Steps:",
    "1. Read <handoff>, then the run notes (note_read) and the trace (run_inspect). Done when you can name the failing check and the agent's current hypothesis.",
    "2. Check the code for the angle the agent skipped. Done when each claim you will make cites a file:line or a trace event.",
    "3. Finish with complete_task: summary = only the JSON object your output_schema asks for. Your next_steps and verify_with go verbatim into the next correction's handoff; `blocker` with confidence high ends the run.",
  ].join("\n");
}

/**
 * CORRECT_CHECK: no laço de número `oracle_after_corrections`, consulta o `oracle`. Devolve o
 * resultado que encerra o run (`blocker` com confiança alta) ou `null` para seguir; o conselho
 * fica em `state.data.oracleAdvice` para o handoff do próximo CORRECT.
 */
export async function consultOracle(
  ctx: Ctx,
  handoff: () => Promise<string>,
): Promise<PhaseResult | null> {
  const after = ctx.cfg.workflow.oracleAfterCorrections;
  if (!after || ctx.state.correctionLoops !== after) return null;
  ctx.log.emit("oracle_call", { after, escalations: ctx.state.escalations });
  const call = await stepAgent(ctx, "oracle", oracleInstruction(task(ctx), after), {
    handoff: await handoff(),
  });
  if (!call.ok) {
    ctx.log.emit("oracle_failed", { reason: call.reason });
    return null;
  }
  const v = call.value;
  const assessment = str(v.assessment);
  if (!ASSESSMENTS.has(assessment)) {
    ctx.log.emit("oracle_failed", { reason: "invalid_assessment" });
    return null;
  }
  const advice: OracleAdvice = {
    assessment: assessment as OracleAdvice["assessment"],
    diagnosis: str(v.diagnosis),
    next_steps: strings(v.next_steps).slice(0, 5),
    verify_with: str(v.verify_with),
    confidence: str(v.confidence),
  };
  ctx.log.emit("oracle_advice", {
    assessment: advice.assessment,
    confidence: advice.confidence,
    steps: advice.next_steps.length,
  });
  if (advice.assessment === "blocker" && advice.confidence === "high") {
    ctx.state.data.oracleBlocker = advice;
    ctx.log.emit("oracle_blocker", { diagnosis: advice.diagnosis.slice(0, 1_000) });
    return { ok: false, reason: HALTED_ADVISOR_BLOCKER, output: advice.diagnosis };
  }
  ctx.state.data.oracleAdvice = advice;
  return null;
}

/** Bloco `## Advisor` do handoff do CORRECT (uma vez: some depois de usado). */
export function takeAdvisorBlock(ctx: Ctx): string | undefined {
  const advice = ctx.state.data.oracleAdvice as OracleAdvice | undefined;
  if (!advice) return undefined;
  ctx.state.data.oracleAdvice = undefined;
  const { assessment, diagnosis, next_steps, verify_with, confidence } = advice;
  return [
    "## Advisor",
    "An independent advisor (the oracle profile, a strong model of another family) read this run after the repeated failed corrections. Weigh its advice against the code you read; where the code contradicts it, the code wins.",
    "```json",
    JSON.stringify({ assessment, confidence, diagnosis, next_steps, verify_with }, null, 2),
    "```",
  ].join("\n");
}

// ---------- REPRODUCE ----------

export interface ReproTest {
  name: string;
  file: string;
  command: string;
}

export interface ReproState {
  tests: ReproTest[];
  /** Arquivo de teste → sha256 do conteúdo que o REPRODUCE deixou. */
  files: Record<string, string>;
  dropped: Array<{ name: string; file: string; reason: string }>;
}

const REPRO_DIR = "reproduce";

/** Instrução do `test-engineer` no REPRODUCE (texto para o modelo, PROMPTING.md). */
export function reproduceInstruction(original: string, testPaths: string[]): string {
  return [
    taskBlock(original),
    "",
    "You are in the REPRODUCE phase (mode `reproduce`): before anyone changes code, write tests that show the task above is not done yet. Each test must fail now on an assertion and pass once the task is implemented.",
    "",
    "Steps:",
    "1. Read the files the task names and the existing tests around them. Done when you know each criterion's expected behaviour and the test command that runs it.",
    `2. Write the tests. You may write only under ${testPaths.join(", ")}; the code under test stays untouched. Done when each testable criterion has a test.`,
    "3. Run each test's command and confirm it fails on the assertion, not on an import or syntax error. Done when every test in your report has its observed result.",
    "4. Finish with complete_task: summary = only the JSON object your output_schema asks for, with mode `reproduce`.",
    "",
    "Each `command` is re-run after you finish: a test whose command does not exit non-zero now is dropped. Later, those commands become extra gates and your test files must stay byte-identical, so the implementing agent cannot pass by editing them.",
  ].join("\n");
}

function inPaths(path: string, globs: string[]): boolean {
  const p = path.replace(/\\/g, "/").replace(/^\.\//, "");
  if (p.startsWith("/") || p.split("/").includes("..")) return false;
  return globs.some((g) => (/[*?[{]/.test(g) ? new Bun.Glob(g).match(p) : g === p));
}

/**
 * Fase REPRODUCE: o `test-engineer` escreve testes só nos `test_paths`; o orquestrador reexecuta
 * cada comando e mantém só os que falham agora (saída ≠ 0, relatados como falha de asserção).
 * Os mantidos viram portões extras do VALIDATE, e seus arquivos ficam fixados (sha256 e cópia).
 * Falha do agente não para o run: o IMPLEMENT segue sem testes de reprodução.
 */
export async function reproduce(ctx: Ctx): Promise<PhaseResult> {
  if (!localFiles(ctx, "REPRODUCE")) return { ok: true, reason: "skipped" };
  const testPaths = ctx.cfg.workflow.testPaths;
  const commands = phaseCommands(ctx.cfg);
  ctx.log.emit("reproduce_start", { testPaths });
  const call = await stepAgent(ctx, "test-engineer", reproduceInstruction(task(ctx), testPaths), {
    writePaths: testPaths,
    commands,
  });
  if (!call.ok) {
    ctx.log.emit("reproduce_failed", { reason: call.reason });
    return { ok: true, reason: "reproduce_failed" };
  }
  const root = ctx.cfg.projectRoot;
  const state: ReproState = { tests: [], files: {}, dropped: [] };
  const drop = (name: string, file: string, reason: string) => {
    state.dropped.push({ name, file, reason });
    ctx.log.emit("reproduce_test_dropped", { name, file, reason });
  };
  const tests = Array.isArray(call.value.tests) ? call.value.tests.filter(isObject) : [];
  for (const t of tests) {
    const name = str(t.name);
    const file = str(t.file).replace(/^\.\//, "");
    const command = str(t.command).trim();
    if (!inPaths(file, testPaths)) {
      drop(name, file, "file outside test_paths");
      continue;
    }
    if (!commandAllowed(command, commands)) {
      drop(name, file, "command not allowed");
      continue;
    }
    if (str(t.observed) !== "fails_on_assertion") {
      drop(name, file, `reported observed=${str(t.observed) || "?"}`);
      continue;
    }
    const content = readOrNull(join(root, file));
    if (content === null) {
      drop(name, file, "file not found");
      continue;
    }
    const run = await ctx.gates([{ name: `reproduce: ${name}`, cmd: command }]);
    if (run.passed) {
      drop(name, file, "command exited 0 before the change");
      continue;
    }
    state.tests.push({ name, file, command });
    if (!(file in state.files)) {
      state.files[file] = sha256(content);
      const copy = join(ctx.runDir, REPRO_DIR, file);
      mkdirSync(dirname(copy), { recursive: true });
      writeFileSync(copy, content);
    }
  }
  ctx.state.data.repro = state;
  ctx.log.emit("reproduce_done", {
    kept: state.tests.length,
    dropped: state.dropped.length,
    files: Object.keys(state.files),
  });
  return { ok: true, reason: state.tests.length ? "reproduced" : "no_reproduction" };
}

/** Testes do REPRODUCE para o contexto do implementador; `undefined` sem nenhum. */
export function reproBlock(ctx: Pick<Ctx, "state">): string | undefined {
  const repro = ctx.state.data.repro as ReproState | undefined;
  if (!repro?.tests.length) return undefined;
  const lines = repro.tests.map((t) => `- ${t.name} (${t.file}): \`${t.command}\``);
  return [
    "The REPRODUCE phase of this task wrote tests that fail now and must pass when <task> is done. Make them pass by changing the code under test. These files are frozen: the validation fails (and they are restored) if any byte of them changes.",
    `Frozen files: ${Object.keys(repro.files).join(", ")}`,
    "Extra gates (run after the project gates):",
    ...lines,
  ].join("\n");
}

/**
 * Portões do REPRODUCE no VALIDATE: integridade dos arquivos de teste (editados → falha, e o
 * orquestrador os restaura da cópia) e cada comando, que agora tem de passar.
 */
async function reproGates(
  ctx: Ctx,
  projectPassed: boolean,
): Promise<{
  before: GateResult[];
  after: GateResult[];
}> {
  const repro = ctx.state.data.repro as ReproState | undefined;
  if (!repro?.tests.length) return { before: [], after: [] };
  const root = ctx.cfg.projectRoot;
  const edited: string[] = [];
  for (const [file, hash] of Object.entries(repro.files)) {
    const now = readOrNull(join(root, file));
    if (now !== null && sha256(now) === hash) continue;
    edited.push(file);
    const copy = readOrNull(join(ctx.runDir, REPRO_DIR, file));
    if (copy !== null) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), copy);
    }
  }
  const before: GateResult[] = [];
  if (edited.length) {
    ctx.log.emit("reproduce_tests_edited", { files: edited });
    before.push({
      name: "reproduce-integrity",
      passed: false,
      exitCode: 1,
      skipped: false,
      output: `The tests written in the REPRODUCE phase were edited: ${edited.join(", ")}. They are frozen and were restored byte for byte. Make them pass by changing the code under test, never the tests.`,
    });
  }
  // Como nos portões do projeto, para no primeiro vermelho: com um portão já falho, não roda.
  if (!projectPassed || edited.length) return { before, after: [] };
  const after: GateResult[] = [];
  for (const command of [...new Set(repro.tests.map((t) => t.command))]) {
    const r = await ctx.gates([{ name: `reproduce: ${command}`, cmd: command }]);
    after.push(...r.results.map((g) => ({ ...g, output: capText(g.output, OUTPUT_MAX_CHARS) })));
    if (!r.passed) break;
  }
  return { before, after };
}

/** Portões do projeto + os do REPRODUCE (integridade antes, comandos depois). */
export async function gatesWithRepro(ctx: Ctx): Promise<ValidationReport> {
  const report = await ctx.gates();
  const extra = await reproGates(ctx, report.passed);
  if (!extra.before.length && !extra.after.length) return report;
  return new ValidationReport([...extra.before, ...report.results, ...extra.after]);
}

// ---------- SIMPLIFY ----------

/** Instrução do `simplifier` (texto para o modelo, PROMPTING.md). */
export function simplifyInstruction(original: string, files: string[]): string {
  return [
    taskBlock(original),
    "",
    "You are in the SIMPLIFY phase: the change for the task above passed every validation gate. Make the changed code easier to read without changing what it does.",
    "",
    `Files you may edit (the files of the current diff): ${files.join(", ")}.`,
    "",
    "Steps:",
    "1. Read the diff of each file (git diff) and the code around it. Done when you have a list of candidate simplifications inside the changed hunks.",
    "2. Apply them one at a time, skipping anything visible outside its file or any error handling. Done when each candidate is applied or listed in `skipped` with the reason.",
    "3. Run the checks you can. Done when each command you ran is in `checks`.",
    "4. Finish with complete_task: summary = only the JSON object your output_schema asks for. An empty `changes` is a valid result.",
    "",
    "After you finish, every gate runs again; if any fails, all these files are restored to their state before this phase and the review sees the unsimplified change.",
  ].join("\n");
}

/** VALIDATE verde: o SIMPLIFY roda (uma vez por run) antes da primeira revisão. */
export function wantsSimplify(ctx: Ctx, passed: boolean): boolean {
  return (
    passed &&
    ctx.cfg.workflow.simplify &&
    ctx.state.data.reviewEnabled !== false &&
    ctx.state.data.simplified !== true
  );
}

/**
 * Fase SIMPLIFY: snapshot dos arquivos do diff, `simplifier` confinado a eles, portões de novo.
 * Qualquer vermelho (ou falha do agente) restaura o snapshot inteiro: a fase nunca leva ao
 * CORRECT, e o REVIEW vê o estado verde de antes dela.
 */
export async function simplify(ctx: Ctx): Promise<PhaseResult> {
  ctx.state.data.simplified = true;
  if (!localFiles(ctx, "SIMPLIFY")) return { ok: true, reason: "skipped" };
  const repro = ctx.state.data.repro as ReproState | undefined;
  const frozen = new Set(Object.keys(repro?.files ?? {}));
  const root = ctx.cfg.projectRoot;
  const changed = (await changedFiles(ctx)) ?? [];
  const snapshot = new Map<string, Buffer>();
  for (const file of changed) {
    if (frozen.has(file)) continue;
    const content = readOrNull(join(root, file));
    if (content !== null) snapshot.set(file, content);
  }
  const files = [...snapshot.keys()];
  if (!files.length) {
    ctx.log.emit("simplify_skipped", { reason: "no_files" });
    return { ok: true, reason: "skipped" };
  }
  ctx.log.emit("simplify_start", { files });
  const call = await stepAgent(ctx, "simplifier", simplifyInstruction(task(ctx), files), {
    writePaths: files,
    commands: phaseCommands(ctx.cfg),
  });
  const touched = files.filter((f) => {
    const now = readOrNull(join(root, f));
    return now === null || !now.equals(snapshot.get(f) as Buffer);
  });
  const restore = () => {
    for (const f of touched) writeFileSync(join(root, f), snapshot.get(f) as Buffer);
  };
  if (!call.ok) {
    restore();
    ctx.log.emit("simplify_failed", { reason: call.reason, restored: touched });
    return { ok: true, reason: "simplify_failed" };
  }
  if (!touched.length) {
    ctx.log.emit("simplify_done", { changed: [] });
    return { ok: true, reason: "unchanged" };
  }
  const report = await gatesWithRepro(ctx);
  if (!report.passed) {
    restore();
    ctx.log.emit("simplify_reverted", {
      gate: report.firstFailure?.name ?? "",
      restored: touched,
    });
    return { ok: true, reason: "reverted" };
  }
  ctx.state.data.validation = report;
  ctx.log.emit("simplify_done", { changed: touched });
  return { ok: true, reason: "simplified" };
}

// ---------- passes de revisão ----------

export interface PassSelection {
  pass: ReviewPass;
  run: boolean;
  why: string;
}

const SECURITY_PATH =
  /(^|\/)(operations|permissions|auth[^/]*|secrets?|credentials?)(\/|\.|$)|(^|\/)\.env|(^|\/)src\/tools\/(shell|web|fs)\.ts$/i;
const SECURITY_LINE =
  /\bBun\.spawn(Sync)?\b|\bchild_process\b|\bexec(Sync|File)?\s*\(|\bspawn(Sync)?\s*\(|\bfetch\s*\(|\beval\s*\(|\bnew Function\s*\(|\bshell\b|process\.env|\b(secret|token|password|passwd|api[_-]?key|credential)s?\b|\bauth|\bpermission/i;
const SILENT_PATH = /(^|\/)src\/tools\//;
const SILENT_LINE =
  /\bcatch\b|\?\?\s|\|\|\s*(""|''|``|\[\]|\{\}|0\b|null\b|undefined\b|false\b)|\breturn\s*(;|$|null\b|undefined\b|""|''|\[\]|\{\})|\bfallback\b|\bretry\b/;

/** Arquivos tocados e linhas adicionadas de um diff unificado. */
function parseDiff(diff: string): {
  files: string[];
  added: Array<{ file: string; line: string }>;
} {
  const files = new Set<string>();
  const added: Array<{ file: string; line: string }> = [];
  let current = "";
  for (const line of diff.split("\n")) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (header) {
      current = header[2] ?? "";
      files.add(current);
      continue;
    }
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added.push({ file: current, line: line.slice(1) });
  }
  return { files: [...files], added };
}

/**
 * Regra determinística: cada passe candidato roda só quando o diff toca o que ele julga.
 * security: caminhos sensíveis (operations/, permissions/, auth, segredos, env, shell/web/fs) ou
 * linha nova com spawn/exec/fetch/eval/shell/env/segredo/auth/permission. silent-failure: linha
 * nova com `catch`, `?? `, `|| ""` (e afins), retorno vazio, fallback/retry, ou mudança em
 * `src/tools/`. Diff indisponível: roda todos (na dúvida, revisa mais).
 */
export function selectReviewPasses(
  diff: string | null,
  candidates: readonly ReviewPass[],
): PassSelection[] {
  if (diff === null)
    return candidates.map((pass) => ({ pass, run: true, why: "diff unavailable" }));
  const { files, added } = parseDiff(diff);
  const rules: Record<ReviewPass, { path: RegExp; line: RegExp }> = {
    security: { path: SECURITY_PATH, line: SECURITY_LINE },
    "silent-failure": { path: SILENT_PATH, line: SILENT_LINE },
  };
  return candidates.map((pass) => {
    const rule = rules[pass];
    const file = files.find((f) => rule.path.test(f));
    if (file) return { pass, run: true, why: `path ${file}` };
    const hit = added.find((a) => rule.line.test(a.line));
    if (hit) return { pass, run: true, why: `${hit.file}: ${hit.line.trim().slice(0, 120)}` };
    return { pass, run: false, why: "no matching path or added line" };
  });
}

export interface PassOutcome {
  pass: ReviewPass;
  profile: string;
  /** `failed`: erro ou schema — registrado, não aprova nem reprova. */
  status: "pass" | "block" | "failed";
  /** Veredito calculado em código: BLOCK com achado critical/high. */
  blocking: boolean;
  notes: string;
}

const BLOCKING_SEVERITY = new Set(["critical", "high"]);

/** Instrução de um passe de revisão (texto para o modelo, PROMPTING.md). */
export function passInstruction(pass: ReviewPass, original: string, diff: string): string {
  const focus =
    pass === "security"
      ? "Run your security pass in mode `scan` over the change below: trace attacker-controlled input to a dangerous sink, refute each candidate, and report only what survives."
      : "Run your silent-failure pass over the error paths of the change below: errors swallowed, turned into defaults, or reported as success.";
  return [
    taskBlock(original),
    "",
    `${focus} An independent reviewer judges the criteria and style in parallel; stay on your pass.`,
    "",
    diff || "(the diff is empty or unavailable: inspect the repository with git status/git diff)",
    "",
    "Finish with complete_task: summary = only the JSON object your output_schema asks for. The verdict is computed from the findings: BLOCK with a critical or high finding sends the change back for correction.",
  ].join("\n");
}

function findingLine(pass: ReviewPass, f: Record<string, unknown>): string {
  const where = `${str(f.file)}:${typeof f.line === "number" ? f.line : "?"}`;
  const what =
    pass === "security"
      ? `${str(f.category)} ${str(f.cwe)}: ${str(f.why_unmitigated)}`
      : `${str(f.pattern)}: ${str(f.hidden)} (${str(f.who_never_learns)})`;
  return `- [${str(f.severity)}] ${where} — ${what.trim()} Fix: ${str(f.fix)}`;
}

/** Passes selecionados pela regra do diff, em paralelo; veredito de cada um calculado aqui. */
export async function runReviewPasses(ctx: Ctx): Promise<PassOutcome[]> {
  const candidates = ctx.cfg.workflow.reviewPasses;
  if (!candidates.length) return [];
  const repo = await repoDiff(ctx.sh);
  const selection = selectReviewPasses(repo.error ? null : repo.diff, candidates);
  for (const s of selection) ctx.log.emit("review_pass_selected", { ...s });
  const diff = formatDiff(repo);
  const chosen = selection.filter((s) => s.run);
  return Promise.all(
    chosen.map(async ({ pass }): Promise<PassOutcome> => {
      const profile = REVIEW_PASS_PROFILE[pass];
      const call = await stepAgent(ctx, profile, passInstruction(pass, task(ctx), diff));
      if (!call.ok) {
        ctx.log.emit("review_pass", { pass, status: "failed", reason: call.reason });
        return { pass, profile, status: "failed", blocking: false, notes: "" };
      }
      const findings = Array.isArray(call.value.findings)
        ? call.value.findings.filter(isObject)
        : [];
      const severe = findings.filter((f) => BLOCKING_SEVERITY.has(str(f.severity)));
      const block = str(call.value.verdict) === "BLOCK";
      const blocking = block && severe.length > 0;
      ctx.log.emit("review_pass", {
        pass,
        status: block ? "block" : "pass",
        verdict: str(call.value.verdict),
        blocking,
        findings: findings.length,
        severe: severe.length,
      });
      const notes = blocking
        ? [
            `## Review pass ${pass} (${profile}) BLOCKED the change`,
            ...severe.map((f) => findingLine(pass, f)),
          ].join("\n")
        : "";
      return { pass, profile, status: block ? "block" : "pass", blocking, notes };
    }),
  );
}

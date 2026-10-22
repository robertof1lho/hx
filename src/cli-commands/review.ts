// SPEC-0015 D5/G5: `hx review` — revisão avulsa com o perfil `reviewer` (família cruzada) sobre
// qualquer diff (`--diff a..b`) ou PR (`--pr <n>`, via `gh pr diff`). Imprime o veredito
// (1ª linha APPROVED/REJECTED) e as notas; com `--comment`, publica no PR pelo `gh`.
// O executor de comandos (git/gh) é injetável: os testes usam um `gh` falso.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../config/index.ts";
import type { RepoDiff } from "../orchestrator/handoff.ts";
import { Orchestrator } from "../orchestrator/machine.ts";

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}
/** Roda um executável com argv (sem shell) na raiz do projeto; `stdin` opcional. */
export type Exec = (argv: string[], opts?: { stdin?: string }) => Promise<ExecResult>;

export interface StandaloneVerdict {
  approved: boolean | null;
  notes: string;
  status: string;
}
export type DiffReviewer = (task: string, diff: RepoDiff) => Promise<StandaloneVerdict>;

export interface ReviewDeps {
  exec: Exec;
  reviewer: DiffReviewer;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Grava o relatório da revisão e devolve o caminho (a CLI grava em `<runDir>/report.json`). */
  writeReport?: (report: ReviewReport) => string | undefined;
}

export interface ReviewArgs {
  pr?: string;
  range?: string;
  task?: string;
  comment: boolean;
  verdictAsReview: boolean;
}

export interface ReviewReport {
  source: string;
  verdict: "APPROVED" | "REJECTED";
  status: string;
  approved: boolean | null;
  notes: string;
  posted?: "comment" | "approve" | "request-changes";
}

const USAGE =
  "uso: hx review [--diff <base>..<head> | --pr <n>] [--task <texto>] [--comment] [--verdict-as-review]";
const RANGE = /^[^\s-][^\s]*?\.\.\.?[^\s]+$/;

/** Analisa os argumentos de `hx review`; erro de uso vira `{ error }`. */
export function parseReviewArgs(rest: readonly string[]): ReviewArgs | { error: string } {
  const out: ReviewArgs = { comment: false, verdictAsReview: false };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const value = (): string | undefined => {
      const v = rest[i + 1];
      i += 1;
      return v;
    };
    if (a === "--pr") {
      const v = value();
      if (!v || !/^\d+$/.test(v))
        return { error: `--pr espera o número do PR (recebido: ${v ?? "nada"})` };
      out.pr = v;
    } else if (a === "--diff") {
      const v = value();
      if (!v || !RANGE.test(v))
        return { error: `--diff espera <base>..<head> (recebido: ${v ?? "nada"})` };
      out.range = v;
    } else if (a === "--task") {
      const v = value();
      if (!v) return { error: "--task espera um texto" };
      out.task = v;
    } else if (a === "--comment") out.comment = true;
    else if (a === "--verdict-as-review") out.verdictAsReview = true;
    else return { error: `argumento desconhecido: ${a}` };
  }
  if (out.pr && out.range) return { error: "use --pr ou --diff, não os dois" };
  if ((out.comment || out.verdictAsReview) && !out.pr) {
    return { error: "--comment/--verdict-as-review publicam no PR: exigem --pr <n>" };
  }
  return out;
}

/** `--stat` derivado do texto do diff: uma linha por arquivo com `+`/`-` e o total. */
export function statOf(diff: string): string {
  const files: { name: string; add: number; del: number }[] = [];
  for (const line of diff.split("\n")) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (head) {
      files.push({ name: head[2] ?? head[1] ?? "?", add: 0, del: 0 });
      continue;
    }
    const cur = files[files.length - 1];
    if (!cur || line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) cur.add += 1;
    else if (line.startsWith("-")) cur.del += 1;
  }
  if (files.length === 0) return "";
  const add = files.reduce((n, f) => n + f.add, 0);
  const del = files.reduce((n, f) => n + f.del, 0);
  return [
    ...files.map((f) => ` ${f.name} | +${f.add} -${f.del}`),
    ` ${files.length} file(s) changed, ${add} insertion(s)(+), ${del} deletion(s)(-)`,
  ].join("\n");
}

async function must(exec: Exec, argv: string[]): Promise<{ out: string } | { error: string }> {
  let r: ExecResult;
  try {
    r = await exec(argv);
  } catch (e) {
    return { error: `${argv[0]}: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (r.exitCode === 0) return { out: r.stdout };
  const detail = (r.stderr || r.stdout).trim().split("\n")[0] ?? "";
  return {
    error: `${argv.slice(0, 3).join(" ")} saiu com ${r.exitCode}${detail ? `: ${detail}` : ""}`,
  };
}

/**
 * Diff a revisar e sua origem. Sem `--diff`/`--pr`: `HEAD~1..HEAD`; num repositório sem esse
 * commit, o diff staged + working tree (`git diff HEAD`, ou `--cached` sem nenhum commit).
 */
async function diffFor(
  args: ReviewArgs,
  exec: Exec,
): Promise<{ diff: string; source: string } | { error: string }> {
  if (args.pr) {
    const r = await must(exec, ["gh", "pr", "diff", args.pr]);
    return "error" in r ? r : { diff: r.out, source: `PR #${args.pr}` };
  }
  let range = args.range;
  if (!range) {
    const parent = await exec(["git", "rev-parse", "--verify", "--quiet", "HEAD~1"]);
    if (parent.exitCode === 0) range = "HEAD~1..HEAD";
  }
  if (range) {
    const r = await must(exec, ["git", "-c", "core.quotePath=false", "diff", range, "--"]);
    return "error" in r ? r : { diff: r.out, source: `git diff ${range}` };
  }
  const head = await exec(["git", "rev-parse", "--verify", "--quiet", "HEAD"]);
  const argv =
    head.exitCode === 0
      ? ["git", "-c", "core.quotePath=false", "diff", "HEAD", "--"]
      : ["git", "-c", "core.quotePath=false", "diff", "--cached", "--"];
  const r = await must(exec, argv);
  return "error" in r
    ? r
    : { diff: r.out, source: argv.slice(3, -1).join(" ").replace(/^diff/, "git diff") };
}

/** Título e corpo do PR para a tarefa do revisor; falha do `gh pr view` não impede a revisão. */
async function prContext(exec: Exec, pr: string): Promise<string> {
  const r = await must(exec, ["gh", "pr", "view", pr, "--json", "title,body"]);
  if ("error" in r) return "";
  try {
    const meta = JSON.parse(r.out) as { title?: string; body?: string };
    return [
      meta.title ? `PR title: ${meta.title}` : "",
      meta.body?.trim() ? `PR description:\n${meta.body.trim()}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  } catch {
    return "";
  }
}

/** Tarefa do revisor (prompt em inglês, .ai/PROMPTING.md): não há TAREFA nem portões neste modo. */
export function reviewTask(source: string, opts: { task?: string; pr?: string } = {}): string {
  return [
    `Standalone review of ${source}. This is \`hx review\`: no implementing agent and no validation gates ran in this run, so do not assume any gate passed; the diff below is the whole change.`,
    opts.task?.trim()
      ? `What the change is meant to do:\n${opts.task.trim()}`
      : "No task was given: judge the change against its own stated intent (commit messages, PR description) and the project instructions.",
    opts.pr ?? "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Notas sem a linha do veredito (a CLI imprime a sua). */
function notesBody(notes: string): string {
  const lines = notes.trim().split("\n");
  const first = (lines[0] ?? "").replace(/[*_#`>\s]/g, "").toUpperCase();
  return (/^(APPROVED|REJECTED|APROVADO|REPROVADO)/.test(first) ? lines.slice(1) : lines)
    .join("\n")
    .trim();
}

/** `hx review` com dependências injetadas. Saída: 0 APPROVED, 1 REJECTED/inconclusiva, 2 uso. */
export async function reviewCommand(rest: readonly string[], deps: ReviewDeps): Promise<number> {
  const args = parseReviewArgs(rest);
  if ("error" in args) {
    deps.err(`hx: ${args.error}`);
    deps.err(USAGE);
    return 2;
  }
  const got = await diffFor(args, deps.exec);
  if ("error" in got) {
    deps.err(`hx: diff indisponível: ${got.error}`);
    return 2;
  }
  if (!got.diff.trim()) {
    deps.err(`hx: nada a revisar (${got.source} vazio)`);
    return 2;
  }
  const pr = args.pr ? await prContext(deps.exec, args.pr) : "";
  const task = reviewTask(got.source, { ...(args.task ? { task: args.task } : {}), pr });
  const result = await deps.reviewer(task, { stat: statOf(got.diff), diff: got.diff.trim() });
  // Revisão que não concluiu falha fechado: na CI, sem veredito não é aprovação.
  const verdict = result.approved === true ? "APPROVED" : "REJECTED";
  const body =
    result.approved === null
      ? `(revisão sem veredito: ${result.status}; tratada como REJECTED)\n\n${notesBody(result.notes)}`.trim()
      : notesBody(result.notes);
  deps.out(verdict);
  if (body) deps.out(body);
  const report: ReviewReport = {
    source: got.source,
    verdict,
    status: result.status,
    approved: result.approved,
    notes: result.notes,
  };
  let code = result.approved === true ? 0 : 1;
  if (args.pr && (args.comment || args.verdictAsReview)) {
    const kind: NonNullable<ReviewReport["posted"]> =
      args.verdictAsReview && result.approved === true
        ? "approve"
        : args.verdictAsReview && result.approved === false
          ? "request-changes"
          : "comment";
    const text = `## hx review: ${verdict}\n\n${body}\n\n<sub>hx review (${result.status}) sobre ${got.source}</sub>\n`;
    const posted = await postReview(deps.exec, args.pr, kind, text);
    if ("error" in posted) {
      deps.err(`hx: não publicou a revisão no PR #${args.pr}: ${posted.error}`);
      code = 1;
    } else {
      report.posted = kind;
      deps.err(`hx: revisão publicada no PR #${args.pr} (--${kind})`);
    }
  }
  const path = deps.writeReport?.(report);
  if (path) deps.err(`hx: relatório em ${path}`);
  return code;
}

async function postReview(
  exec: Exec,
  pr: string,
  kind: "comment" | "approve" | "request-changes",
  body: string,
): Promise<{ ok: true } | { error: string }> {
  let r: ExecResult;
  try {
    r = await exec(["gh", "pr", "review", pr, `--${kind}`, "--body-file", "-"], { stdin: body });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  if (r.exitCode === 0) return { ok: true };
  return {
    error: `gh saiu com ${r.exitCode}: ${(r.stderr || r.stdout).trim().split("\n")[0] ?? ""}`,
  };
}

/** Executor real: argv sem shell, na raiz do projeto. */
export function spawnExec(cwd: string): Exec {
  return async (argv, opts = {}) => {
    const proc = Bun.spawn(argv, {
      cwd,
      stdin: opts.stdin === undefined ? "ignore" : new Blob([opts.stdin]),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr };
  };
}

/** Entrada da CLI: orquestrador real (perfil `reviewer`), relatório em `<runDir>/report.json`. */
export async function runReviewCli(rest: readonly string[], root: string): Promise<number> {
  const parsed = parseReviewArgs(rest);
  if ("error" in parsed) {
    console.error(`hx: ${parsed.error}`);
    console.error(USAGE);
    return 2;
  }
  const cfg = await loadConfig(root);
  const orch = await Orchestrator.create(cfg, { echo: false });
  orch.log.emit("run_start", { runId: orch.runId, task: `hx review ${rest.join(" ")}`.trim() });
  let ended = false;
  const code = await reviewCommand(rest, {
    exec: spawnExec(cfg.projectRoot),
    reviewer: (task, diff) => orch.reviewDiff(task, diff),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    writeReport: (report) => {
      const summary = {
        runId: orch.runId,
        workflow: "review",
        outcome: report.approved === true ? "completed" : "rejected",
        review: { status: report.status, approved: report.approved, posted: report.posted ?? null },
        source: report.source,
        verdict: report.verdict,
        notes: report.notes,
        spend: orch.spend.toJSON(),
        runDir: orch.runDir,
      };
      const path = join(orch.runDir, "report.json");
      writeFileSync(path, JSON.stringify(summary, null, 2), "utf8");
      orch.log.emit("run_end", { ...summary, notes: undefined });
      ended = true;
      return path;
    },
  });
  // Diff indisponível ou vazio: o run não fica "em andamento" no índice.
  if (!ended)
    orch.log.emit("run_end", { runId: orch.runId, workflow: "review", outcome: "halted_input" });
  await orch.exporter?.waitForPending();
  return code;
}

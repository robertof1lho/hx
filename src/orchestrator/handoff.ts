// SPEC-0013 Q22/Q23 (e Q24): bloco de handoff com o estado do repositório.
// O agente do CORRECT e o revisor recebem `git diff --stat` e o diff com teto em vez
// de reexplorar o repositório com dezenas de `run_command`.

export type Shell = (cmd: string) => Promise<{ exitCode: number; stdout: string; stderr?: string }>;

export const DIFF_MAX_CHARS = 12_000;
const NOTES_MAX_CHARS = 2_000;
const ERROR_MAX_CHARS = 300;
const HEADING = "## Current repository diff";

const RUNS_EXCLUDE = "':(exclude,glob)**/.ai/runs/**' ':(exclude,glob)**/.hx/runs/**'";

/**
 * Diff do commit atual (ou da árvore vazia, em repo sem commit) contra a árvore de
 * trabalho, incluindo arquivos não rastreados e não ignorados (auditoria Q22/Q23:
 * `git diff HEAD` sozinho deixava "crie o arquivo X" com diff vazio).
 *
 * Os não rastreados entram como intent-to-add (`git add -N`) numa CÓPIA do índice
 * (`GIT_INDEX_FILE` temporário): o índice do usuário não é tocado e nenhum blob é
 * gravado. O estado do próprio hx (`.ai/runs/`, `.hx/runs/`: eventos, snapshot.git) fica
 * de fora, como no snapshot. POSIX sh — roda via Operations (local, ssh, container).
 */
function diffScript(args: string): string {
  return [
    "top=$(git rev-parse --show-toplevel) || exit $?",
    `cd "$top" || exit $?`,
    "base=$(git rev-parse -q --verify HEAD) || base=$(git hash-object -t tree /dev/null) || exit $?",
    "idx=$(git rev-parse --path-format=absolute --git-path index 2>/dev/null) || idx=$(git rev-parse --git-path index) || exit $?",
    `tmp=$(mktemp "\${TMPDIR:-/tmp}/hx-diff-index.XXXXXX") || exit $?`,
    `trap 'rm -f "$tmp"' EXIT`,
    `if [ -f "$idx" ]; then cp "$idx" "$tmp" || exit $?; else rm -f "$tmp"; fi`,
    `git ls-files -z --others --exclude-standard -- . ${RUNS_EXCLUDE} | GIT_INDEX_FILE="$tmp" xargs -0 git add -N -- || exit $?`,
    `GIT_INDEX_FILE="$tmp" git diff --no-color --no-ext-diff ${args} "$base" --`,
  ].join("\n");
}

const STAT_CMD = diffScript("--stat");
const DIFF_CMD = diffScript("");

export function capText(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, Math.floor((max * 2) / 3));
  const tail = text.slice(-Math.floor(max / 3));
  return `${head}\n…[truncated: ${text.length - max} chars omitted]…\n${tail}`;
}

/** Estado do diff: `stat`/`diff` vazios = repo limpo; `error` = o diff não pôde ser obtido. */
export interface RepoDiff {
  stat: string;
  diff: string;
  error?: string;
}

async function gitOut(sh: Shell, cmd: string): Promise<{ out: string } | { error: string }> {
  let r: Awaited<ReturnType<Shell>>;
  try {
    r = await sh(cmd);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  if (r.exitCode === 0) return { out: r.stdout.trim() };
  const detail = (r.stderr ?? "").trim() || r.stdout.trim();
  return {
    error: `git exited with ${r.exitCode}${detail ? `: ${detail.slice(0, ERROR_MAX_CHARS)}` : ""}`,
  };
}

export async function repoDiff(sh: Shell): Promise<RepoDiff> {
  const stat = await gitOut(sh, STAT_CMD);
  if ("error" in stat) return { stat: "", diff: "", error: stat.error };
  const diff = await gitOut(sh, DIFF_CMD);
  if ("error" in diff) return { stat: stat.out, diff: "", error: diff.error };
  return { stat: stat.out, diff: diff.out };
}

/**
 * SPEC-0013 Q57.3: arquivos não rastreados e não ignorados (os novos da mudança), relativos
 * à raiz do repo, sem o estado do hx. `null` quando o git falha.
 */
export async function untrackedFiles(sh: Shell): Promise<string[] | null> {
  const r = await gitOut(
    sh,
    `cd "$(git rev-parse --show-toplevel)" && git -c core.quotePath=false ls-files --others --exclude-standard -- . ${RUNS_EXCLUDE}`,
  );
  return "error" in r ? null : r.out.split("\n").filter(Boolean);
}

/** Bloco markdown de um `RepoDiff`: vazio só quando o repo está limpo; falha vira aviso explícito. */
export function formatDiff(d: RepoDiff, maxChars = DIFF_MAX_CHARS): string {
  if (d.error) {
    return `${HEADING}\n\n(diff unavailable: ${d.error}. Do not assume nothing changed; inspect the repository with git status/git diff if you need to.)`;
  }
  if (!d.stat && !d.diff) return "";
  const parts = [HEADING];
  if (d.stat) parts.push(`### git diff --stat\n${d.stat}`);
  if (d.diff) parts.push(`### git diff\n\`\`\`diff\n${capText(d.diff, maxChars)}\n\`\`\``);
  return parts.join("\n\n");
}

/** `--stat` + diff (com teto), arquivos novos incluídos. Vazio só sem mudança; git com falha → aviso. */
export async function diffBlock(sh: Shell, maxChars = DIFF_MAX_CHARS): Promise<string> {
  return formatDiff(await repoDiff(sh), maxChars);
}

/** Handoff do CORRECT: feedback + diff + resumo do NOTES.md. */
export async function correctionHandoff(
  sh: Shell,
  opts: { feedback: string; notes?: string; maxChars?: number },
): Promise<string> {
  const parts = [opts.feedback.trim()];
  const diff = await diffBlock(sh, opts.maxChars);
  if (diff) parts.push(diff);
  const notes = opts.notes?.trim();
  if (notes)
    parts.push(`## Run notes (NOTES.md, from note_append)\n${capText(notes, NOTES_MAX_CHARS)}`);
  return parts.filter(Boolean).join("\n\n");
}

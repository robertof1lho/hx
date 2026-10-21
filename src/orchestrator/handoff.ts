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
function diffScript(args: string, base?: string): string {
  // `base` (HEAD do início do run, ADR-0034): diff desde ele, inclusive o que já foi commitado.
  const from = base && /^[0-9a-f]{7,64}$/.test(base) ? base : undefined;
  return [
    "top=$(git rev-parse --show-toplevel) || exit $?",
    `cd "$top" || exit $?`,
    from
      ? `base=${from}`
      : "base=$(git rev-parse -q --verify HEAD) || base=$(git hash-object -t tree /dev/null) || exit $?",
    "idx=$(git rev-parse --path-format=absolute --git-path index 2>/dev/null) || idx=$(git rev-parse --git-path index) || exit $?",
    `tmp=$(mktemp "\${TMPDIR:-/tmp}/hx-diff-index.XXXXXX") || exit $?`,
    `trap 'rm -f "$tmp"' EXIT`,
    `if [ -f "$idx" ]; then cp "$idx" "$tmp" || exit $?; else rm -f "$tmp"; fi`,
    `git ls-files -z --others --exclude-standard -- . ${RUNS_EXCLUDE} | GIT_INDEX_FILE="$tmp" xargs -0 git add -N -- || exit $?`,
    `GIT_INDEX_FILE="$tmp" git diff --no-color --no-ext-diff ${args} "$base" --`,
  ].join("\n");
}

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

export async function repoDiff(sh: Shell, base?: string): Promise<RepoDiff> {
  const stat = await gitOut(sh, diffScript("--stat", base));
  if ("error" in stat) return { stat: "", diff: "", error: stat.error };
  const diff = await gitOut(sh, diffScript("", base));
  if ("error" in diff) return { stat: stat.out, diff: "", error: diff.error };
  return { stat: stat.out, diff: diff.out };
}

/**
 * ADR-0034: caminhos que mudaram desde `base` (ou desde o HEAD), novos incluídos, relativos à
 * raiz do repo. `null` quando o git falha.
 */
export async function changedFiles(sh: Shell, base?: string): Promise<string[] | null> {
  const r = await gitOut(sh, diffScript("--name-only", base));
  return "error" in r ? null : r.out.split("\n").filter(Boolean);
}

/**
 * ADR-0043: árvore git (sha) do working tree como está, novos incluídos e sem o estado do hx —
 * a base do diff da próxima re-revisão. Monta numa CÓPIA do índice (o do usuário não muda);
 * grava só blobs/árvores soltos no repositório. `null` quando o git falha.
 */
export async function worktreeTree(sh: Shell): Promise<string | null> {
  const script = [
    "top=$(git rev-parse --show-toplevel) || exit $?",
    `cd "$top" || exit $?`,
    "idx=$(git rev-parse --path-format=absolute --git-path index 2>/dev/null) || idx=$(git rev-parse --git-path index) || exit $?",
    `tmp=$(mktemp "\${TMPDIR:-/tmp}/hx-tree-index.XXXXXX") || exit $?`,
    `trap 'rm -f "$tmp"' EXIT`,
    `if [ -f "$idx" ]; then cp "$idx" "$tmp" || exit $?; else rm -f "$tmp"; fi`,
    `GIT_INDEX_FILE="$tmp" git add -A -- . ${RUNS_EXCLUDE} >/dev/null || exit $?`,
    `GIT_INDEX_FILE="$tmp" git write-tree`,
  ].join("\n");
  const r = await gitOut(sh, script);
  if ("error" in r) return null;
  return /^[0-9a-f]{40,64}$/.test(r.out) ? r.out : null;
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
  if (!d.diff) return parts.join("\n\n");
  const fit = fitDiff(d.diff, maxChars);
  parts.push(`### git diff\n\`\`\`diff\n${fit.text}\n\`\`\``);
  if (fit.cut.length) {
    parts.push(
      [
        "### Files cut from this diff",
        `The diff is over ${maxChars} chars, so each file got a share of that budget and these files are shown only in part:`,
        ...fit.cut.map((f) => `- ${f}`),
        "`git diff -- <file>` shows a cut file whole (`read_file` for a new file).",
      ].join("\n"),
    );
  }
  return parts.join("\n\n");
}

/** Um arquivo do diff unificado: o caminho (lado `b/`) e o trecho inteiro, cabeçalho incluído. */
function diffSections(diff: string): { path: string; body: string }[] {
  const starts = [...diff.matchAll(/^diff --git /gm)].map((m) => m.index ?? 0);
  if (starts.length === 0 || starts[0] !== 0) starts.unshift(0);
  return starts.map((at, i) => {
    const body = diff.slice(at, starts[i + 1] ?? diff.length).replace(/\n$/, "");
    const header = body.split("\n", 1)[0] ?? "";
    const path = /^diff --git "?a\/.*?"? "?b\/(.*?)"?$/.exec(header)?.[1] ?? header;
    return { path, body };
  });
}

/**
 * Auditoria p1 (R6): diff acima do teto não é mais cortado às cegas no meio. Cada arquivo recebe
 * uma fatia do teto — os menores primeiro e inteiros, a sobra redistribuída aos maiores — e os
 * cortados saem nomeados, para o revisor pedir só esses ao git. Abaixo do teto, o diff passa igual.
 */
export function fitDiff(diff: string, maxChars: number): { text: string; cut: string[] } {
  if (diff.length <= maxChars) return { text: diff, cut: [] };
  const files = diffSections(diff);
  const room = new Map<number, number>();
  let left = maxChars;
  const bySize = files.map((f, i) => ({ i, size: f.body.length })).sort((a, b) => a.size - b.size);
  bySize.forEach(({ i, size }, k) => {
    const share = Math.max(0, Math.floor(left / (bySize.length - k)));
    const take = Math.min(size, share);
    room.set(i, take);
    left -= take;
  });
  const cut: string[] = [];
  const text = files
    .map((f, i) => {
      const take = room.get(i) ?? 0;
      if (take >= f.body.length) return f.body;
      cut.push(f.path);
      return `${f.body.slice(0, take).replace(/\n[^\n]*$/, "")}\n…[truncated: ${f.body.length - take} chars omitted]…`;
    })
    .join("\n");
  return { text, cut };
}

/** `--stat` + diff (com teto), arquivos novos incluídos. Vazio só sem mudança; git com falha → aviso. */
export async function diffBlock(sh: Shell, maxChars = DIFF_MAX_CHARS): Promise<string> {
  return formatDiff(await repoDiff(sh), maxChars);
}

/**
 * ADR-0033 (X13): o feedback do portão que falhou e, quando o MESMO portão já falhou antes neste
 * run, a ordem de seguir `diagnostico-de-bugs` — a skill só chega pela tarefa (catálogo e corpo
 * do perfil não a abrem: `skill_open` 1 vez em 25 runs). Conta por nome em `data.gateFailures`,
 * que vai no state.json e sobrevive à retomada.
 */
export function gateFailureFeedback(
  data: Record<string, unknown>,
  report: { feedback(): string; firstFailure?: { name: string } } | undefined,
): string {
  const text = report?.feedback() ?? "";
  const gate = report?.firstFailure?.name;
  if (!gate) return text;
  const counts = { ...((data.gateFailures as Record<string, number> | undefined) ?? {}) };
  counts[gate] = (counts[gate] ?? 0) + 1;
  data.gateFailures = counts;
  if (counts[gate] < 2) return text;
  return `${text}\n\n## Same gate, failure ${counts[gate]}\nGate '${gate}' has failed ${counts[gate]} times in this run, so the earlier fix missed the cause. Before editing, call skill_open("diagnostico-de-bugs") and follow it: reproduce this failure with the gate's command, name the root cause with file:line, then fix that cause.`;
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

/** SPEC-0015 R1 (D11): chamada de ferramenta pedida pelo modelo que nunca recebeu resultado. */
export interface InterruptedToolCall {
  agent: string;
  tool: string;
  /** Argumentos resumidos (teto de `TOOL_ARGS_MAX_CHARS`). */
  args: string;
}

const TOOL_ARGS_MAX_CHARS = 300;

/** Fim de turno do agente: o que ficou pendente dele não foi interrompido, foi descartado. */
const AGENT_SETTLED = new Set([
  "agent_done",
  "agent_max_iterations",
  "agent_final_verdict",
  "agent_final_report",
  "tool_call_truncated",
  "repetition_limit",
]);

/**
 * SPEC-0015 R1: a última chamada de ferramenta sem resultado no `events.jsonl` de um run.
 * Cada `llm_call` abre, por agente, a fila das chamadas do turno (`toolCallDetails`); cada
 * `tool_call` do mesmo agente consome a primeira de mesmo nome. Fim de turno do agente e
 * `phase_done` esvaziam a fila. Sobra pendente a chamada que estava rodando quando o run
 * caiu (o `tool_aborted` da interrupção NÃO a consome: o efeito pode ter ficado pela
 * metade). Com subagentes, vence o agente do `llm_call` mais recente. `null` = o run parou
 * entre chamadas.
 */
export function interruptedToolCall(eventsJsonl: string): InterruptedToolCall | null {
  const pending = new Map<string, { seq: number; calls: { name: string; args: string }[] }>();
  let order = 0;
  for (const line of eventsJsonl.split("\n")) {
    if (!line.trim()) continue;
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // linha cortada pela queda do processo
    }
    const kind = rec.kind;
    const agent = typeof rec.agent === "string" ? rec.agent : "";
    if (kind === "phase_done") pending.clear();
    else if (kind === "llm_call") {
      const details = Array.isArray(rec.toolCallDetails) ? rec.toolCallDetails : [];
      const calls: { name: string; args: string }[] = [];
      for (const d of details) {
        if (!d || typeof d !== "object") continue;
        const { name, arguments: args } = d as { name?: unknown; arguments?: unknown };
        if (typeof name !== "string") continue;
        calls.push({ name, args: typeof args === "string" ? args : JSON.stringify(args ?? {}) });
      }
      order += 1;
      if (calls.length) pending.set(agent, { seq: order, calls });
      else pending.delete(agent);
    } else if (kind === "tool_call") {
      const entry = pending.get(agent);
      if (!entry) continue;
      const at = entry.calls.findIndex((c) => c.name === rec.tool);
      if (at >= 0) entry.calls.splice(at, 1);
      if (!entry.calls.length) pending.delete(agent);
    } else if (typeof kind === "string" && AGENT_SETTLED.has(kind)) pending.delete(agent);
  }
  let latest: { agent: string; seq: number; call: { name: string; args: string } } | null = null;
  for (const [agent, entry] of pending) {
    const call = entry.calls[0];
    if (call && (!latest || entry.seq > latest.seq)) latest = { agent, seq: entry.seq, call };
  }
  if (!latest) return null;
  const args = latest.call.args.replace(/\s+/g, " ").trim();
  return {
    agent: latest.agent,
    tool: latest.call.name,
    args: args.length > TOOL_ARGS_MAX_CHARS ? `${args.slice(0, TOOL_ARGS_MAX_CHARS)}…` : args,
  };
}

/** SPEC-0015 R1: aviso do `<handoff>` sobre a chamada interrompida (texto para o modelo). */
export function interruptedToolNote(call: InterruptedToolCall): string {
  return [
    "## Interrupted tool call",
    "The previous run stopped while this tool call was in flight, so its result was never recorded:",
    `- tool: ${call.tool}${call.agent ? ` (agent ${call.agent})` : ""}`,
    `- arguments: ${call.args || "{}"}`,
    "Its effect may be complete, partial or absent. Check the current state (read the file, list the directory, query the resource) before repeating the call; repeat it only if the effect is missing.",
  ].join("\n");
}

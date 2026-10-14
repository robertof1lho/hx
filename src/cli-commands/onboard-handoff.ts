// decisão: ADR-0037 (adendo: entrega ao Claude Code)
// Fim do `hx onboard`: o projeto passa para o Claude Code, que vira a conversa com a pessoa e
// orquestra o hx pelas ferramentas MCP (`hx_start`, `hx_wait`…). Três peças, todas idempotentes
// (o `hx onboard --handoff` as refaz num projeto já onboardado):
//   1. `.mcp.json` do projeto registra o servidor MCP do hx (executável absoluto; a chave entra
//      por referência `${VAR}`, que o Claude Code expande — o valor nunca é gravado);
//   2. o brief do orquestrador (`.ai/onboard/claude-code.md`, em inglês) importado pelo CLAUDE.md;
//   3. o prompt inicial com que o `claude` abre na pasta do projeto.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { loadDocs } from "../wiki/docs.ts";
import { STATE_PAGE } from "../workflows/onboard.ts";

/** Brief do orquestrador para o Claude Code; o CLAUDE.md o importa. */
export const BRIEF = ".ai/onboard/claude-code.md";

/**
 * Primeira mensagem do Claude Code (inglês: quem lê é o modelo). Sem aspas simples: a mesma
 * frase vai entre aspas simples no comando que a pessoa copia.
 */
export const CLAUDE_PROMPT =
  "Read CLAUDE.md and the onboarding pages it links (the orchestrator brief, the vision or backlog spec, the stack ADRs, the current-state page and the first task). Summarize the plan for me in Brazilian Portuguese in a few lines. Then follow the autonomy policy in the brief: start the first task through the hx MCP tool hx_start right away and keep working through the backlog on your own; stop only for the critical items the brief lists, and leave blocked items in .ai/onboard/pendencias.md for the end.";

// ---------- 1. .mcp.json ----------

/** De onde este hx roda: o executável e, do código-fonte, o `.ts` de entrada. */
export interface HxHost {
  execPath: string;
  argv1?: string | undefined;
}

export function currentHxHost(): HxHost {
  return { execPath: process.execPath, argv1: process.argv[1] };
}

export interface McpEntry {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** O comando absoluto que roda este hx (binário compilado, ou `bun <cli.ts>` do fonte). */
export function hxCommand(host: HxHost): string[] {
  const argv1 = host.argv1 ?? "";
  return argv1.endsWith(".ts") ? [host.execPath, resolve(argv1)] : [host.execPath];
}

/** Entrada `mcpServers.hx`: `hx mcp --root <projeto>`, com a chave por referência. */
export function hxMcpEntry(root: string, keyEnv: string, host: HxHost): McpEntry {
  const [command = host.execPath, ...pre] = hxCommand(host);
  return {
    command,
    args: [...pre, "mcp", "--root", root],
    env: { [keyEnv]: `\${${keyEnv}}` },
  };
}

export type McpWrite = "created" | "updated" | "unchanged" | "invalid";

/** Grava (ou mescla em) `.mcp.json`; um arquivo que não é JSON de objeto fica como está. */
export function ensureMcpJson(root: string, entry: McpEntry): McpWrite {
  const path = join(root, ".mcp.json");
  let doc: Record<string, unknown> = {};
  const existed = existsSync(path);
  if (existed) {
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "invalid";
      doc = parsed as Record<string, unknown>;
    } catch {
      return "invalid";
    }
  }
  const servers = doc.mcpServers;
  if (servers !== undefined && (typeof servers !== "object" || Array.isArray(servers) || !servers))
    return "invalid";
  const current = (servers as Record<string, unknown> | undefined)?.hx;
  if (JSON.stringify(current) === JSON.stringify(entry)) return "unchanged";
  doc.mcpServers = { ...((servers as Record<string, unknown>) ?? {}), hx: entry };
  writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`);
  return existed ? "updated" : "created";
}

// ---------- 2. brief do orquestrador ----------

/** A primeira tarefa como o brief e os comandos a descrevem. */
export interface HandoffTask {
  /** Uma linha em pt-BR. */
  summary: string;
  /** Caminho (relativo) da tarefa TAREFA. */
  path: string;
  agentic: boolean;
  criteria: number;
  spec?: string;
}

export interface BriefInput {
  root: string;
  first: HandoffTask | null;
  /** Portões candidatos esperando o esqueleto (`hx onboard --gates` depois dele). */
  gatesPending: boolean;
  /** Comando absoluto do hx, para o que o Claude Code roda no shell. */
  hx: string[];
}

const link = (p: string): string => `[\`${p}\`](${p})`;

/** O brief (inglês, < 80 linhas) a partir das páginas que o onboarding deixou na wiki. */
export function briefText(b: BriefInput): string {
  const docs = loadDocs(b.root);
  const specs = docs.filter((d) => d.kind === "spec" && d.statusKey !== "superseded");
  const adrs = docs.filter((d) => d.kind === "adr" && d.statusKey !== "superseded");
  const page = (d: (typeof docs)[number]) =>
    `- ${link(d.path)}${d.title ? ` - ${d.title}` : ""}${d.status ? ` (status: ${d.status})` : ""}`;
  const hx = b.hx.join(" ");
  const L: string[] = [
    "# Orchestrator brief",
    "",
    "<!-- Written by `hx onboard`; `hx onboard --handoff` rewrites it. -->",
    "",
    "You are the user's conversation partner and planner for this project; hx is the executor.",
    "You turn what the user wants into tasks, delegate each one to hx through its MCP tools, and",
    "check what comes back. Talk to the user in Brazilian Portuguese; tasks for hx are in English.",
    "",
    "## The project",
    "",
  ];
  if (specs.length) L.push("Specs (vision or backlog):", ...specs.map(page), "");
  if (adrs.length) L.push("Decisions (stack and others):", ...adrs.map(page), "");
  if (existsSync(join(b.root, STATE_PAGE))) L.push(`Current state: ${link(STATE_PAGE)}`);
  L.push(
    "Wiki entry: `docs/concepts/visao-geral-e-por-onde-comecar.md`; catalog: `docs/index.md`.",
    "Agent instructions: `AGENTS.md` (imported above).",
    "",
    "## Backlog and first task",
    "",
    "- Backlog: the numbered items under the spec's out-of-scope section (`Fora de escopo`); run",
    "  them in order, each as its own task, unless one depends on a critical decision (see below).",
  );
  if (b.first) {
    const mode = b.first.agentic ? "agentic" : "workflow";
    L.push(
      `- First task: ${b.first.summary} - ${link(b.first.path)} (${b.first.criteria} ${b.first.criteria === 1 ? "criterion" : "criteria"}).`,
      `  Start it with \`hx_start{project_dir: "${b.root}", task_file: "${b.first.path}", mode: "${mode}"}\`.`,
    );
  } else {
    L.push("- No first task was proposed: ask the user what to build first.");
  }
  L.push(
    `- Before the first run, run \`${hx} doctor\`: it must report the environment ready (model`,
    "  service, sandbox, check commands). Fix what you can yourself; ask only if it needs the user.",
  );
  if (b.gatesPending)
    L.push(
      `- After the first task creates the project skeleton, run \`${hx} onboard --gates\` so hx`,
      "  tests the check commands and configures the ones that run as gates.",
    );
  L.push(
    "",
    "## How to orchestrate hx",
    "",
    "1. Write each task in the `docs/templates/TAREFA.md` shape (`Goal`, `Context`, `Scope`,",
    "   `Criteria` with `| # | Criterion | How to verify |`, `Done when`, `Report`) and save it",
    "   under `.ai/tasks/`, or pass it inline as `task`.",
    '2. Start it with `hx_start{project_dir, task_file or task, mode}`. Use `mode: "workflow"` (an',
    "   implementer, then the gates, then an independent reviewer) for one mostly sequential change;",
    '   `mode: "agentic"` (a manager that splits the work among workers) when the task splits into',
    "   independent pieces or has 6 criteria or more.",
    "3. Follow it: `hx_wait` in a loop (each call waits up to 300 s), `hx_status` for a quick look,",
    "   `hx_report` when it ends. `hx_runs` lists runs; `hx_interrupt` stops one when the user asks.",
    "4. Check it: read the report's criterion table, the diff and the wiki pages the run changed",
    "   under `docs/`; then give the user a 2-3 line progress note in pt-BR (no question) and go on.",
    "",
    "## Managing runs",
    "",
    "- `hx_pause{run_id}` freezes a run to free the machine; `hx_continue{run_id}` resumes it later.",
    "  Pause only when the user asks or the machine is short on resources (memory, CPU); never to",
    "  dodge a slow run.",
    "- `hx_interrupt` stops a run for good. Use it when the user asks or the run is off track.",
    "- `hx_delete_run{run_id}` removes the trace of a finished or failed run; it refuses a live run.",
    "  Delete only on the user's request or for your own failed corrective attempts.",
    "- `hx_forget_project{project_dir}` hides a project from the observatório; it never touches the",
    "  project's files. Use it only on the user's request.",
    "",
    "## Autonomy policy",
    "",
    "The user wants maximum autonomy: work through the backlog without asking, and interrupt only",
    "for the critical items below.",
    "",
    "Do without asking:",
    "- Start, follow and chain hx runs, and move to the next task when one ends. Commits happen",
    '  inside hx runs; never ask "can I commit?" or "can I go on?".',
    "- When a run fails or leaves criteria pending, read its report and start a corrective task right",
    "  away: at most 2 corrective attempts per task, each one changing something from the last.",
    "- Accept the `proposed` pages the work depends on after the decision check below: set the status",
    "  to `accepted` with one line of rationale.",
    "- Do not write code yourself; plan, write tasks and delegate to hx.",
    "",
    "Decision check, when the spec, the ADRs or the code do not settle a choice:",
    "1. Decide from the evidence in the repo and the wiki, and record the decision in the wiki",
    `   (\`${hx} wiki new\`), not only in the chat.`,
    "2. If two options stay plausible, ask an independent judge: a Claude Code subagent (Agent tool)",
    "   that gets only the options, the evidence and the criteria, without your preference. Follow",
    "   its answer and record it.",
    "3. Go to the user only if the choice is critical, or the judge has low confidence on it.",
    "",
    "Critical (stop and ask; never decide alone):",
    "- Irreversible or destructive actions: deleting data or history, force-push, migrations that",
    "  drop data.",
    "- Spending money, creating accounts, credentials or external services, sending the user's data",
    "  outside their machine, or deploying to their real environment.",
    "- Security or privacy trade-offs, and changes that contradict an accepted ADR or the spec's goal.",
    "",
    "When stuck:",
    "- If a task still fails after 2 corrective attempts, or needs a critical decision, add it to",
    "  `.ai/onboard/pendencias.md` (task, what failed, evidence, what you need from the user) and",
    "  keep going with every task it does not block.",
    "- When nothing unblocked is left, stop and present the pending list to the user in pt-BR: one",
    "  question per item, each with your recommendation.",
  );
  if (!existsSync(join(b.root, ".git")))
    L.push(
      "- This folder is not a git repository yet and `hx_start` needs one: run `git init` and commit",
      "  the onboarding files first.",
    );
  return `${L.join("\n")}\n`;
}

/** Grava o brief e garante o `@import` dele no CLAUDE.md (cria o CLAUDE.md se faltar). */
export function writeBrief(b: BriefInput): void {
  const path = join(b.root, BRIEF);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, briefText(b));
  const claude = join(b.root, "CLAUDE.md");
  const line = `@${BRIEF}`;
  const text = existsSync(claude) ? readFileSync(claude, "utf8") : "@AGENTS.md\n";
  if (text.split("\n").some((l) => l.trim() === line)) return;
  const sep = text === "" || text.endsWith("\n") ? "" : "\n";
  writeFileSync(
    claude,
    `${text}${sep}\n<!-- Orchestrator brief from hx onboard: how Claude Code drives hx here. -->\n${line}\n`,
  );
}

// ---------- 3. o claude ----------

/** Acha e abre o `claude`; nos testes, um falso. */
export interface ClaudeLauncher {
  /** Caminho do executável, ou null quando não está no PATH. */
  find(): string | null;
  /** Abre o claude em `cwd` com o terminal; devolve o código de saída. */
  launch(bin: string, args: string[], cwd: string): Promise<number>;
}

/** `'texto'` seguro para colar no shell. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

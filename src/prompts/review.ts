// Pedido ao revisor independente e leitura do veredito (.ai/PROMPTING.md, tokens de protocolo).
// O revisor responde APPROVED/REJECTED na 1ª linha; o legado APROVADO/REPROVADO segue aceito.
import { taskBlock } from "./run-context.ts";

const VERDICTS: Record<string, boolean> = {
  APPROVED: true,
  APROVADO: true,
  REJECTED: false,
  REPROVADO: false,
};

/**
 * Veredito da 1ª linha da resposta: `true` aprovado, `false` reprovado, `null` sem veredito.
 * Markdown em volta ("**REJECTED**", "# APPROVED") é limpo antes; casa pelo prefixo.
 */
export function parseVerdict(output: string): boolean | null {
  const first = (output.trim().split("\n")[0] ?? "").replace(/[*_#`>\s]/g, "").toUpperCase();
  for (const [token, approved] of Object.entries(VERDICTS)) {
    if (first.startsWith(token)) return approved;
  }
  return null;
}

const STEPS = [
  "Review steps:",
  "1. Read <task> and list what it asks for (its `Criteria` table, when it has one). Done when every requested item is on your list.",
  "2. Check each item against the diff above (it already includes new files), and read the files and tests its `How to verify` names. Done when each item is met (file:line evidence) or not met; an item with no file:line evidence is not met.",
  "3. Look for what the gates in <run_context> would not catch: behaviour removed, changes beyond the task, unhandled error paths, a criterion marked done without evidence. The gates already passed; do not rerun them. Done when each finding has a file:line.",
  "",
  "Answer format: the first line is exactly APPROVED or REJECTED, with nothing else on it. Below it, the justification in Brazilian Portuguese (the operator reads it). On REJECTED, list each problem with file:line and what must change: these notes go verbatim to the implementing agent.",
].join("\n");

/**
 * SPEC-0013 Q57.3 (A63): arquivos novos (não rastreados) que o revisor vê à parte do diff,
 * para recusar os que a tarefa não pede. Vazio quando não há arquivo novo.
 */
export function newFilesBlock(files: readonly string[]): string {
  if (files.length === 0) return "";
  return [
    "## New untracked files",
    "This change adds these files (their content is in the diff above):",
    ...files.map((f) => `- ${f}`),
    "Reject any new file the task does not need: scratch or exploratory tests, debug scripts, temporary dumps, logs. Name each one in your notes so the agent deletes it.",
  ].join("\n");
}

// Q57.3: nome de arquivo de depuração/rascunho (aviso determinístico, não reprova sozinho).
const STRAY = [
  /(^|\/)(scratch|tmp|temp|debug)([._-][^/]*)?$/i,
  /(^|\/)(tmp|temp)\//i,
  /\.(log|tmp)$/i,
];

export function isStrayFile(path: string): boolean {
  return STRAY.some((re) => re.test(path));
}

/** Mensagem ao revisor: tarefa, blocos extras (UI, guia, impacto na wiki), diff e os passos. */
export function reviewRequest(task: string, blocks: readonly (string | undefined)[]): string {
  return [taskBlock(task), ...blocks.filter((b): b is string => Boolean(b?.trim())), STEPS].join(
    "\n\n",
  );
}

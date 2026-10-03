// SPEC-0013 Q22/Q23 (e Q24): bloco de handoff com o estado do repositório.
// O agente do CORRECT e o revisor recebem `git diff --stat` e o diff com teto em vez
// de reexplorar o repositório com dezenas de `run_command`.

export type Shell = (cmd: string) => Promise<{ exitCode: number; stdout: string }>;

export const DIFF_MAX_CHARS = 12_000;
const NOTES_MAX_CHARS = 2_000;

// Contra HEAD: inclui staged e não staged; arquivos não rastreados ficam de fora.
const STAT_CMD = "git diff HEAD --stat";
const DIFF_CMD = "git diff HEAD";

export function capText(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, Math.floor((max * 2) / 3));
  const tail = text.slice(-Math.floor(max / 3));
  return `${head}\n…[truncado: ${text.length - max} chars omitidos]…\n${tail}`;
}

async function safe(sh: Shell, cmd: string): Promise<string> {
  try {
    const r = await sh(cmd);
    return r.exitCode === 0 ? r.stdout.trim() : "";
  } catch {
    return "";
  }
}

/** `--stat` + diff (com teto). Vazio quando não há diff ou o git falhou. */
export async function diffBlock(sh: Shell, maxChars = DIFF_MAX_CHARS): Promise<string> {
  const stat = await safe(sh, STAT_CMD);
  const diff = await safe(sh, DIFF_CMD);
  if (!stat && !diff) return "";
  const parts = ["## Diff atual do repositório"];
  if (stat) parts.push(`### git diff --stat\n${stat}`);
  if (diff) parts.push(`### git diff\n\`\`\`diff\n${capText(diff, maxChars)}\n\`\`\``);
  return parts.join("\n\n");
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
  if (notes) parts.push(`## Notas da execução (NOTES.md)\n${capText(notes, NOTES_MAX_CHARS)}`);
  return parts.filter(Boolean).join("\n\n");
}

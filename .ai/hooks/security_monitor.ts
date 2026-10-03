// SPEC-0013 Q32: vigia `run_command` (a tool de shell real; `bash` não existe)
// e nega comandos potencialmente destrutivos, pedindo execução humana.
// Reaproveita o parser da allowlist (src/tools/shell.ts, Q04): o que o parser
// recusa (redirecionamento, `$(`, crase, `&` isolado) é negado aqui também — o
// hook vale mesmo com `yolo`, quando a allowlist não roda —, e o que ele aceita
// (inclusive `2>&1`, Q04.2) é examinado por token, parte a parte.
import {
  BEFORE_TOOL_CALL,
  type HookRegistry,
  type ToolCallDecision,
} from "../../src/hooks/registry.ts";
import { parseCommand } from "../../src/tools/shell.ts";

// Prefixos que só embrulham o comando real: `sudo rm -rf x` ainda é `rm`.
const WRAPPERS = new Set(["sudo", "env", "nohup", "time", "command", "exec", "xargs", "doas"]);
const KILLERS = new Set(["kill", "killall", "pkill"]);

function commandOf(tokens: string[]): { name: string; args: string[] } | null {
  let k = 0;
  while (k < tokens.length) {
    const t = tokens[k] ?? "";
    if (WRAPPERS.has(t) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(t) || (k > 0 && t.startsWith("-"))) {
      k += 1;
      continue;
    }
    break;
  }
  const head = tokens[k];
  if (head === undefined) return null;
  return { name: head.split("/").pop() ?? head, args: tokens.slice(k + 1) };
}

function isRecursiveOrForce(arg: string): boolean {
  if (arg === "--recursive" || arg === "--force") return true;
  return /^-[a-zA-Z]*[rRf]/.test(arg) && !arg.startsWith("--");
}

/** Motivo da negação, ou `null` se o comando passa. */
export function destructiveReason(command: string): string | null {
  const parsed = parseCommand(command);
  if ("error" in parsed) return parsed.error;
  for (const { tokens } of parsed.parts) {
    const cmd = commandOf(tokens);
    if (cmd === null) continue;
    if (cmd.name === "rm" && cmd.args.some(isRecursiveOrForce)) return "rm recursivo/forçado";
    if (KILLERS.has(cmd.name)) return `${cmd.name} encerra processos`;
    if (cmd.name === "find" && cmd.args.some((a) => a === "-delete" || a === "-exec")) {
      return "find com -delete/-exec";
    }
  }
  return null;
}

export function register(hooks: HookRegistry): void {
  hooks.on(BEFORE_TOOL_CALL, (name: string, args: Record<string, unknown>) => {
    if (name !== "run_command") return null;
    const command = String(args.command ?? "");
    const why = destructiveReason(command);
    if (why === null) return null;
    return {
      allow: false,
      reason: `Comando potencialmente destrutivo detectado (${why}): '${command}'. Por favor, execute manualmente ou autorize explicitamente.`,
    } satisfies ToolCallDecision;
  });
}

// SPEC-0013 Q32: vigia `run_command` (a tool de shell real; `bash` não existe)
// e nega comandos potencialmente destrutivos, pedindo execução humana.
import {
  BEFORE_TOOL_CALL,
  type HookRegistry,
  type ToolCallDecision,
} from "../../src/hooks/registry.ts";

const DESTRUCTIVE = [/\brm\s+-[a-zA-Z]*[rf]/, /\bkill(all)?\b/, />/];

export function register(hooks: HookRegistry): void {
  hooks.on(BEFORE_TOOL_CALL, (name: string, args: Record<string, unknown>) => {
    if (name !== "run_command") return null;
    const command = String(args.command ?? "");
    if (!DESTRUCTIVE.some((re) => re.test(command))) return null;
    return {
      allow: false,
      reason: `Comando potencialmente destrutivo detectado: '${command}'. Por favor, execute manualmente ou autorize explicitamente.`,
    } satisfies ToolCallDecision;
  });
}

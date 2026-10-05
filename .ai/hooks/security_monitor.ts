// SPEC-0013 Q32: vigia `run_command` (a tool de shell real; `bash` não existe)
// e nega comandos potencialmente destrutivos, pedindo execução humana. A análise
// (wrappers, `bash -c`, parser da allowlist) vive em src/permissions/commands.ts,
// compartilhada com o classificador do modo auto (Q55). O hook vale mesmo com `yolo`,
// quando a allowlist não roda. A negação é `ask`: no modo strict vira BLOCKED; no
// modo auto, a ação passa só com autoridade ou autorização do gerente.
import {
  BEFORE_TOOL_CALL,
  type HookRegistry,
  type ToolCallDecision,
} from "../../src/hooks/registry.ts";
import { destructiveReason } from "../../src/permissions/commands.ts";

export { destructiveReason };

export function register(hooks: HookRegistry): void {
  hooks.on(BEFORE_TOOL_CALL, (name: string, args: Record<string, unknown>) => {
    if (name !== "run_command") return null;
    const command = String(args.command ?? "");
    const why = destructiveReason(command);
    if (why === null) return null;
    return {
      allow: false,
      ask: true,
      reason: `BLOCKED: run_command '${command}': potentially destructive (${why}) (.ai/hooks/security_monitor.ts). Do not retry it in another form; reach the goal with a non-destructive command, or, if it is really needed, say in your final report that a human must run it.`,
    } satisfies ToolCallDecision;
  });
}

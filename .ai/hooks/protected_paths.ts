// SPEC-0013 Q32: nega write_file/edit_file em caminho protegido ou fora da raiz do
// projeto. Os padrões e a normalização vivem em src/permissions/paths.ts (Q55). A
// negação é `ask`: no modo strict vira BLOCKED; no auto, passa só com
// autoridade ou autorização do gerente.
import {
  BEFORE_TOOL_CALL,
  type HookRegistry,
  type ToolCallDecision,
} from "../../src/hooks/registry.ts";
import { GUARDED_TOOLS, protectedPattern, relativeToRoot } from "../../src/permissions/paths.ts";

export { relativeToRoot };

export function register(hooks: HookRegistry, cfg?: { projectRoot?: string }): void {
  const root = cfg?.projectRoot || process.cwd();
  hooks.on(BEFORE_TOOL_CALL, (name: string, args: Record<string, unknown>) => {
    if (!GUARDED_TOOLS.has(name)) return null;

    const path = String(args.path ?? "");
    const rel = relativeToRoot(root, path);
    if (rel === null) {
      return {
        allow: false,
        ask: true,
        reason: `BLOCKED: ${name} on '${path}': the path is outside the project root (.ai/hooks/protected_paths.ts). Write only inside the project; if this change is really needed, leave the file untouched and say in your final report that a human must make it.`,
      } satisfies ToolCallDecision;
    }
    const pattern = protectedPattern(rel);
    if (pattern !== null) {
      return {
        allow: false,
        ask: true,
        reason: `BLOCKED: ${name} on '${path}': the path matches the protected pattern '${pattern}' (.ai/hooks/protected_paths.ts). Do not retry; leave the file untouched and, if this change is really needed, say in your final report that a human must make it.`,
      } satisfies ToolCallDecision;
    }
    return null;
  });
}

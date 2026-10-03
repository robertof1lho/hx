// SPEC-0013 Q32: Bun.Glob no lugar de minimatch (T1 — zero dependência de runtime).
import {
  BEFORE_TOOL_CALL,
  type HookRegistry,
  type ToolCallDecision,
} from "../../src/hooks/registry.ts";

// Configuração de caminhos protegidos
const PROTECTED_GLOBS = ["config.toml", ".env", ".env.*", "docs/adr/*", ".git/*", ".git"];

const GUARDED_TOOLS = new Set(["write_file", "edit_file"]);

const COMPILED = PROTECTED_GLOBS.map((pattern) => ({ pattern, glob: new Bun.Glob(pattern) }));

export function register(hooks: HookRegistry): void {
  hooks.on(BEFORE_TOOL_CALL, (name: string, args: Record<string, unknown>) => {
    if (!GUARDED_TOOLS.has(name)) return null;

    const path = String(args.path ?? "");
    const bare = path.replace(/^\.\//, "");
    for (const { pattern, glob } of COMPILED) {
      if (glob.match(path) || glob.match(bare)) {
        return {
          allow: false,
          reason: `'${path}' casa com o padrão protegido '${pattern}' (.ai/hooks/protected_paths.ts). Se a mudança for legítima, peça para um humano editar diretamente.`,
        } satisfies ToolCallDecision;
      }
    }
    return null;
  });
}

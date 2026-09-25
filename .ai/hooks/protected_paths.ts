import type { ToolCallDecision } from "../../src/hooks/registry.ts";
import { Minimatch } from "minimatch";

// Configuração de caminhos protegidos
const PROTECTED_GLOBS = [
  "config.toml",
  ".env",
  ".env.*",
  "docs/adr/*",
  ".git/*",
  ".git",
];

const GUARDED_TOOLS = new Set(["write_file", "edit_file"]);

export function register(hooks: any, cfg: any) {
  hooks.on("before_tool_call", (name: string, arguments_: any, ctx: any) => {
    if (!GUARDED_TOOLS.has(name)) {
      return null;
    }

    const path = String(arguments_?.path ?? "");
    for (const pattern of PROTECTED_GLOBS) {
      const mm = new Minimatch(pattern);
      if (mm.match(path) || mm.match(path.replace(/^\.\//, ""))) {
        return {
          allow: false,
          reason: `'${path}' casa com o padrão protegido '${pattern}' (.ai/hooks/protected_paths.ts). Se a mudança for legítima, peça para um humano editar diretamente.`,
        } satisfies ToolCallDecision;
      }
    }
    return null;
  });
}

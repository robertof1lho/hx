// SPEC-0013 Q32: Bun.Glob no lugar de minimatch (T1 — zero dependência de runtime).
// O caminho é normalizado ANTES de casar: resolvido contra a raiz do projeto,
// com realpath do maior ancestral existente (symlink para `.git` não contorna),
// e o casamento é feito sobre o caminho relativo à raiz. Caminho que sai da raiz
// (absoluto de fora ou `../`) é negado.
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import {
  BEFORE_TOOL_CALL,
  type HookRegistry,
  type ToolCallDecision,
} from "../../src/hooks/registry.ts";

// Configuração de caminhos protegidos (relativos à raiz do projeto).
const PROTECTED_GLOBS = [
  "config.toml",
  "**/.env*",
  "docs/adr/**",
  ".git",
  ".git/**",
  ".ai/hooks",
  ".ai/hooks/**",
  // Trilha S2: configuração de política (ex.: workers.toml — modelos, jail, limites).
  ".ai/*.toml",
];

const GUARDED_TOOLS = new Set(["write_file", "edit_file"]);

const COMPILED = PROTECTED_GLOBS.map((pattern) => ({ pattern, glob: new Bun.Glob(pattern) }));

/** realpath do maior ancestral existente + o resto do caminho. */
function realish(abs: string): string {
  let head = abs;
  const tail: string[] = [];
  while (!existsSync(head)) {
    const up = dirname(head);
    if (up === head) return abs;
    tail.unshift(head.slice(up.length + (up.endsWith(sep) ? 0 : 1)));
    head = up;
  }
  try {
    return resolve(realpathSync(head), ...tail);
  } catch {
    return abs;
  }
}

/** Caminho relativo à raiz (com `/`), ou `null` se sai da raiz. */
export function relativeToRoot(root: string, path: string): string | null {
  const realRoot = realish(resolve(root));
  const abs = realish(resolve(realRoot, path));
  const rel = relative(realRoot, abs);
  if (rel === "") return ".";
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

export function register(hooks: HookRegistry, cfg?: { projectRoot?: string }): void {
  const root = cfg?.projectRoot || process.cwd();
  hooks.on(BEFORE_TOOL_CALL, (name: string, args: Record<string, unknown>) => {
    if (!GUARDED_TOOLS.has(name)) return null;

    const path = String(args.path ?? "");
    const rel = relativeToRoot(root, path);
    if (rel === null) {
      return {
        allow: false,
        reason: `BLOCKED: ${name} on '${path}': the path is outside the project root (.ai/hooks/protected_paths.ts). Write only inside the project; if this change is really needed, leave the file untouched and say in your final report that a human must make it.`,
      } satisfies ToolCallDecision;
    }
    for (const { pattern, glob } of COMPILED) {
      if (glob.match(rel)) {
        return {
          allow: false,
          reason: `BLOCKED: ${name} on '${path}': the path matches the protected pattern '${pattern}' (.ai/hooks/protected_paths.ts). Do not retry; leave the file untouched and, if this change is really needed, say in your final report that a human must make it.`,
        } satisfies ToolCallDecision;
      }
    }
    return null;
  });
}

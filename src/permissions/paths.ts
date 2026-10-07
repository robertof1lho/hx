// SPEC-0013 Q32/Q55: caminhos protegidos do projeto, compartilhados pelo hook
// `.ai/hooks/protected_paths.ts` (modo strict: nega) e pelo classificador do modo auto
// (exige autoridade ou autorização). Bun.Glob no lugar de minimatch (T1). O caminho é
// normalizado ANTES de casar: resolvido contra a raiz, com realpath do maior ancestral existente (symlink para
// `.git` não contorna), e casado relativo à raiz. Caminho que sai da raiz → `null`.
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

// Configuração de caminhos protegidos (relativos à raiz do projeto).
export const PROTECTED_GLOBS = [
  "config.toml",
  "**/.env*",
  "docs/adr/**",
  ".git",
  ".git/**",
  ".ai/hooks",
  ".ai/hooks/**",
  // Trilha S2: configuração de política (ex.: workers.toml — modelos, jail, limites).
  ".ai/*.toml",
  // A mesma política em `.hx/` (hx init; este repo desde 2026-10-06) e a release fixada dos
  // perfis e skills padrão: o agente não reescreve a própria config nem os próprios prompts.
  ".hx/*.toml",
  ".hx/lib/**",
];

export const GUARDED_TOOLS = new Set(["write_file", "edit_file"]);

const COMPILED = PROTECTED_GLOBS.map((pattern) => ({ pattern, glob: new Bun.Glob(pattern) }));

/** Padrão protegido que casa com o caminho relativo `rel`, ou `null`. */
export function protectedPattern(rel: string): string | null {
  return COMPILED.find(({ glob }) => glob.match(rel))?.pattern ?? null;
}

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

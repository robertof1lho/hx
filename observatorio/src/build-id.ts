// Identidade do build que serve a API (`GET /api/version`): a TUI compara com a do hx que a lançou
// (`HX_OBSERVATORIO_BUILD`) e troca uma API de outro build que ficou escutando na porta
// (tui/stale.go). No binário do hx, quem passa a identidade é `hx observatorio serve` (BUILD_INFO
// do build); do checkout, é a versão do package.json da raiz do hx mais o commit do git.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface BuildId {
  version: string;
  commit: string;
}

/** `<versão>+<commit>`: o formato de `HX_OBSERVATORIO_BUILD`. */
export function buildString(b: BuildId): string {
  return `${b.version}+${b.commit}`;
}

/** Commit curto do HEAD em `root`, ou `null` fora de um repositório git. */
export type GitHead = (root: string) => string | null;

const realGitHead: GitHead = (root) => {
  try {
    const r = spawnSync("git", ["-C", root, "rev-parse", "--short", "HEAD"], { encoding: "utf8" });
    const out = r.status === 0 ? r.stdout.trim() : "";
    return out === "" ? null : out;
  } catch {
    return null;
  }
};

/** Identidade de um checkout do hx em `hxRoot`: versão do package.json, commit do git (ou "dev"). */
export function checkoutBuild(hxRoot: string, gitHead: GitHead = realGitHead): BuildId {
  let version = "dev";
  try {
    const pkg: unknown = JSON.parse(readFileSync(join(hxRoot, "package.json"), "utf8"));
    if (typeof pkg === "object" && pkg !== null && "version" in pkg && typeof pkg.version === "string") {
      version = pkg.version;
    }
  } catch {
    // sem package.json legível: "dev"
  }
  return { version, commit: gitHead(hxRoot) ?? "dev" };
}

/** Raiz do hx deste fonte (`observatorio/src/` → dois níveis acima). */
export const HX_ROOT_FROM_SOURCE = join(import.meta.dir, "..", "..");

// `bun src/build-id.ts`: imprime a identidade do checkout (usado por `bun run tui`).
if (import.meta.main) console.log(buildString(checkoutBuild(HX_ROOT_FROM_SOURCE)));

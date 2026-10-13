// Onde o hx acha o `ai-jail`: o PATH primeiro (instalação do operador) e, sem ele, a cópia que o
// `hx setup --sandbox` baixa para `$HX_HOME/bin/ai-jail`. Essa cópia é chamada pelo caminho
// absoluto: o PATH global nunca é editado.
import { constants, accessSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** `$HX_HOME/bin` (padrão `~/.hx/bin`): binários que o próprio hx instala. */
export function hxBinDir(): string {
  return join(process.env.HX_HOME || join(homedir(), ".hx"), "bin");
}

/** `$HX_HOME/bin/ai-jail` quando existe e é executável; senão null. */
export function homeAiJail(): string | null {
  const path = join(hxBinDir(), "ai-jail");
  try {
    if (!statSync(path).isFile()) return null;
    accessSync(path, constants.X_OK);
    return path;
  } catch {
    return null;
  }
}

/**
 * Comando do ai-jail para o spawn: `"ai-jail"` quando está no PATH (como sempre foi), o caminho
 * absoluto da cópia em `$HX_HOME/bin` quando só ela existe, null quando nenhum.
 */
export function aiJailCommand(path: string = process.env.PATH ?? ""): string | null {
  if (Bun.which("ai-jail", { PATH: path }) !== null) return "ai-jail";
  return homeAiJail();
}

/** Caminho executável do ai-jail (PATH, depois `$HX_HOME/bin`), para `--version`; null se ausente. */
export function aiJailPath(path: string = process.env.PATH ?? ""): string | null {
  return Bun.which("ai-jail", { PATH: path }) ?? homeAiJail();
}

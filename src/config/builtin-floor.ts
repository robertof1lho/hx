// decisão: ADR-0026 (piso embutido de perfis e skills)
// Piso embutido de perfis e skills (Q63): os perfis padrão (manager, implementer, reader,
// researcher, reviewer) e as skills padrão existem em todo projeto, mesmo sem `hx init` e
// com um `.hx/lib` de release antiga. No código-fonte o piso é o `.ai/` do checkout; no
// binário, `scripts/build.mjs` gera `src/_builtin-assets.ts` com os mesmos arquivos e eles
// são gravados uma vez em `$HX_HOME/builtin/<hash>/` (as skills precisam de arquivo real:
// `skill_open` e `read_file` leem os anexos pelo caminho).
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export interface FloorDirs {
  agents: string;
  skills: string;
}

/** Caminho relativo (`agents/x.md`, `skills/y/SKILL.md`) → conteúdo. */
export type BuiltinAssets = Record<string, string>;

let embedded: { files: BuiltinAssets; hash: string } | null = null;
try {
  // @ts-ignore - arquivo gerado em build (scripts/build.mjs); ausente no código-fonte
  const m = await import("../_builtin-assets.ts");
  if (m.BUILTIN_ASSETS && m.BUILTIN_HASH)
    embedded = { files: m.BUILTIN_ASSETS, hash: m.BUILTIN_HASH };
} catch {
  // desenvolvimento: o piso vem do checkout
}

/** Raiz do checkout do hx quando roda do código-fonte (no binário compilado não existe). */
export const HX_SOURCE_ROOT = resolve(import.meta.dir, "../..");

const COMPLETE = ".complete";

/**
 * Grava os arquivos embutidos em `<home>/builtin/<hash>/` uma vez por versão. Escreve num
 * diretório temporário e renomeia: dois processos ao mesmo tempo não deixam piso pela metade.
 */
export function materializeBuiltin(home: string, files: BuiltinAssets, hash: string): FloorDirs {
  const dir = join(home, "builtin", hash);
  const dirs = { agents: join(dir, "agents"), skills: join(dir, "skills") };
  if (existsSync(join(dir, COMPLETE))) return dirs;
  const tmp = `${dir}.tmp-${process.pid}-${Date.now()}`;
  for (const [rel, body] of Object.entries(files)) {
    if (rel.startsWith("/") || rel.split("/").includes("..")) continue;
    const path = join(tmp, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body, "utf8");
  }
  writeFileSync(join(tmp, COMPLETE), `${hash}\n`, "utf8");
  try {
    renameSync(tmp, dir);
  } catch {
    // outro processo chegou antes (destino já existe): vale o dele
    rmSync(tmp, { recursive: true, force: true });
  }
  return dirs;
}

/**
 * O piso embutido para um projeto, ou null. `HX_VANILLA_DIR` (com `agents/` e `skills/`)
 * sobrepõe; vazio desliga (o preload dos testes isola a suíte assim). No próprio repo do hx
 * o checkout já entra como `.ai/` do projeto, então não há piso a somar.
 */
export function builtinFloor(projectRoot: string, home: string): FloorDirs | null {
  const override = process.env.HX_VANILLA_DIR;
  if (override === "") return null;
  if (override) return { agents: join(override, "agents"), skills: join(override, "skills") };
  if (resolve(projectRoot) === HX_SOURCE_ROOT) return null;
  const checkout = {
    agents: join(HX_SOURCE_ROOT, ".ai", "agents"),
    skills: join(HX_SOURCE_ROOT, ".ai", "skills"),
  };
  if (existsSync(checkout.agents)) return checkout;
  return embedded ? materializeBuiltin(home, embedded.files, embedded.hash) : null;
}

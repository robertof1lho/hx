// paridade: reference/harness/hooks/loader.py
// Hooks são módulos .ts descobertos em `.ai/hooks/*.ts`, cada um expondo
// `export function register(hooks, cfg)`. Diferente de skills/agentes (dados,
// texto inerte), um hook É CÓDIGO — roda com o privilégio do processo Bun.
// `[hooks].enabled = false` desliga o carregamento inteiro.
import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Config } from "../config.ts";
import { HookRegistry } from "./registry.ts";

export async function loadHooks(dir: string, cfg: Config, enabled = true): Promise<HookRegistry> {
  const registry = new HookRegistry();
  if (!enabled) return registry;
  let isDir = false;
  try {
    isDir = statSync(dir).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) return registry;
  const rels = [...new Bun.Glob("*.ts").scanSync(dir)].sort();
  for (const rel of rels) {
    if (basename(rel).startsWith("_")) continue;
    const path = join(dir, rel);
    if (!existsSync(path)) continue;
    const mod = (await import(pathToFileURL(path).href)) as {
      register?: (h: HookRegistry, c: Config) => void;
    };
    if (typeof mod.register === "function") mod.register(registry, cfg);
  }
  return registry;
}

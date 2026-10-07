// paridade: reference/harness/hooks/loader.py
// Hooks são módulos .ts descobertos em `.ai/hooks/*.ts`, cada um expondo
// `export function register(hooks, cfg)`. Diferente de skills/agentes (dados,
// texto inerte), um hook É CÓDIGO — roda com o privilégio do processo Bun.
// `[hooks].enabled = false` desliga o carregamento inteiro.
import { existsSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Config } from "../config/index.ts";
import { type FilterFn, type GateFn, type HookOptions, HookRegistry } from "./registry.ts";

/** Q19.3: `failOpen` só é aceito se o módulo declarar `export const failOpen = true`. */
function scopedRegistry(registry: HookRegistry, failOpenDeclared: boolean): HookRegistry {
  return new Proxy(registry, {
    get(target, prop, receiver) {
      if (prop === "on") {
        return (event: string, fn: FilterFn | GateFn, opts: HookOptions = {}) =>
          target.on(event, fn, { ...opts, failOpen: failOpenDeclared && opts.failOpen === true });
      }
      const v: unknown = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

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
      failOpen?: unknown;
    };
    if (typeof mod.register === "function") {
      mod.register(scopedRegistry(registry, mod.failOpen === true), cfg);
    }
  }
  return registry;
}

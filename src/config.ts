// Configuração do observatório (observatorio.toml). Só leitura.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { VmConfig, VmProjectConfig } from "./vms/types.ts";

export interface ProjectConfig {
  name: string;
  root: string;
}

export interface Config {
  port: number;
  projects: ProjectConfig[];
  // VMs observadas por ssh; ausente = nenhuma.
  vms?: VmConfig[];
  // Presente só quando o arquivo existe mas não pôde ser lido.
  warnings?: string[];
}

export const DEFAULT_PORT = 4317;

export function defaultConfig(): Config {
  return { port: DEFAULT_PORT, projects: [] };
}

// Raízes relativas são resolvidas a partir da pasta do arquivo de configuração.
export function loadConfig(path: string): Config {
  if (!existsSync(path)) return defaultConfig();
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(readFileSync(path, "utf8"));
  } catch {
    // Arquivo malformado não derruba o observatório: padrão + aviso.
    return { ...defaultConfig(), warnings: [`configuração ilegível ou malformada: ${path}`] };
  }
  const table = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};

  const port = typeof table.port === "number" && Number.isInteger(table.port) ? table.port : DEFAULT_PORT;

  const projects: ProjectConfig[] = [];
  if (Array.isArray(table.projects)) {
    for (const item of table.projects as unknown[]) {
      if (typeof item !== "object" || item === null) continue;
      const entry = item as Record<string, unknown>;
      if (typeof entry.name !== "string" || typeof entry.root !== "string") continue;
      projects.push({ name: entry.name, root: resolve(dirname(path), entry.root) });
    }
  }
  const warnings: string[] = [];
  const vms = parseVms(table.vms, warnings);
  const config: Config = { port, projects };
  // `vms` só aparece quando há VMs: ausente = lista vazia (consumidores usam `config.vms ?? []`).
  if (vms.length > 0) config.vms = vms;
  if (warnings.length > 0) config.warnings = warnings;
  return config;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v : undefined;
}

// `[[vms]]` com `[[vms.projects]]`. Entradas malformadas viram aviso e são ignoradas.
function parseVms(raw: unknown, warnings: string[]): VmConfig[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    warnings.push("[[vms]] malformado: esperava uma lista de tabelas");
    return [];
  }
  const vms: VmConfig[] = [];
  raw.forEach((item: unknown, i: number) => {
    const entry = typeof item === "object" && item !== null ? (item as Record<string, unknown>) : {};
    const name = str(entry.name);
    const ssh = str(entry.ssh);
    if (name === undefined || ssh === undefined) {
      warnings.push(`vms[${i}] ignorada: faltam name e/ou ssh`);
      return;
    }
    const projects: VmProjectConfig[] = [];
    const rawProjects = entry.projects;
    if (rawProjects !== undefined && !Array.isArray(rawProjects)) {
      warnings.push(`vms[${name}].projects malformado: ignorado`);
    } else {
      (rawProjects as unknown[] | undefined)?.forEach((p: unknown, j: number) => {
        const pe = typeof p === "object" && p !== null ? (p as Record<string, unknown>) : {};
        const pname = str(pe.name);
        const service = str(pe.service);
        if (pname === undefined || service === undefined) {
          warnings.push(`vms[${name}].projects[${j}] ignorado: faltam name e/ou service`);
          return;
        }
        const project: VmProjectConfig = { name: pname, service };
        const dir = str(pe.dir);
        const health = str(pe.health);
        if (dir !== undefined) project.dir = dir;
        if (health !== undefined) project.health = health;
        projects.push(project);
      });
    }
    vms.push({ name, ssh, projects });
  });
  return vms;
}

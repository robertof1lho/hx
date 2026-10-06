// Configuração do observatório (observatorio.toml). Só leitura.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export interface ProjectConfig {
  name: string;
  root: string;
}

export interface Config {
  port: number;
  projects: ProjectConfig[];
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
  return { port, projects };
}

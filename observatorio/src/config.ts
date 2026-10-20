// Configuração do observatório (observatorio.toml). Só leitura.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ProxyConfig } from "./proxy/types.ts";
import { DEFAULT_LOCAL_HEALTH, DEFAULT_LOCAL_UNITS, LOCAL_UNIT_RE, type LocalConfig, type LocalUnitConfig } from "./vms/local.ts";
import type { VmConfig, VmProjectConfig } from "./vms/types.ts";

export interface ProjectConfig {
  name: string;
  root: string;
}

export interface SessionsConfig {
  claude_projects_dir?: string;
  active_window_s?: number;
  include_claude?: boolean;
}

export interface HxConfig {
  root: string;
}

export const DEFAULT_USD_DIA = 20;

export interface AlertasConfig {
  /** Limite de gasto diário (USD) acima do qual o alerta `gasto_dia` dispara. */
  usdDia: number;
}

/** `[gastos]`: o resumo dos gastos por um modelo barato (ADR-0040 do hx). */
export interface GastosConfig {
  modelo?: string;
  /** Reservas do modelo; ausente = a cadeia `[fallback_models]` do hx para o modelo. */
  fallback?: string[];
  limiarUsd?: number;
  orcamentoTokens?: number;
  janela?: number;
  /** Ausentes = `[llm] base_url` / `api_key_env` do `.hx/config.toml` da raiz do hx. */
  baseUrl?: string;
  apiKeyEnv?: string;
}

/** `[otel] port`: o receptor OTLP/HTTP-JSON local do Claude Code (ADR-0040 do hx). */
export interface OtelConfig {
  port: number;
}

export const DEFAULT_OTEL_PORT = 4318;

export interface Config {
  port: number;
  // `[otel]`; ausente = porta padrão.
  otel?: OtelConfig;
  // `[gastos]`; só presente quando a tabela existe.
  gastos?: GastosConfig;
  projects: ProjectConfig[];
  // VMs observadas por ssh; ausente = nenhuma.
  vms?: VmConfig[];
  // CLIProxy observados; ausente = nenhum.
  proxies?: ProxyConfig[];
  // `[sessions]`; só presente quando a tabela existe no arquivo.
  sessions?: SessionsConfig;
  // `[local]`: serviços desta máquina (systemd --user); ausente = os padrões (`resolveLocal`).
  local?: LocalConfig;
  // `[hx] root`: raiz do repositório hx (baselines em `<root>/evals/baselines/`, ou `<root>/docs/evals/` nas versões antigas); só presente quando válido.
  hx?: HxConfig;
  // `[alertas]`; só presente quando a tabela existe no arquivo.
  alertas?: AlertasConfig;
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
  const proxies = parseProxies(table.proxies, warnings);
  const sessions = parseSessions(table.sessions, warnings);
  const hx = parseHx(table.hx, dirname(path), warnings);
  const config: Config = { port, projects };
  if (hx !== undefined) config.hx = hx;
  // `sessions` só aparece quando a tabela existe; ausente = padrões (`resolveSessions`).
  if (table.sessions !== undefined) config.sessions = sessions;
  // `vms` só aparece quando há VMs: ausente = lista vazia (consumidores usam `config.vms ?? []`).
  if (table.alertas !== undefined) config.alertas = parseAlertas(table.alertas, warnings);
  if (table.gastos !== undefined) config.gastos = parseGastos(table.gastos, warnings);
  if (table.otel !== undefined) config.otel = parseOtel(table.otel, warnings);
  if (table.local !== undefined) config.local = parseLocal(table.local, dirname(path), warnings);
  if (vms.length > 0) config.vms = vms;
  if (proxies.length > 0) config.proxies = proxies;
  if (warnings.length > 0) config.warnings = warnings;
  return config;
}

// `[alertas]`: `usd_dia` inválido vira aviso e o padrão (20) é aplicado.
function parseAlertas(raw: unknown, warnings: string[]): AlertasConfig {
  const out: AlertasConfig = { usdDia: DEFAULT_USD_DIA };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    warnings.push("[alertas] malformado: esperava uma tabela; padrões aplicados");
    return out;
  }
  const v = (raw as Record<string, unknown>).usd_dia;
  if (v === undefined) return out;
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) out.usdDia = v;
  else warnings.push(`alertas.usd_dia malformado: padrão ${DEFAULT_USD_DIA} aplicado`);
  return out;
}

// `[otel]`: porta inválida vira aviso e o padrão (4318) vale.
function parseOtel(raw: unknown, warnings: string[]): OtelConfig {
  const out: OtelConfig = { port: DEFAULT_OTEL_PORT };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    warnings.push("[otel] malformado: esperava uma tabela; padrões aplicados");
    return out;
  }
  const v = (raw as Record<string, unknown>).port;
  if (v === undefined) return out;
  if (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 65535) out.port = v;
  else warnings.push(`otel.port malformado: padrão ${DEFAULT_OTEL_PORT} aplicado`);
  return out;
}

// `[gastos]`: campo malformado vira aviso e o padrão vale.
function parseGastos(raw: unknown, warnings: string[]): GastosConfig {
  const out: GastosConfig = {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    warnings.push("[gastos] malformado: esperava uma tabela; padrões aplicados");
    return out;
  }
  const t = raw as Record<string, unknown>;
  const s = (k: string): string | undefined => {
    if (t[k] === undefined) return undefined;
    const v = str(t[k]);
    if (v === undefined) warnings.push(`gastos.${k} malformado: padrão aplicado`);
    return v;
  };
  const n = (k: string, min: number): number | undefined => {
    const v = t[k];
    if (v === undefined) return undefined;
    if (typeof v === "number" && Number.isFinite(v) && v >= min) return v;
    warnings.push(`gastos.${k} malformado: padrão aplicado`);
    return undefined;
  };
  const modelo = s("modelo");
  if (modelo !== undefined) out.modelo = modelo;
  const baseUrl = s("base_url");
  if (baseUrl !== undefined) out.baseUrl = baseUrl;
  const apiKeyEnv = s("api_key_env");
  if (apiKeyEnv !== undefined) out.apiKeyEnv = apiKeyEnv;
  if (t.fallback !== undefined) {
    if (Array.isArray(t.fallback) && t.fallback.every((x) => typeof x === "string")) out.fallback = t.fallback as string[];
    else warnings.push("gastos.fallback malformado: padrão aplicado");
  }
  const limiar = n("limiar_usd", 0);
  if (limiar !== undefined) out.limiarUsd = limiar;
  const orc = n("orcamento_tokens", 200);
  if (orc !== undefined) out.orcamentoTokens = orc;
  const janela = n("janela_resumos", 0);
  if (janela !== undefined) out.janela = Math.floor(janela);
  return out;
}

export const DEFAULT_ACTIVE_WINDOW_S = 300;

// `[sessions]`: valores malformados viram aviso e o padrão é aplicado.
function parseSessions(raw: unknown, warnings: string[]): SessionsConfig {
  const out: SessionsConfig = {};
  if (raw === undefined) return out;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    warnings.push("[sessions] malformado: esperava uma tabela; padrões aplicados");
    return out;
  }
  const t = raw as Record<string, unknown>;
  if (t.claude_projects_dir !== undefined) {
    const dir = str(t.claude_projects_dir);
    if (dir === undefined) warnings.push("sessions.claude_projects_dir malformado: padrão aplicado");
    else out.claude_projects_dir = dir;
  }
  if (t.active_window_s !== undefined) {
    if (typeof t.active_window_s === "number" && Number.isFinite(t.active_window_s) && t.active_window_s > 0) {
      out.active_window_s = t.active_window_s;
    } else {
      warnings.push(`sessions.active_window_s malformado: padrão ${DEFAULT_ACTIVE_WINDOW_S} aplicado`);
    }
  }
  if (t.include_claude !== undefined) {
    if (typeof t.include_claude === "boolean") out.include_claude = t.include_claude;
    else warnings.push("sessions.include_claude malformado: padrão true aplicado");
  }
  return out;
}

/** Valores efetivos de `[sessions]`; o diretório padrão sai de `os.homedir()` em tempo de execução. */
export function resolveSessions(config: Config): {
  claudeProjectsDir: string;
  activeWindowS: number;
  includeClaude: boolean;
} {
  const s = config.sessions ?? {};
  return {
    claudeProjectsDir: s.claude_projects_dir ?? join(homedir(), ".claude", "projects"),
    activeWindowS: s.active_window_s ?? DEFAULT_ACTIVE_WINDOW_S,
    includeClaude: s.include_claude ?? true,
  };
}

// `~` e `~/x` viram o diretório do usuário (os.homedir()).
function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return p;
}

// `[hx] root`: relativo à pasta do toml; `~` expandido. Malformado vira aviso e o padrão vale.
function parseHx(raw: unknown, baseDir: string, warnings: string[]): HxConfig | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    warnings.push("[hx] malformado: esperava uma tabela; padrão aplicado");
    return undefined;
  }
  const root = (raw as Record<string, unknown>).root;
  if (root === undefined) return undefined;
  const r = str(root);
  if (r === undefined) {
    warnings.push("hx.root malformado: padrão aplicado");
    return undefined;
  }
  return { root: resolve(baseDir, expandHome(r)) };
}

/**
 * Raiz padrão do hx: o repositório que contém o observatório (pai de `observatorio/`), resolvido
 * pela localização deste módulo (`observatorio/src/config.ts`), não por um caminho fixo da máquina.
 */
export const DEFAULT_HX_ROOT = resolve(import.meta.dir, "..", "..");

/**
 * Raiz efetiva do hx; sem `[hx] root` vale `DEFAULT_HX_ROOT`.
 * Os baselines moraram em `docs/evals/` e passaram para `evals/baselines/` (limpeza de 2026-10-06:
 * dado de eval fora da wiki); vale a pasta nova quando existe, a antiga como reserva.
 */
export function resolveHx(config: Config): { root: string; evalsDir: string } {
  const root = config.hx?.root ?? DEFAULT_HX_ROOT;
  const novo = join(root, "evals", "baselines");
  return { root, evalsDir: existsSync(novo) ? novo : join(root, "docs", "evals") };
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v : undefined;
}

// `[[proxies]]`: `journal = "user:cliproxy"` ou `"system:cliproxy"` (sem prefixo = system).
// Entradas malformadas viram aviso e são ignoradas. O valor da chave nunca passa pelo arquivo:
// só o nome da variável (`key_env`).
function parseProxies(raw: unknown, warnings: string[]): ProxyConfig[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    warnings.push("[[proxies]] malformado: esperava uma lista de tabelas");
    return [];
  }
  const out: ProxyConfig[] = [];
  raw.forEach((item: unknown, i: number) => {
    const entry = typeof item === "object" && item !== null ? (item as Record<string, unknown>) : {};
    const name = str(entry.name);
    const url = str(entry.url);
    const vm = str(entry.vm);
    const journalRaw = str(entry.journal);
    if (name === undefined || (url === undefined && vm === undefined) || journalRaw === undefined) {
      warnings.push(`proxies[${i}] ignorado: faltam name, journal e url ou vm`);
      return;
    }
    const m = /^(?:(user|system):)?([A-Za-z0-9@._-]+)$/.exec(journalRaw);
    if (m === null || m[2] === undefined) {
      warnings.push(`proxies[${name}].journal inválido: use "user:<unidade>" ou "system:<unidade>"`);
      return;
    }
    const proxy: ProxyConfig = {
      name,
      journal: { scope: m[1] === "user" ? "user" : "system", unit: m[2] },
      usageQueue: entry.usage_queue === true,
    };
    if (url !== undefined) proxy.url = url;
    if (vm !== undefined) proxy.vm = vm;
    const keyEnv = str(entry.key_env);
    if (keyEnv !== undefined) proxy.keyEnv = keyEnv;
    // Shim do hx e auth-dir: ausentes valem só para o proxy local (padrões no hub).
    const shimUrl = str(entry.shim_url);
    if (shimUrl !== undefined) proxy.shimUrl = shimUrl;
    const authDir = str(entry.auth_dir);
    if (authDir !== undefined) proxy.authDir = authDir;
    out.push(proxy);
  });
  return out;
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

/** `[local]` efetivo: sem a tabela valem as unidades e sondas padrão. */
export function resolveLocal(config: Config): LocalConfig {
  return config.local ?? parseLocal({}, ".", []);
}

// `[local]`: `units = ["cliproxy.service", …]`, `[local.health] "x.service" = "http://…"` (sobrepõe
// as sondas padrão; "" desliga) e `ai_memory_dir`. Entrada malformada vira aviso; o padrão vale.
function parseLocal(raw: unknown, baseDir: string, warnings: string[]): LocalConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    warnings.push("[local] malformado: esperava uma tabela; padrões aplicados");
    raw = {};
  }
  const t = raw as Record<string, unknown>;
  let nomes = DEFAULT_LOCAL_UNITS;
  if (t.units !== undefined) {
    if (Array.isArray(t.units) && t.units.every((u) => typeof u === "string")) {
      nomes = (t.units as string[]).filter((u) => {
        const ok = LOCAL_UNIT_RE.test(u);
        if (!ok) warnings.push(`local.units: unidade inválida ignorada: ${u}`);
        return ok;
      });
    } else {
      warnings.push("local.units malformado: padrão aplicado");
    }
  }
  const health: Record<string, string> = { ...DEFAULT_LOCAL_HEALTH };
  if (t.health !== undefined) {
    if (typeof t.health === "object" && t.health !== null && !Array.isArray(t.health)) {
      for (const [k, v] of Object.entries(t.health as Record<string, unknown>)) {
        if (typeof v === "string") health[k] = v;
        else warnings.push(`local.health.${k} malformado: ignorado`);
      }
    } else {
      warnings.push("local.health malformado: padrão aplicado");
    }
  }
  const units: LocalUnitConfig[] = nomes.map((unit) => {
    const h = health[unit];
    return h === undefined || h.trim() === "" ? { unit } : { unit, health: h };
  });
  const out: LocalConfig = { units };
  if (t.ai_memory_dir !== undefined) {
    const d = str(t.ai_memory_dir);
    if (d === undefined) warnings.push("local.ai_memory_dir malformado: padrão aplicado");
    else out.aiMemoryDir = resolve(baseDir, expandHome(d));
  }
  return out;
}

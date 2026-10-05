import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { NETWORK_TOOLS, type NetworkAccess, parseNetworkAccess } from "../subagents/profiles.ts";
import { VANILLA_WORKER_PROFILES } from "./profiles.ts";

interface RawWorkerPolicy {
  base?: string;
  agent?: string;
  enabled?: boolean;
  read_paths?: string[];
  write_paths?: string[];
  tools?: string[];
  allow_commands?: string[];
  skills?: string[];
  /** `"none"`/`"open"` (rede do worker, NET) ou lista de hosts (allowlist do shell, Q38). */
  network?: string[] | string;
  mounts?: string[];
  env_allowlist?: string[];
  max_iterations?: number;
  max_retries?: number;
  budget?: Record<string, number>;
  jail?: boolean;
}

interface RawWorkersConfig {
  workers?: Record<string, RawWorkerPolicy>;
}

export interface WorkerPolicy {
  name: string;
  base: string;
  /** Perfil de agente (`.ai/agents/<agent>.md`: prompt e eager_skills) que o worker usa.
   *  Default: o perfil com o nome do worker, depois o do `base`. SPEC-0013 Q44. */
  agent?: string;
  enabled: boolean;
  readPaths: string[];
  writePaths: string[];
  tools: string[];
  allowCommands: string[];
  skills: string[];
  /** Allowlist de hosts do shell do worker (Q38, gateway SOCKS). */
  network: string[];
  /** Rede do worker (NET): `open` = web_fetch/web_search, no processo do hx. Padrão `none`. */
  networkAccess: NetworkAccess;
  mounts: string[];
  envAllowlist: string[];
  maxIterations: number;
  maxRetries: number;
  budget: Record<string, number>;
  /**
   * `false`: o worker roda sem ai-jail (só as ferramentas de arquivo no processo do hx, com a
   * política em código, sem imposição de kernel). Só vale sem `run_command`. Ausente = jail
   * obrigatório (F31): sem o binário o worker falha com "jail indisponível".
   */
  jail?: boolean;
}

function assertSubset(name: string, values: string[], allowed: string[]): void {
  for (const value of values) {
    if (!allowed.includes(value))
      throw new Error(`${name} contém capacidade não permitida: ${value}`);
  }
}

function assertPaths(name: string, paths: string[], allowed: boolean): void {
  if (!allowed && paths.length > 0) throw new Error(`${name} não é permitido pelo perfil vanilla`);
  for (const path of paths) {
    if (path.startsWith("/")) throw new Error(`${name} contém path absoluto: ${path}`);
    if (path.split("/").includes(".."))
      throw new Error(`${name} contém path que escapa do projeto: ${path}`);
  }
}

function policyFromRaw(name: string, raw: RawWorkerPolicy): WorkerPolicy {
  const base = raw.base ?? name;
  const vanilla = VANILLA_WORKER_PROFILES[base];
  if (!vanilla) throw new Error(`perfil vanilla desconhecido: ${base}`);

  const readPaths = raw.read_paths ?? [];
  const writePaths = raw.write_paths ?? [];
  const tools = raw.tools ?? [];
  const allowCommands = raw.allow_commands ?? [];
  const skills = raw.skills ?? [];
  // `network` em string é a rede do worker (none/open); em lista, a allowlist do shell (Q38).
  const network = Array.isArray(raw.network) ? raw.network : [];
  const networkAccess = Array.isArray(raw.network)
    ? "none"
    : parseNetworkAccess(raw.network, `worker ${name}`);
  const mounts = raw.mounts ?? [];
  const envAllowlist = raw.env_allowlist ?? [];
  const maxIterations = raw.max_iterations ?? vanilla.capabilities.maxIterations;
  const maxRetries = raw.max_retries ?? 0;

  assertPaths("read_paths", readPaths, vanilla.capabilities.allowReadPaths);
  assertPaths("write_paths", writePaths, vanilla.capabilities.allowWritePaths);
  assertSubset("tools", tools, vanilla.capabilities.tools);
  assertSubset("allow_commands", allowCommands, vanilla.capabilities.allowCommands);
  assertSubset("skills", skills, vanilla.capabilities.skills);
  assertSubset("network", network, vanilla.capabilities.network);
  if (networkAccess === "open" && vanilla.capabilities.networkAccess !== "open") {
    throw new Error(`network = "open" amplia o perfil vanilla ${base} (sem rede)`);
  }
  const web = tools.filter((t) => NETWORK_TOOLS.includes(t));
  if (web.length && networkAccess !== "open") {
    throw new Error(`${web.join(", ")} exige network = "open" na política do worker ${name}`);
  }
  assertSubset("mounts", mounts, vanilla.capabilities.mounts);
  assertSubset("env_allowlist", envAllowlist, vanilla.capabilities.envAllowlist);
  if (
    !Number.isInteger(maxIterations) ||
    maxIterations < 1 ||
    maxIterations > vanilla.capabilities.maxIterations
  ) {
    throw new Error(`max_iterations amplia ou invalida o teto do perfil vanilla: ${maxIterations}`);
  }
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 1) {
    throw new Error(`max_retries deve ser 0 ou 1: ${maxRetries}`);
  }
  for (const [key, value] of Object.entries(raw.budget ?? {})) {
    const ceiling = vanilla.capabilities.budget[key];
    if (ceiling === undefined || typeof value !== "number" || value < 0 || value > ceiling) {
      throw new Error(`budget.${key} amplia ou invalida o teto do perfil vanilla: ${value}`);
    }
  }

  if (raw.jail !== undefined && typeof raw.jail !== "boolean") {
    throw new Error(`jail deve ser booleano: ${String(raw.jail)}`);
  }
  if (raw.jail === false && tools.includes("run_command")) {
    throw new Error("jail = false não é permitido a worker com run_command (o shell exige o jail)");
  }
  if (raw.agent !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(raw.agent)) {
    throw new Error(`agent inválido (nome de perfil esperado): ${raw.agent}`);
  }
  return {
    name,
    base,
    ...(raw.agent !== undefined ? { agent: raw.agent } : {}),
    enabled: raw.enabled ?? true,
    readPaths,
    writePaths,
    tools,
    allowCommands,
    skills,
    network,
    networkAccess,
    mounts,
    envAllowlist,
    maxIterations,
    maxRetries,
    budget: raw.budget ?? {},
    ...(raw.jail !== undefined ? { jail: raw.jail } : {}),
  };
}

/**
 * Onde está a política de workers do projeto: `.hx/workers.toml` (gerado por
 * `hx init`, ADR-0018 Fase 8c) ou, em repositórios anteriores, `.ai/workers.toml`.
 * `null` quando nenhum existe.
 */
export function workersPolicyPath(root: string): string | null {
  for (const rel of [".hx/workers.toml", ".ai/workers.toml"]) {
    const path = join(root, rel);
    if (existsSync(path)) return path;
  }
  return null;
}

export async function loadWorkerPolicies(root: string): Promise<Record<string, WorkerPolicy>> {
  const path = workersPolicyPath(root);
  if (!path) throw new Error(`política de workers ausente: ${join(root, ".ai/workers.toml")}`);
  const raw = (await import(pathToFileURL(path).href, { with: { type: "toml" } }))
    .default as RawWorkersConfig;
  const workers = raw.workers ?? {};
  return Object.fromEntries(
    Object.entries(workers).map(([name, policy]) => [name, policyFromRaw(name, policy)]),
  );
}

/**
 * O projeto declara E habilita o worker `name`? Sem `workers.toml`, ou com o worker
 * ausente/desabilitado, é `false` (quem chama decide o recuo). Política inválida lança,
 * como em `loadWorkerPolicies`.
 */
export async function workerDeclared(root: string, name: string): Promise<boolean> {
  if (!workersPolicyPath(root)) return false;
  return (await loadWorkerPolicies(root))[name]?.enabled === true;
}

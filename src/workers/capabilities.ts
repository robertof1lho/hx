import type { NetworkAccess } from "../subagents/profiles.ts";
import type { WorkerPolicy } from "./config.ts";
import { type DelegableField, VANILLA_WORKER_PROFILES, isProjectDecided } from "./profiles.ts";

export interface WorkerGrant {
  readPaths?: string[];
  writePaths?: string[];
  tools?: string[];
  allowCommands?: string[];
  skills?: string[];
  network?: string[];
  mounts?: string[];
  envAllowlist?: string[];
  maxIterations?: number;
  budget?: Record<string, number>;
}

export interface EffectiveWorkerCapabilities {
  profile: string;
  readPaths: string[];
  writePaths: string[];
  tools: string[];
  allowCommands: string[];
  skills: string[];
  network: string[];
  /** NET: rede do worker; a política já foi conferida contra o vanilla no loader. */
  networkAccess: NetworkAccess;
  mounts: string[];
  envAllowlist: string[];
  maxIterations: number;
  budget: Record<string, number>;
}

function pathAllowed(path: string, allowed: string): boolean {
  if (path === allowed) return true;
  if (allowed.endsWith("/**")) return path.startsWith(allowed.slice(0, -2));
  return false;
}

function restrictPaths(name: string, policy: string[], grant?: string[]): string[] {
  if (!grant) return policy;
  for (const path of grant) {
    if (!policy.some((allowed) => pathAllowed(path, allowed))) {
      throw new Error(`${name} do grant excede a política do projeto: ${path}`);
    }
  }
  return grant;
}

function restrictList(name: string, policy: string[], grant?: string[]): string[] {
  if (!grant) return policy;
  const denied = grant.filter((value) => !policy.includes(value));
  if (denied.length) throw new Error(`${name} do grant excede a política do projeto: ${denied[0]}`);
  return grant;
}

function intersectList(policy: string[], vanilla: string[]): string[] {
  if (isProjectDecided(vanilla)) return [...policy];
  return policy.filter((value) => vanilla.includes(value));
}

/**
 * ADR-0028 / SPEC-0014 G2: o teto de comandos de um worker com shell é a união dos comandos dos
 * portões do projeto com o `allow_commands` da política dele. Sem `run_command` não há shell,
 * então os portões não entram (a lista ficaria só de enfeite no resumo do worker).
 */
function commandCeiling(policy: WorkerPolicy, vanilla: string[], gateCommands: string[]): string[] {
  const declared = intersectList(policy.allowCommands, vanilla);
  if (!policy.tools.includes("run_command") || !isProjectDecided(vanilla)) return declared;
  return [...new Set([...declared, ...gateCommands.map((c) => c.trim()).filter(Boolean)])];
}

export interface ResolveWorkerOptions {
  /** Comandos dos portões do projeto (`[[validation.gates]]` habilitados), ADR-0028. */
  gateCommands?: string[];
}

function restrictBudget(
  policy: Record<string, number>,
  grant?: Record<string, number>,
): Record<string, number> {
  if (!grant) return policy;
  const result: Record<string, number> = {};
  for (const [name, value] of Object.entries(grant)) {
    const ceiling = policy[name];
    if (ceiling === undefined || value < 0 || value > ceiling) {
      throw new Error(`budget do grant excede a política do projeto: ${name}`);
    }
    result[name] = value;
  }
  return result;
}

export function resolveWorkerCapabilities(
  policy: WorkerPolicy,
  grant: WorkerGrant = {},
  options: ResolveWorkerOptions = {},
): EffectiveWorkerCapabilities {
  if (!policy.enabled) throw new Error(`worker desabilitado pela política: ${policy.name}`);
  const vanilla = VANILLA_WORKER_PROFILES[policy.base];
  if (!vanilla) throw new Error(`perfil vanilla desconhecido: ${policy.base}`);
  for (const field of Object.keys(grant) as DelegableField[]) {
    if (grant[field] !== undefined && !vanilla.capabilities.delegable.includes(field)) {
      throw new Error(`campo ${field} não é delegável no perfil vanilla ${policy.base}`);
    }
  }

  const effective = {
    profile: policy.base,
    readPaths: restrictPaths("read_paths", policy.readPaths, grant.readPaths),
    writePaths: restrictPaths("write_paths", policy.writePaths, grant.writePaths),
    tools: restrictList(
      "tools",
      intersectList(policy.tools, vanilla.capabilities.tools),
      grant.tools,
    ),
    allowCommands: restrictList(
      "allow_commands",
      commandCeiling(policy, vanilla.capabilities.allowCommands, options.gateCommands ?? []),
      grant.allowCommands,
    ),
    skills: restrictList(
      "skills",
      intersectList(policy.skills, vanilla.capabilities.skills),
      grant.skills,
    ),
    network: restrictList(
      "network",
      intersectList(policy.network, vanilla.capabilities.network),
      grant.network,
    ),
    networkAccess:
      vanilla.capabilities.networkAccess === "open" ? policy.networkAccess : ("none" as const),
    mounts: restrictList(
      "mounts",
      intersectList(policy.mounts, vanilla.capabilities.mounts),
      grant.mounts,
    ),
    envAllowlist: restrictList(
      "env_allowlist",
      intersectList(policy.envAllowlist, vanilla.capabilities.envAllowlist),
      grant.envAllowlist,
    ),
    maxIterations: Math.min(
      policy.maxIterations,
      grant.maxIterations ?? policy.maxIterations,
      vanilla.capabilities.maxIterations,
    ),
    budget: restrictBudget(policy.budget, grant.budget),
  };
  if (effective.maxIterations < 1 || effective.maxIterations > vanilla.capabilities.maxIterations) {
    throw new Error(
      `max_iterations do grant invalida o teto do perfil vanilla: ${effective.maxIterations}`,
    );
  }
  if (effective.tools.length === 0)
    throw new Error(`interseção vazia de tools para worker: ${policy.name}`);
  return effective;
}

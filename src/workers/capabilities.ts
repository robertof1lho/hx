import type { NetworkAccess } from "../subagents/profiles.ts";
import type { WorkerPolicy } from "./config.ts";
import { type DelegableField, VANILLA_WORKER_PROFILES } from "./profiles.ts";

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
  return policy.filter((value) => vanilla.includes(value));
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
      intersectList(policy.allowCommands, vanilla.capabilities.allowCommands),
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

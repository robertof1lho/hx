import type { NetworkAccess } from "../subagents/profiles.ts";

export type DelegableField =
  | "readPaths"
  | "writePaths"
  | "tools"
  | "allowCommands"
  | "skills"
  | "network"
  | "mounts"
  | "envAllowlist"
  | "maxIterations"
  | "budget";

export interface WorkerCapabilities {
  tools: string[];
  skills: string[];
  allowCommands: string[];
  allowReadPaths: boolean;
  allowWritePaths: boolean;
  network: string[];
  /**
   * Teto da rede do worker (NET): `open` = web_fetch/web_search no processo do hx, registradas.
   * Só o researcher chega a `open`; a política do projeto só pode restringir. Nunca delegável.
   */
  networkAccess: NetworkAccess;
  mounts: string[];
  envAllowlist: string[];
  maxIterations: number;
  /** Teto de orçamento por chave (ex.: `usd`); o projeto só pode reduzi-lo. */
  budget: Record<string, number>;
  /** Campos que um grant efêmero pode especializar (SPEC-0011 §4.3, F28). */
  delegable: DelegableField[];
}

export interface VanillaWorkerProfile {
  name: string;
  capabilities: WorkerCapabilities;
}

const READ_TOOLS = ["read_file", "list_dir", "grep", "find_files"];
const CODE_TOOLS = [...READ_TOOLS, "write_file", "edit_file", "run_command", "skill_open"];
// Rede (hosts e networkAccess), mounts e ambiente nunca são delegáveis: só a política do projeto os define.
const READ_DELEGABLE: DelegableField[] = [
  "readPaths",
  "tools",
  "skills",
  "maxIterations",
  "budget",
];

// O curador da wiki: escreve só onde a política concede (docs/**), sem shell, sem rede; a única
// ferramenta a mais é `wiki_ingest`, executada no processo do orquestrador (o worker não tem o
// `hx` nem rede). Perfil novo: não amplia nenhum perfil existente (SPEC-0011 §4.1).
const CURATOR_TOOLS = [...READ_TOOLS, "write_file", "edit_file", "skill_open", "wiki_ingest"];

export const VANILLA_WORKER_PROFILES: Record<string, VanillaWorkerProfile> = {
  reader: {
    name: "reader",
    capabilities: {
      tools: READ_TOOLS,
      skills: [],
      allowCommands: [],
      allowReadPaths: true,
      allowWritePaths: false,
      network: [],
      networkAccess: "none",
      mounts: [],
      envAllowlist: [],
      maxIterations: 10,
      budget: { usd: 1 },
      delegable: READ_DELEGABLE,
    },
  },
  researcher: {
    name: "researcher",
    capabilities: {
      tools: [...READ_TOOLS, "skill_open", "web_fetch", "web_search"],
      skills: ["pesquisa-com-evidencias"],
      allowCommands: [],
      allowReadPaths: true,
      allowWritePaths: false,
      network: ["loopback:8317"],
      networkAccess: "open",
      mounts: [],
      envAllowlist: [],
      maxIterations: 15,
      budget: { usd: 2 },
      delegable: READ_DELEGABLE,
    },
  },
  "code-writer": {
    name: "code-writer",
    capabilities: {
      tools: CODE_TOOLS,
      skills: ["tdd", "implementacao", "wiki"],
      allowCommands: ["bun test", "bun run tsc --noEmit", "bun run lint"],
      allowReadPaths: true,
      allowWritePaths: true,
      network: ["loopback:8317"],
      networkAccess: "none",
      mounts: [],
      envAllowlist: [],
      maxIterations: 30,
      budget: { usd: 5 },
      delegable: [...READ_DELEGABLE, "writePaths", "allowCommands"],
    },
  },
  curator: {
    name: "curator",
    capabilities: {
      tools: CURATOR_TOOLS,
      skills: ["wiki"],
      allowCommands: [],
      allowReadPaths: true,
      allowWritePaths: true,
      network: [],
      networkAccess: "none",
      mounts: [],
      envAllowlist: [],
      maxIterations: 25,
      budget: { usd: 5 },
      delegable: [...READ_DELEGABLE, "writePaths"],
    },
  },
  "test-runner": {
    name: "test-runner",
    capabilities: {
      tools: [...READ_TOOLS, "run_command"],
      skills: [],
      allowCommands: ["bun test", "bun run tsc --noEmit", "bun run lint"],
      allowReadPaths: true,
      allowWritePaths: false,
      network: [],
      networkAccess: "none",
      mounts: [],
      envAllowlist: [],
      maxIterations: 15,
      budget: { usd: 2 },
      delegable: [...READ_DELEGABLE, "allowCommands"],
    },
  },
  reviewer: {
    name: "reviewer",
    capabilities: {
      tools: [...READ_TOOLS, "run_command", "skill_open"],
      skills: ["revisao-dois-eixos"],
      allowCommands: ["git diff", "bun test"],
      allowReadPaths: true,
      allowWritePaths: false,
      network: ["loopback:8317"],
      networkAccess: "none",
      mounts: [],
      envAllowlist: [],
      maxIterations: 12,
      budget: { usd: 2 },
      delegable: [...READ_DELEGABLE, "allowCommands"],
    },
  },
};

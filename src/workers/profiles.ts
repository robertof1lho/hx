// decisão: ADR-0016, ADR-0028 (capacidades declarativas; teto vem do projeto)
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

/**
 * ADR-0028 / SPEC-0014 D4: "o projeto decide". O vanilla deixa de fixar comandos e rede; o teto
 * vem da política do projeto (`allow_commands`, `network` em `workers.toml`) somada aos comandos
 * dos portões (`resolveWorkerCapabilities`). Serializa como `["*"]`, e `includes` aceita
 * qualquer valor porque o loader (`assertSubset` em `workers/config.ts`) e a interseção em
 * `capabilities.ts` testam pertença ao vanilla com `includes`. Ferramentas, caminhos, skills,
 * mounts e ambiente continuam como interseção com o vanilla (ADR-0016); o jail sem rede e o
 * piso do modo `auto` (ADR-0024) seguem por cima.
 */
class ProjectDecides extends Array<string> {
  static override get [Symbol.species](): ArrayConstructor {
    return Array;
  }
  override includes(_value: string): boolean {
    return true;
  }
}

export const PROJECT_DECIDES = "*";

function projectDecides(): string[] {
  const list = new ProjectDecides();
  list.push(PROJECT_DECIDES);
  return list;
}

/** O campo do vanilla delega o teto ao projeto (ADR-0028)? */
export function isProjectDecided(values: readonly string[]): boolean {
  return values instanceof ProjectDecides;
}

const READ_TOOLS = ["read_file", "list_dir", "grep", "find_files"];
// SPEC-0017: navegação via LSP (só leitura, no processo do hx). Entra no teto dos perfis que
// leem código; o curador (só `docs/`) fica sem. O projeto e o grant só restringem (ADR-0016).
const LSP_TOOLS = ["lsp_definition", "lsp_references", "lsp_hover", "lsp_diagnostics"];
const CODE_READ_TOOLS = [...READ_TOOLS, ...LSP_TOOLS];
const CODE_TOOLS = [...CODE_READ_TOOLS, "write_file", "edit_file", "run_command", "skill_open"];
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
      tools: CODE_READ_TOOLS,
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
      tools: [...CODE_READ_TOOLS, "skill_open", "web_fetch", "web_search"],
      skills: ["pesquisa-com-evidencias"],
      allowCommands: [],
      allowReadPaths: true,
      allowWritePaths: false,
      network: projectDecides(),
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
      allowCommands: projectDecides(),
      allowReadPaths: true,
      allowWritePaths: true,
      network: projectDecides(),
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
      skills: ["wiki", "adr", "modelo-de-dominio"],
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
      tools: [...CODE_READ_TOOLS, "run_command"],
      skills: [],
      allowCommands: projectDecides(),
      allowReadPaths: true,
      allowWritePaths: false,
      network: projectDecides(),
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
      tools: [...CODE_READ_TOOLS, "run_command", "skill_open"],
      skills: ["revisao-dois-eixos"],
      allowCommands: projectDecides(),
      allowReadPaths: true,
      allowWritePaths: false,
      network: projectDecides(),
      networkAccess: "none",
      mounts: [],
      envAllowlist: [],
      maxIterations: 12,
      budget: { usd: 2 },
      delegable: [...READ_DELEGABLE, "allowCommands"],
    },
  },
};

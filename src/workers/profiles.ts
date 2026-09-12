export interface WorkerCapabilities {
  tools: string[];
  skills: string[];
  allowCommands: string[];
  allowReadPaths: boolean;
  allowWritePaths: boolean;
  network: string[];
  mounts: string[];
  envAllowlist: string[];
  maxIterations: number;
}

export interface VanillaWorkerProfile {
  name: string;
  capabilities: WorkerCapabilities;
}

const READ_TOOLS = ["read_file", "list_dir", "grep", "find_files"];
const CODE_TOOLS = [...READ_TOOLS, "write_file", "edit_file", "run_command", "skill_open"];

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
      mounts: [],
      envAllowlist: [],
      maxIterations: 10,
    },
  },
  researcher: {
    name: "researcher",
    capabilities: {
      tools: [...READ_TOOLS, "skill_open"],
      skills: ["pesquisa-com-evidencias"],
      allowCommands: [],
      allowReadPaths: true,
      allowWritePaths: false,
      network: ["loopback:8317"],
      mounts: [],
      envAllowlist: [],
      maxIterations: 15,
    },
  },
  "code-writer": {
    name: "code-writer",
    capabilities: {
      tools: CODE_TOOLS,
      skills: ["tdd", "implementacao"],
      allowCommands: ["bun test", "bun run tsc --noEmit", "bun run lint"],
      allowReadPaths: true,
      allowWritePaths: true,
      network: ["loopback:8317"],
      mounts: [],
      envAllowlist: [],
      maxIterations: 30,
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
      mounts: [],
      envAllowlist: [],
      maxIterations: 15,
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
      mounts: [],
      envAllowlist: [],
      maxIterations: 12,
    },
  },
};

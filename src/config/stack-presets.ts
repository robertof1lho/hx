// decisão: ADR-0038
// Presets de pilha: o que um projeto de cada pilha precisa para os agentes trabalharem desde o
// primeiro run — comandos liberados ao shell, portões, instalação das dependências (que o
// harness roda com rede antes dos portões; ver `src/validation/setup.ts`), os manifestos que
// disparam essa instalação e o que o git ignora. A pilha vem dos manifestos (`pyproject.toml`,
// `package.json`…) ou, num projeto novo que ainda não os tem, do texto dos ADRs e do AGENTS.md.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const STACK_IDS = [
  "python-uv",
  "python-pip",
  "node-npm",
  "node-pnpm",
  "bun",
  "go",
  "rust",
] as const;
export type StackId = (typeof STACK_IDS)[number];

export interface PresetGate {
  name: string;
  cmd: string;
}

export interface StackPreset {
  id: StackId;
  /** Nome da pilha em pt-BR simples (o `hx doctor` e o onboarding mostram). */
  label: string;
  /** Prefixos de `[tools].allow_commands` que os agentes precisam para rodar a pilha. */
  allow: string[];
  /** Portões (`[[validation.gates]]`) que definem "pronto" nesta pilha. */
  gates: PresetGate[];
  /** `[setup].commands`: instalação das dependências, rodada pelo harness com rede. */
  setup: string[];
  /** `[setup].manifests`: mudou um destes → a instalação roda de novo. */
  manifests: string[];
  /** Entradas do `.gitignore` (ambiente e caches que nunca vão para o commit). */
  ignore: string[];
  /** Diretório que existe quando as dependências estão instaladas; null = cache do usuário. */
  envDir: string | null;
}

const PY_IGNORE = [".venv/", "__pycache__/", ".pytest_cache/", ".ruff_cache/", ".mypy_cache/"];

export const STACK_PRESETS: Record<StackId, StackPreset> = {
  "python-uv": {
    id: "python-uv",
    label: "Python com uv",
    allow: ["uv run", "python", "python -m pytest", "pytest", "ruff", "mypy"],
    gates: [
      { name: "testes", cmd: "uv run pytest -q" },
      { name: "lint", cmd: "uv run ruff check ." },
      { name: "tipos", cmd: "uv run mypy src" },
    ],
    // uv 0.12: o grupo `dev` já entra por padrão; `--all-groups` cobre os outros grupos.
    setup: ["uv sync --all-extras --all-groups"],
    manifests: ["pyproject.toml", "uv.lock"],
    ignore: PY_IGNORE,
    envDir: ".venv",
  },
  "python-pip": {
    id: "python-pip",
    label: "Python com pip e venv",
    allow: [".venv/bin/python", "python", "python -m pytest", "pytest", "ruff", "mypy"],
    gates: [
      { name: "testes", cmd: ".venv/bin/python -m pytest -q" },
      { name: "lint", cmd: ".venv/bin/python -m ruff check ." },
      { name: "tipos", cmd: ".venv/bin/python -m mypy src" },
    ],
    setup: ["python3 -m venv .venv", '.venv/bin/python -m pip install -e ".[dev]"'],
    manifests: ["pyproject.toml", "requirements.txt", "requirements-dev.txt"],
    ignore: PY_IGNORE,
    envDir: ".venv",
  },
  "node-npm": {
    id: "node-npm",
    label: "Node com npm",
    allow: ["npm test", "npm run", "npx", "node"],
    gates: [
      { name: "lint", cmd: "npm run lint" },
      { name: "testes", cmd: "npm test" },
    ],
    setup: ["npm install"],
    manifests: ["package.json", "package-lock.json"],
    ignore: ["node_modules/"],
    envDir: "node_modules",
  },
  "node-pnpm": {
    id: "node-pnpm",
    label: "Node com pnpm",
    allow: ["pnpm test", "pnpm run", "pnpm exec", "node"],
    gates: [
      { name: "lint", cmd: "pnpm run lint" },
      { name: "testes", cmd: "pnpm test" },
    ],
    setup: ["pnpm install"],
    manifests: ["package.json", "pnpm-lock.yaml"],
    ignore: ["node_modules/"],
    envDir: "node_modules",
  },
  bun: {
    id: "bun",
    label: "TypeScript com Bun",
    allow: ["bun test", "bun run", "bun x"],
    gates: [
      { name: "tipos", cmd: "bun x tsc --noEmit" },
      { name: "testes", cmd: "bun test" },
    ],
    setup: ["bun install"],
    manifests: ["package.json", "bun.lock", "bun.lockb"],
    ignore: ["node_modules/"],
    envDir: "node_modules",
  },
  go: {
    id: "go",
    label: "Go",
    allow: ["go test", "go vet", "go build", "go run", "gofmt"],
    gates: [
      { name: "vet", cmd: "go vet ./..." },
      { name: "testes", cmd: "go test ./..." },
    ],
    setup: ["go mod download"],
    manifests: ["go.mod", "go.sum"],
    ignore: [],
    envDir: null,
  },
  rust: {
    id: "rust",
    label: "Rust com cargo",
    allow: ["cargo test", "cargo build", "cargo check", "cargo clippy", "cargo fmt", "cargo run"],
    gates: [
      { name: "lint", cmd: "cargo clippy" },
      { name: "testes", cmd: "cargo test" },
    ],
    setup: ["cargo fetch"],
    manifests: ["Cargo.toml", "Cargo.lock"],
    ignore: ["target/"],
    envDir: null,
  },
};

/** `scripts` do `package.json` da raiz; ausente ou ilegível = nenhum. */
function packageScripts(root: string): Record<string, unknown> {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      scripts?: unknown;
    };
    return pkg.scripts && typeof pkg.scripts === "object"
      ? (pkg.scripts as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Portões do preset para este projeto. O Bun só ganha `bun run lint` (antes de `testes`) quando o
 * `package.json` tem `scripts.lint`: sem o script o portão quebraria sempre. No finance-plan, sem
 * lint como portão, os agentes rodaram o `biome --write` à mão 14 vezes. npm e pnpm não mudam.
 */
export function presetGates(id: StackId, root: string): PresetGate[] {
  const gates = STACK_PRESETS[id].gates;
  if (id !== "bun" || typeof packageScripts(root).lint !== "string") return [...gates];
  const lint: PresetGate = { name: "lint", cmd: "bun run lint" };
  const at = gates.findIndex((g) => g.name === "testes");
  return at < 0 ? [...gates, lint] : [...gates.slice(0, at), lint, ...gates.slice(at)];
}

export interface StackDetection {
  id: StackId;
  /** De onde veio: dos manifestos no disco ou do texto dos ADRs/AGENTS.md. */
  source: "manifest" | "docs";
}

const has = (root: string, f: string): boolean => existsSync(join(root, f));

function read(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/**
 * Pela presença dos manifestos. `certain` = o gerenciador está decidido (lockfile ou
 * `[tool.uv]`); sem isso, o texto dos ADRs pode refinar dentro da mesma família.
 */
export function stackFromManifests(root: string): { id: StackId; certain: boolean } | null {
  if (has(root, "uv.lock")) return { id: "python-uv", certain: true };
  if (has(root, "pyproject.toml")) {
    const uv = /^\[tool\.uv\b/m.test(read(join(root, "pyproject.toml")));
    return { id: uv ? "python-uv" : "python-pip", certain: uv };
  }
  if (has(root, "requirements.txt")) return { id: "python-pip", certain: false };
  if (has(root, "pnpm-lock.yaml")) return { id: "node-pnpm", certain: true };
  if (has(root, "bun.lock") || has(root, "bun.lockb")) return { id: "bun", certain: true };
  if (has(root, "package-lock.json")) return { id: "node-npm", certain: true };
  if (has(root, "package.json")) return { id: "node-npm", certain: false };
  if (has(root, "go.mod")) return { id: "go", certain: true };
  if (has(root, "Cargo.toml")) return { id: "rust", certain: true };
  return null;
}

/**
 * Pela prosa das decisões de pilha (ADR, AGENTS.md). A primeira regra que casa vence: o mais
 * específico antes (uv antes de Python; Bun e pnpm antes de Node). `Go` só com maiúscula ou
 * como `golang`/`go.mod`, para não casar com texto comum.
 */
export function stackFromText(text: string): StackId | null {
  const python = /\bpython\b|\bpytest\b|\bfastapi\b|\bdjango\b|\bflask\b/i.test(text);
  if (python && /\buv\b/.test(text)) return "python-uv";
  if (python) return "python-pip";
  if (/\bbun\b/i.test(text)) return "bun";
  if (/\bpnpm\b/i.test(text)) return "node-pnpm";
  if (/\brust\b|\bcargo\b/i.test(text)) return "rust";
  if (/\bGo\b|\bgolang\b|\bgo\.mod\b/.test(text)) return "go";
  if (/\bnode(?:\.js)?\b|\bnpm\b|\btypescript\b|\bjavascript\b/i.test(text)) return "node-npm";
  return null;
}

const FAMILY: Record<StackId, string> = {
  "python-uv": "python",
  "python-pip": "python",
  "node-npm": "node",
  "node-pnpm": "node",
  bun: "node",
  go: "go",
  rust: "rust",
};

/** Seção de alternativas (rejeitadas) de um ADR: o nome dela não decide a pilha. */
const ALTERNATIVES = /^#{2,}\s*(alternativas|alternatives|op[çc][õo]es|options|considered)/i;

/**
 * O ADR sem o que ele rejeita: tira as seções de alternativas e as linhas de tabela. O ADR-0001 do
 * finance-plan ("TypeScript sobre Bun") listava Python numa tabela de alternativas e a detecção
 * escolheu Python (2026-10-08).
 */
export function decidedText(adr: string): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of adr.split("\n")) {
    if (/^#{1,6}\s/.test(line)) skipping = ALTERNATIVES.test(line);
    if (skipping || line.trimStart().startsWith("|")) continue;
    out.push(line);
  }
  return out.join("\n");
}

/**
 * Texto das decisões de pilha, do mais forte ao mais fraco: os títulos dos ADRs (o que foi
 * decidido), o corpo deles sem as alternativas, e o AGENTS.md.
 */
function docsText(root: string): string[] {
  const titles: string[] = [];
  const bodies: string[] = [];
  const adrDir = join(root, "docs", "adr");
  try {
    for (const f of readdirSync(adrDir).sort()) {
      if (!f.endsWith(".md")) continue;
      const text = read(join(adrDir, f));
      titles.push(text.split("\n").find((l) => l.startsWith("# ")) ?? f);
      bodies.push(decidedText(text));
    }
  } catch {
    // sem docs/adr
  }
  return [titles.join("\n"), bodies.join("\n"), read(join(root, "AGENTS.md"))];
}

/**
 * A pilha do projeto. Manifestos com o gerenciador decidido vencem; sem manifesto, ou com um
 * ambíguo (`package.json` sem lockfile), vale o que os ADRs (depois o AGENTS.md) dizem, desde
 * que seja da mesma família do manifesto.
 */
export function detectProjectStack(root: string): StackDetection | null {
  const files = stackFromManifests(root);
  if (files?.certain) return { id: files.id, source: "manifest" };
  for (const text of docsText(root)) {
    const id = text ? stackFromText(text) : null;
    if (!id) continue;
    if (!files || FAMILY[id] === FAMILY[files.id]) return { id, source: "docs" };
  }
  return files ? { id: files.id, source: "manifest" } : null;
}

/** Valor explícito (ex.: vindo do onboarding) ou nome desconhecido → null. */
export function parseStackId(v: unknown): StackId | null {
  return typeof v === "string" && (STACK_IDS as readonly string[]).includes(v)
    ? (v as StackId)
    : null;
}

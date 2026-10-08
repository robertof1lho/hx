// Configuração automática do `hx onboard` (ADR-0036): portões e modelo sem a pessoa editar o
// `.hx/config.toml`. O harness — nunca o modelo — roda cada comando candidato uma vez e grava os
// que rodam; a edição do TOML é cirúrgica (só a linha ou o bloco tocado; o resto fica como está).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "../config/index.ts";
import { authHeaders } from "../kernel/llm.ts";
import { listModels } from "../kernel/preflight.ts";
import { buildOperations } from "../operations/factory.ts";

export interface GateCandidate {
  name: string;
  cmd: string;
}

export type CommandRunner = (
  cmd: string,
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

/** Roda pelo backend do projeto (jail quando configurado), como os portões de verdade. */
export function projectRunner(cfg: Config): CommandRunner {
  const ops = buildOperations(cfg.projectRoot, cfg.operations);
  return async (cmd) => {
    const r = await ops.run(cmd, cfg.operations.timeout);
    return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr };
  };
}

// ---------- candidatos ----------

/** Ferramentas de teste/lint/tipos que um candidato pode chamar (1ª palavra). */
const GATE_TOOLS = new Set([
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "bunx",
  "npx",
  "node",
  "deno",
  "tsc",
  "eslint",
  "biome",
  "vitest",
  "jest",
  "cargo",
  "go",
  "pytest",
  "python",
  "python3",
  "uv",
  "poetry",
  "ruff",
  "mypy",
  "make",
  "gradle",
  "./gradlew",
  "mvn",
  "./mvnw",
  "dotnet",
  "mix",
  "bundle",
  "rspec",
  "rake",
  "composer",
  "php",
  "phpunit",
  "swift",
  "flutter",
  "dart",
]);

/**
 * Piso determinístico: o candidato veio do modelo, então só passa comando de uma ferramenta de
 * verificação conhecida, numa linha, sem encadear, redirecionar nem expandir nada.
 */
export function isSafeGateCommand(cmd: string): boolean {
  const c = cmd.trim();
  if (!c || /[;&|<>`$\n\r\\]/.test(c)) return false;
  return GATE_TOOLS.has(c.split(/\s+/)[0] ?? "");
}

// ---------- rodar e classificar ----------

export type ProbeVerdict = "ok" | "failing" | "unavailable";

const UNAVAILABLE =
  /command not found|not recognized as an internal|no such file or directory|ENOENT|missing script|Cannot find module|could not determine executable|is not installed|no test files|not a (?:git|go) |go: cannot find main module|no configuration file/i;

/** 0 → ok; não-zero por teste vermelho → failing (vale como portão); comando ausente → unavailable. */
export function classifyRun(r: { exitCode: number; stdout: string; stderr: string }): ProbeVerdict {
  if (r.exitCode === 0) return "ok";
  if (r.exitCode === 127 || r.exitCode === 126 || r.exitCode < 0) return "unavailable";
  return UNAVAILABLE.test(`${r.stdout}\n${r.stderr}`) ? "unavailable" : "failing";
}

export interface GateProbe extends GateCandidate {
  verdict: ProbeVerdict | "unsafe";
}

// ---------- TOML cirúrgico ----------

const HEADER = /^\s*\[([^\][]+)\]\s*(?:#.*)?$/;

/** Define `key = value` na tabela `[table]`: troca a linha existente ou insere após o cabeçalho. */
export function setTomlKey(text: string, table: string, key: string, value: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => HEADER.exec(l)?.[1]?.trim() === table);
  if (start < 0) {
    const sep = text === "" || text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    return `${text}${sep}[${table}]\n${key} = ${value}\n`;
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i] ?? "")) {
      end = i;
      break;
    }
  }
  const keyRe = new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=`);
  for (let i = start + 1; i < end; i++) {
    if (keyRe.test(lines[i] ?? "")) {
      lines[i] = `${key} = ${value}`;
      return lines.join("\n");
    }
  }
  lines.splice(start + 1, 0, `${key} = ${value}`);
  return lines.join("\n");
}

/** Acrescenta um `[[validation.gates]]` por portão ao fim do arquivo. */
export function appendGateBlocks(text: string, gates: GateCandidate[]): string {
  if (!gates.length) return text;
  const blocks = gates.map(
    (g) =>
      `[[validation.gates]]\nname = ${JSON.stringify(g.name)}\ncmd  = ${JSON.stringify(g.cmd)}\n`,
  );
  const sep = text === "" ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  return `${text}${sep}# Portões configurados pelo hx onboard: comandos que o hx roda para conferir o trabalho.\n${blocks.join("\n")}`;
}

/** Arquivo de config do projeto que o onboard edita (`.hx/config.toml`, criado se faltar). */
export function projectConfigPath(root: string): string {
  return join(root, ".hx", "config.toml");
}

/** Grava a edição só se o TOML resultante continua válido; devolve se gravou. */
function editConfig(root: string, edit: (text: string) => string): boolean {
  const path = projectConfigPath(root);
  const before = existsSync(path) ? readFileSync(path, "utf8") : "";
  const after = edit(before);
  if (after === before) return false;
  try {
    Bun.TOML.parse(after);
  } catch {
    return false;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, after);
  return true;
}

export interface GateSetup {
  written: GateCandidate[];
  failing: GateCandidate[];
  skipped: GateProbe[];
  allowNoGates: boolean;
}

/** Junta candidatos sem repetir comando e com nomes únicos. */
export function mergeCandidates(...lists: GateCandidate[][]): GateCandidate[] {
  const out: GateCandidate[] = [];
  for (const g of lists.flat()) {
    const cmd = g.cmd.trim();
    if (!cmd || out.some((o) => o.cmd === cmd)) continue;
    let name = (g.name.trim() || "verificacao").replace(/"/g, "");
    for (let n = 2; out.some((o) => o.name === name); n++) name = `${g.name.trim()}-${n}`;
    out.push({ name, cmd });
  }
  return out;
}

/**
 * Roda cada candidato uma vez e grava como portão o que roda (verde ou vermelho por teste de
 * verdade). Comando já configurado não roda de novo. Nada rodável e nenhum portão no config →
 * `[validation] allow_no_gates = true`.
 */
export async function configureGates(
  root: string,
  candidates: GateCandidate[],
  configured: string[],
  run: CommandRunner,
): Promise<GateSetup> {
  const setup: GateSetup = { written: [], failing: [], skipped: [], allowNoGates: false };
  for (const g of mergeCandidates(candidates)) {
    if (configured.includes(g.cmd)) continue;
    if (!isSafeGateCommand(g.cmd)) {
      setup.skipped.push({ ...g, verdict: "unsafe" });
      continue;
    }
    const verdict = classifyRun(await run(g.cmd));
    if (verdict === "unavailable") setup.skipped.push({ ...g, verdict });
    else {
      setup.written.push(g);
      if (verdict === "failing") setup.failing.push(g);
    }
  }
  if (setup.written.length) editConfig(root, (t) => appendGateBlocks(t, setup.written));
  else if (!configured.length) {
    editConfig(root, (t) => setTomlKey(t, "validation", "allow_no_gates", "true"));
    setup.allowNoGates = true;
  }
  return setup;
}

/** O resumo em pt-BR simples que a pessoa lê. */
export function gateSummary(s: GateSetup, configured: string[]): string[] {
  const lines: string[] = [];
  const what = "portões (comandos que o hx roda para conferir o trabalho, como os testes)";
  if (s.written.length) {
    lines.push(
      `🚦 ${what[0]?.toUpperCase()}${what.slice(1)} configurados: ${s.written.map((g) => `${g.name} (\`${g.cmd}\`)`).join(", ")}`,
    );
    if (s.failing.length)
      lines.push(
        `   Rodam, mas hoje falham: ${s.failing.map((g) => `\`${g.cmd}\``).join(", ")}. O hx vai exigir que fiquem verdes.`,
      );
  } else if (configured.length) {
    lines.push(
      `🚦 Os ${what} já estavam configurados: ${configured.map((c) => `\`${c}\``).join(", ")}`,
    );
  } else if (s.allowNoGates) {
    lines.push(`🚦 Ainda não há ${what} que rodem aqui; deixei o hx seguir sem eles por enquanto.`);
  }
  if (s.skipped.length)
    lines.push(
      `   Não usei: ${s.skipped.map((g) => `\`${g.cmd}\` (${g.verdict === "unsafe" ? "não parece um comando de teste" : "não roda neste projeto"})`).join(", ")}`,
    );
  return lines;
}

// ---------- modelo ----------

export type ModelProbe = { ok: true } | { ok: false; kind: "model" | "fatal"; reason: string };

/** Chamada mínima (1 token) ao modelo; classifica o motivo em pt-BR. */
export function httpModelProbe(cfg: Config): (model: string) => Promise<ModelProbe> {
  return async (model) => {
    const base = cfg.llm.baseUrl.replace(/\/+$/, "");
    let res: Response;
    try {
      res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...authHeaders(
            process.env[cfg.llm.apiKeyEnv] ?? "",
            cfg.llm.authHeader,
            cfg.llm.extraHeaders,
          ),
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 1,
        }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      return {
        ok: false,
        kind: "fatal",
        reason: `não consegui falar com o serviço de IA em ${base} (${String(e).slice(0, 120)})`,
      };
    }
    if (res.ok) return { ok: true };
    const body = (await res.text().catch(() => "")).slice(0, 400);
    if (res.status === 401 || res.status === 403)
      return {
        ok: false,
        kind: "fatal",
        reason: `o serviço de IA recusou a chave ($${cfg.llm.apiKeyEnv})`,
      };
    if (res.status === 429 || /quota|rate.?limit|cooldown/i.test(body))
      return { ok: false, kind: "model", reason: "está sem cota agora" };
    if (res.status === 404 || /model.?not.?found|unknown model|does not exist/i.test(body))
      return { ok: false, kind: "model", reason: "não existe neste serviço" };
    if (res.status >= 500)
      return {
        ok: false,
        kind: "model",
        reason: `o provedor deste modelo falhou (HTTP ${res.status})`,
      };
    return { ok: false, kind: "model", reason: `foi recusado (HTTP ${res.status})` };
  };
}

export async function availableModels(cfg: Config): Promise<string[]> {
  const r = await listModels({
    baseUrl: cfg.llm.baseUrl,
    apiKey: process.env[cfg.llm.apiKeyEnv] ?? "",
    apiKeyEnv: cfg.llm.apiKeyEnv,
    authHeader: cfg.llm.authHeader,
    extraHeaders: cfg.llm.extraHeaders,
  });
  return r.ok ? (r.ids ?? []) : [];
}

/** Primeiro modelo da lista (até `max` tentativas) que responde; null se nenhum. */
export async function findWorkingModel(
  current: string,
  ids: string[],
  probe: (m: string) => Promise<ModelProbe>,
  max = 6,
): Promise<string | null> {
  for (const id of ids.filter((m) => m !== current).slice(0, max)) {
    if ((await probe(id)).ok) return id;
  }
  return null;
}

/** Grava `[models] main = "<modelo>"` no `.hx/config.toml`. */
export function writeMainModel(root: string, model: string): boolean {
  return editConfig(root, (t) => setTomlKey(t, "models", "main", JSON.stringify(model)));
}

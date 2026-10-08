// paridade: reference/harness/subagents/profiles.py
// Perfis de agente. Um perfil é dados, não código: modelo + ferramentas + prompt.
// Um sub-agente é o MESMO loop rodando com outro perfil e um orçamento menor.
import { readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { parseFrontmatter } from "../skills/frontmatter.ts";
import type { ToolRegistry } from "../tools/registry.ts";

/**
 * Rede do perfil (NET, decisão do operador 2026-10-05): `none` (padrão) ou `open` — internet
 * aberta só pelas ferramentas `web_fetch`/`web_search`, no processo do hx e registradas. O shell
 * (`run_command`) e os portões rodam sempre sem rede no jail, qualquer que seja o perfil.
 */
export type NetworkAccess = "none" | "open";

/** Ferramentas que só um perfil com `network: open` recebe. */
export const NETWORK_TOOLS: readonly string[] = ["web_fetch", "web_search"];

/** Valida o valor de `network` (frontmatter ou política de worker); ausente = `none`. */
export function parseNetworkAccess(raw: unknown, where: string): NetworkAccess {
  if (raw === undefined || raw === "" || raw === "none") return "none";
  if (raw === "open") return "open";
  throw new Error(`${where}: network inválido '${String(raw)}' (esperado none ou open)`);
}

/**
 * SPEC-0015 M1: nomes do perfil com as ferramentas MCP resolvidas contra o registry —
 * `mcp__<servidor>__*` expande para as do servidor; uma `mcp__…` ausente (servidor que não subiu,
 * `mcp_server_failed`) sai da lista em vez de derrubar o run, como uma `lsp_*` sem servidor LSP.
 */
function expandMcpTools(registry: ToolRegistry, names: readonly string[]): string[] {
  const available = registry.names();
  const out: string[] = [];
  for (const name of names) {
    // SPEC-0017: `lsp_*` sem `[[lsp.servers]]` não existe no registry; sai como a MCP ausente.
    if (name.startsWith("lsp_") && !available.includes(name)) continue;
    if (!name.startsWith("mcp__")) out.push(name);
    else if (name.endsWith("__*")) {
      const prefix = name.slice(0, -1);
      out.push(...available.filter((n) => n.startsWith(prefix)));
    } else if (available.includes(name)) out.push(name);
  }
  return [...new Set(out)];
}

/**
 * Ferramentas que um perfil recebe do registry do run. Com lista explícita (runtime `model`):
 * o subconjunto; sem lista, ou com runtime que traz as próprias ferramentas: o registry
 * inteiro. Em todos os casos `web_fetch`/`web_search` só chegam a perfil com `network: open`
 * (um perfil montado em código que as liste sem `open` falha fechado, como no loader), e as
 * `mcp__…` só a perfil que as lista (SPEC-0015 M1).
 */
export function profileTools(
  registry: ToolRegistry,
  profile: Pick<AgentProfile, "name" | "tools" | "runtime" | "network">,
): ToolRegistry {
  const open = profile.network === "open";
  if (profile.runtime === "model" && profile.tools.length) {
    const web = profile.tools.filter((t) => NETWORK_TOOLS.includes(t));
    if (web.length && !open) {
      throw new Error(`perfil '${profile.name}': ${web.join(", ")} exige network: open`);
    }
    return registry.subset(expandMcpTools(registry, profile.tools));
  }
  const hidden = [
    ...(open ? [] : NETWORK_TOOLS),
    ...registry.names().filter((n) => n.startsWith("mcp__")),
  ];
  return registry.without(hidden);
}

export interface AgentProfile {
  name: string;
  description: string;
  model: string | null; // null = usa o modelo default do config
  tools: string[];
  systemPrompt: string;
  maxIterations: number;
  runtime: string; // "model" (nosso loop) | "claude_agent" | "claude_api"
  eagerSkills: string[]; // contraste com catálogo lazy
  /**
   * ADR-0032: `skills: a, b` — as skills do `<available_skills>` deste perfil. Ausente = todas
   * menos as `audience: operator`; vazio (`skills:`) = nenhuma. Não muda `eager_skills` nem o que
   * `skill_open` abre por nome.
   */
  skills?: string[];
  /** SPEC-0013 Q17.3: só encerra chamando `complete_task{summary}`. */
  requireCompletion?: boolean;
  /**
   * SPEC-0013 Q55: `authority: true` no frontmatter — no modo auto, roda o destrutivo sem
   * autorização e recebe a ferramenta `authorize` para liberar os outros agentes. O piso
   * continua valendo. Hoje só o `manager`.
   */
  authority?: boolean;
  /**
   * SPEC-0013 Q61: `final_verdict: true` — no limite de iterações ou de exploração, um último
   * turno sem ferramentas pede o veredito do que já foi lido, em vez de sair sem veredito. Hoje
   * só o `reviewer` (e a fase REVIEW o liga sempre, ADR-0031).
   */
  finalVerdict?: boolean;
  /**
   * ADR-0031: `final_report: true` — no limite de iterações ou de exploração, um último turno sem
   * ferramentas pede o relatório normal do agente com o que ficou por fazer marcado. O resultado
   * continua `ok: false` com o motivo do limite: o relatório não vira conclusão.
   */
  finalReport?: boolean;
  /** SPEC-0013 Q16: limiares do detector de repetição (default em repetition.ts). */
  repetition?: { warnAfter: number; stopAfter: number };
  /** SPEC-0013 Q34: JSON Schema da saída; o filho entrega JSON validado via `complete_task`. */
  outputSchema?: Record<string, unknown>;
  /** NET: rede do perfil; ausente = `none`. */
  network?: NetworkAccess;
  /**
   * ADR-0030: `avoid_family: implementer` — o modelo (pedido ou fallback) nunca é da família do
   * implementador; sem alternativa, a chamada falha fechado. Para revisor, juízes e oráculos.
   */
  avoidFamily?: "implementer";
}

/** ADR-0030: valida `avoid_family`; ausente ou vazio = sem restrição. */
function parseAvoidFamily(raw: string | undefined, path: string): "implementer" | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (raw === "implementer") return raw;
  throw new Error(`perfil ${path}: avoid_family inválido '${raw}' (esperado implementer)`);
}

function intOr(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isNaN(n) ? fallback : n;
}

function splitList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

function stem(path: string): string {
  return basename(path).replace(/\.md$/, "");
}

function parseOutputSchema(raw: string | undefined, path: string): Record<string, unknown> | null {
  if (raw === undefined || raw === "") return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (e) {
    throw new Error(`perfil ${path}: output_schema não é JSON válido (${String(e)})`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`perfil ${path}: output_schema precisa ser um objeto JSON Schema`);
  }
  return value as Record<string, unknown>;
}

function fromFile(path: string): AgentProfile {
  const { meta, body } = parseFrontmatter(readFileSync(path, "utf8"));
  const outputSchema = parseOutputSchema(meta.output_schema, path);
  const maxIterations = Number.parseInt(meta.max_iterations ?? "25", 10);
  const network = parseNetworkAccess(meta.network, `perfil ${path}`);
  const avoidFamily = parseAvoidFamily(meta.avoid_family, path);
  const tools = splitList(meta.tools);
  const web = tools.filter((t) => NETWORK_TOOLS.includes(t));
  if (web.length && network !== "open") {
    throw new Error(`perfil ${path}: ${web.join(", ")} exige network: open`);
  }
  return {
    name: meta.name || stem(path),
    description: meta.description ?? "",
    model: meta.model || null,
    tools,
    systemPrompt: body.trim(),
    maxIterations: Number.isNaN(maxIterations) ? 25 : maxIterations,
    runtime: meta.runtime ?? "model",
    eagerSkills: splitList(meta.eager_skills),
    ...(meta.skills !== undefined ? { skills: splitList(meta.skills) } : {}),
    requireCompletion: meta.require_completion === "true",
    authority: meta.authority === "true",
    ...(meta.final_verdict === "true" ? { finalVerdict: true } : {}),
    ...(meta.final_report === "true" ? { finalReport: true } : {}),
    network,
    ...(outputSchema ? { outputSchema } : {}),
    ...(avoidFamily ? { avoidFamily } : {}),
    ...(meta.repetition_warn !== undefined || meta.repetition_stop !== undefined
      ? {
          repetition: {
            warnAfter: intOr(meta.repetition_warn, 3),
            stopAfter: intOr(meta.repetition_stop, 5),
          },
        }
      : {}),
  };
}

/**
 * Carrega perfis de um ou mais roots, em camadas: o ÚLTIMO root a definir um
 * nome vence (mesma regra de `loadSkills`). ADR-0018: vanilla versionado primeiro,
 * customização do projeto por último. Root inexistente é ignorado.
 */
export function loadProfiles(roots: string | string[]): Record<string, AgentProfile> {
  const out: Record<string, AgentProfile> = {};
  for (const root of typeof roots === "string" ? [roots] : roots) {
    let isDir = false;
    try {
      isDir = statSync(root).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) continue;
    const rels = [...new Bun.Glob("*.md").scanSync(root)].sort();
    for (const rel of rels) {
      const path = join(root, rel);
      out[stem(path)] = fromFile(path);
    }
  }
  return out;
}

// paridade: reference/harness/subagents/profiles.py
// Perfis de agente. Um perfil é dados, não código: modelo + ferramentas + prompt.
// Um sub-agente é o MESMO loop rodando com outro perfil e um orçamento menor.
import { readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { parseFrontmatter } from "../skills/frontmatter.ts";

export interface AgentProfile {
  name: string;
  description: string;
  model: string | null; // null = usa o modelo default do config
  tools: string[];
  systemPrompt: string;
  maxIterations: number;
  runtime: string; // "model" (nosso loop) | "claude_agent" | "claude_api"
  eagerSkills: string[]; // contraste com catálogo lazy
  /** SPEC-0013 Q17.3: só encerra chamando `complete_task{summary}`. */
  requireCompletion?: boolean;
  /** SPEC-0013 Q16: limiares do detector de repetição (default em repetition.ts). */
  repetition?: { warnAfter: number; stopAfter: number };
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

function fromFile(path: string): AgentProfile {
  const { meta, body } = parseFrontmatter(readFileSync(path, "utf8"));
  const maxIterations = Number.parseInt(meta.max_iterations ?? "25", 10);
  return {
    name: meta.name || stem(path),
    description: meta.description ?? "",
    model: meta.model || null,
    tools: splitList(meta.tools),
    systemPrompt: body.trim(),
    maxIterations: Number.isNaN(maxIterations) ? 25 : maxIterations,
    runtime: meta.runtime ?? "model",
    eagerSkills: splitList(meta.eager_skills),
    requireCompletion: meta.require_completion === "true",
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

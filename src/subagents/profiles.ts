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
  };
}

export function loadProfiles(root: string): Record<string, AgentProfile> {
  let isDir = false;
  try {
    isDir = statSync(root).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) return {};
  const rels = [...new Bun.Glob("*.md").scanSync(root)].sort();
  const out: Record<string, AgentProfile> = {};
  for (const rel of rels) {
    const path = join(root, rel);
    out[stem(path)] = fromFile(path);
  }
  return out;
}

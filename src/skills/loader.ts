// paridade: reference/harness/skills/loader.py
// Skills = pastas com SKILL.md. Divulgação progressiva: só nome + descrição
// entram no system prompt; o corpo é carregado sob demanda por skill_open.
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Tool } from "../tools/registry.ts";
import { parseFrontmatter } from "./frontmatter.ts";

const MAX_DESCRIPTION = 400;

export interface Skill {
  name: string;
  description: string;
  path: string;
  body: string;
}

export function loadSkills(roots: string[]): Record<string, Skill> {
  const skills: Record<string, Skill> = {};
  for (const root of roots) {
    let isDir = false;
    try {
      isDir = statSync(root).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) continue;
    const rels = [...new Bun.Glob("*/SKILL.md").scanSync(root)].sort();
    for (const rel of rels) {
      const path = join(root, rel);
      const raw = readFileSync(path, "utf8");
      const { meta, body } = parseFrontmatter(raw);
      const name = meta.name || basename(dirname(path));
      const firstLine = body.trim().split("\n")[0] ?? "";
      const description = (meta.description || firstLine).slice(0, MAX_DESCRIPTION);
      skills[name] = { name, description, path, body };
    }
  }
  return skills;
}

export function catalog(skills: Record<string, Skill>): string {
  const entries = Object.values(skills);
  if (!entries.length) return "(nenhuma skill disponível)";
  return entries.map((s) => `- ${s.name}: ${s.description}`).join("\n");
}

export function skillTools(skills: Record<string, Skill>): Tool[] {
  const skillOpen = (args: Record<string, unknown>): string => {
    const name = String(args.name ?? "");
    const s = skills[name];
    if (!s)
      return `ERRO: skill '${name}' não existe. Disponíveis: ${JSON.stringify(Object.keys(skills).sort())}`;
    const dir = dirname(s.path);
    const extras = [...new Bun.Glob("**/*").scanSync({ cwd: dir, onlyFiles: true })]
      .filter((p) => basename(p) !== "SKILL.md")
      .sort();
    const tail = extras.length
      ? `\n\n[arquivos de apoio nesta skill: ${JSON.stringify(extras)}]`
      : "";
    return `# SKILL: ${s.name}\n(origem: ${s.path})\n\n${s.body}${tail}`;
  };
  return [
    {
      name: "skill_open",
      description:
        "Carrega o procedimento completo de uma skill listada no catálogo. " +
        "Use antes de executar tarefas que a skill cobre.",
      parameters: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
      },
      fn: skillOpen,
    },
  ];
}

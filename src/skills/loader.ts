// paridade: reference/harness/skills/loader.py
// Skills = pastas com SKILL.md. Divulgação progressiva: só nome + descrição
// entram no system prompt; o corpo é carregado sob demanda por skill_open.
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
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

// SPEC-0004 D7: o manifesto lista caminhos que o agente consegue abrir a partir do
// `projectRoot` — relativos a ele quando a skill mora dentro do projeto (abre com
// `read_file`), absolutos quando mora fora (`~/.hx/skills`), caso em que o sandbox
// de `read_file` não alcança e a leitura passa por `skill_open(name, file)`.
export function skillTools(
  skills: Record<string, Skill>,
  projectRoot: string = process.cwd(),
): Tool[] {
  const root = resolve(projectRoot);
  const insideProject = (abs: string): boolean => {
    const rel = relative(root, abs);
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  };
  const skillOpen = (args: Record<string, unknown>): string => {
    const name = String(args.name ?? "");
    const s = skills[name];
    if (!s)
      return `ERRO: skill '${name}' não existe. Disponíveis: ${JSON.stringify(Object.keys(skills).sort())}`;
    const dir = resolve(dirname(s.path));
    if (args.file !== undefined && args.file !== null && String(args.file) !== "") {
      const target = resolve(dir, String(args.file));
      const rel = relative(dir, target);
      if (rel === "" || rel.startsWith("..") || isAbsolute(rel))
        return `ERRO: '${String(args.file)}' está fora da pasta da skill '${name}'`;
      try {
        return readFileSync(target, "utf8");
      } catch {
        return `ERRO: arquivo de apoio não encontrado: ${String(args.file)}`;
      }
    }
    const extras = [...new Bun.Glob("**/*").scanSync({ cwd: dir, onlyFiles: true })]
      .filter((p) => basename(p) !== "SKILL.md")
      .sort();
    const inside = insideProject(dir);
    const shown = extras.map((p) => (inside ? relative(root, join(dir, p)) : join(dir, p)));
    const how = inside
      ? "caminhos relativos à raiz do projeto: abra com read_file, execute com run_command"
      : "skill fora do projeto: leia com skill_open(name, file=<caminho relativo à skill>)";
    const tail = extras.length
      ? `\n\n[arquivos de apoio nesta skill: ${JSON.stringify(shown)}]\n(${how})`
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
        properties: {
          name: { type: "string" },
          file: {
            type: "string",
            description: "Opcional: arquivo de apoio (relativo à pasta da skill) a ler.",
          },
        },
        required: ["name"],
      },
      fn: skillOpen,
    },
  ];
}

/** SPEC-0013 Q10: pares perfil→skill eager que não existem no catálogo carregado. */
export function missingEagerSkills(
  profiles: Record<string, { name: string; eagerSkills: string[] }>,
  skills: Record<string, Skill>,
): { agent: string; skill: string }[] {
  const out: { agent: string; skill: string }[] = [];
  for (const p of Object.values(profiles).sort((a, b) => a.name.localeCompare(b.name))) {
    for (const skill of p.eagerSkills) if (!skills[skill]) out.push({ agent: p.name, skill });
  }
  return out;
}

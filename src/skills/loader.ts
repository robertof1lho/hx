// paridade: reference/harness/skills/loader.py
// decisão: ADR-0002 (skills com divulgação progressiva)
// decisão: ADR-0033 (catálogo por perfil: `skills:`, `audience: operator`, sem `skill_open` = sem catálogo)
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
  /**
   * ADR-0033: `audience: operator` no frontmatter — skill do operador (Claude Code, Codex, `hx`
   * CLI), fora do `<available_skills>` dos agentes do run, salvo perfil que a liste em `skills:`.
   */
  audience?: "operator";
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
      skills[name] = {
        name,
        description,
        path,
        body,
        ...(meta.audience === "operator" ? { audience: "operator" as const } : {}),
      };
    }
  }
  return skills;
}

export function catalog(skills: Record<string, Skill>): string {
  const entries = Object.values(skills);
  if (!entries.length) return "(no skills available)";
  return entries.map((s) => `- ${s.name}: ${s.description}`).join("\n");
}

/**
 * ADR-0033: o que do perfil decide o catálogo que ele vê. `skills` ausente = todas as skills do
 * run (menos as `audience: operator`); presente = só as listadas (vazia = nenhuma).
 */
export interface SkillViewer {
  tools: readonly string[];
  runtime: string;
  skills?: readonly string[];
  /** Skills que o perfil já recebe inteiras no prompt: não repetem no catálogo dele. */
  eagerSkills?: readonly string[];
}

/**
 * ADR-0033 (X4): perfil do loop do hx com lista explícita de ferramentas sem `skill_open` não
 * abre skill nenhuma, então não recebe catálogo. Lista vazia (o registry inteiro) e runtimes
 * externos seguem como antes.
 */
export function canOpenSkills(viewer: SkillViewer): boolean {
  return viewer.runtime !== "model" || !viewer.tools.length || viewer.tools.includes("skill_open");
}

/** ADR-0033 (X2): as skills que entram no `<available_skills>` de quem vê; sem perfil, o padrão.
 *  As eager do perfil ficam de fora: o corpo delas já está no prompt. */
export function visibleSkills(
  skills: Record<string, Skill>,
  viewer?: SkillViewer,
): Record<string, Skill> {
  if (viewer && !canOpenSkills(viewer)) return {};
  const listed = viewer?.skills;
  const eager = viewer?.eagerSkills ?? [];
  const out: Record<string, Skill> = {};
  for (const s of Object.values(skills)) {
    if (eager.includes(s.name)) continue;
    if (listed ? listed.includes(s.name) : s.audience !== "operator") out[s.name] = s;
  }
  return out;
}

/** O bloco `<available_skills>` de quem vê; vazio quando o perfil não abre skills ou não teria
 *  nada a listar (o padrão, sem perfil, sai sempre: é o que `scopeCatalog` troca). */
export function catalogBlock(skills: Record<string, Skill>, viewer?: SkillViewer): string {
  if (viewer && !canOpenSkills(viewer)) return "";
  const visible = visibleSkills(skills, viewer);
  if (viewer && Object.keys(visible).length === 0) return "";
  return `<available_skills>\n${catalog(visible)}\n</available_skills>`;
}

const CATALOG_RE = /(^|\n)<available_skills>\n[\s\S]*?\n<\/available_skills>(?=\n|$)/;

/**
 * ADR-0033: o contexto estável do run é montado uma vez, com o catálogo padrão; cada agente
 * recebe o seu. Troca o primeiro bloco `<available_skills>` em começo de linha (o que
 * `ProjectContext.block` emite, depois das instruções e do CONTEXT.md) pelo de `viewer`, ou o
 * tira junto com o separador quando o perfil não abre skills. Sem bloco, devolve o texto igual.
 */
export function scopeCatalog(
  context: string,
  skills: Record<string, Skill>,
  viewer: SkillViewer,
): string {
  const m = CATALOG_RE.exec(context);
  if (!m) return context;
  const start = m.index + (m[1] ?? "").length;
  const end = m.index + m[0].length;
  const block = catalogBlock(skills, viewer);
  if (block) return context.slice(0, start) + block + context.slice(end);
  const before = context.slice(0, start).replace(/\n+$/, "");
  const after = context.slice(end).replace(/^\n+/, "");
  return before && after ? `${before}\n\n${after}` : before + after;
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
      return `ERROR: skill '${name}' does not exist. Available: ${JSON.stringify(Object.keys(skills).sort())}`;
    const dir = resolve(dirname(s.path));
    if (args.file !== undefined && args.file !== null && String(args.file) !== "") {
      const target = resolve(dir, String(args.file));
      const rel = relative(dir, target);
      if (rel === "" || rel.startsWith("..") || isAbsolute(rel))
        return `ERROR: '${String(args.file)}' is outside the folder of skill '${name}'; pass a path relative to that folder.`;
      try {
        return readFileSync(target, "utf8");
      } catch {
        return `ERROR: support file not found: ${String(args.file)}; call skill_open with only the name to list the skill's files.`;
      }
    }
    const extras = [...new Bun.Glob("**/*").scanSync({ cwd: dir, onlyFiles: true })]
      .filter((p) => basename(p) !== "SKILL.md")
      .sort();
    const inside = insideProject(dir);
    const shown = extras.map((p) => (inside ? relative(root, join(dir, p)) : join(dir, p)));
    const how = inside
      ? "paths relative to the project root: open with read_file, run with run_command"
      : "skill outside the project: read with skill_open(name, file=<path relative to the skill>)";
    const tail = extras.length
      ? `\n\n[support files in this skill: ${JSON.stringify(shown)}]\n(${how})`
      : "";
    return `# SKILL: ${s.name}\n(source: ${s.path})\n\n${s.body}${tail}`;
  };
  return [
    {
      name: "skill_open",
      description:
        "Load the full procedure of a skill from the skill catalog. " +
        "Call it before starting work the skill covers, then follow its steps.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Skill name, as listed in the catalog." },
          file: {
            type: "string",
            description: "Optional: support file to read, relative to the skill's folder.",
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

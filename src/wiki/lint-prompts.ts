// Lint determinístico de skills (`.ai/skills/<nome>/`) e perfis (`.ai/agents/*.md`), as regras
// de escrita de skills da RESEARCH-0004 (fonte: guia de boas práticas de Agent Skills da
// Anthropic): `name` ≤ 64 caracteres em minúsculas/dígitos/hífen e sem palavra reservada,
// `description` não vazia, ≤ 1024 caracteres, sem tag XML e com a cláusula "Use when", corpo
// abaixo de 500 linhas, referências a um nível só (arquivo de apoio não aponta para outro) e
// sumário no topo de arquivo com mais de 100 linhas. Perfis têm ainda o `tools:` conferido contra
// a lista estática de `src/tools/catalog.ts`. Roda dentro do `hx wiki lint`.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { parseFrontmatter } from "../skills/frontmatter.ts";
import { isKnownProfileTool } from "../tools/catalog.ts";
import type { Finding } from "./lint.ts";

/** Corte da descrição no catálogo de skills (`MAX_DESCRIPTION` em `src/skills/loader.ts`). */
export const CATALOG_DESCRIPTION_LIMIT = 400;

const MAX_NAME = 64;
const MAX_DESCRIPTION = 1024;
const MAX_BODY_LINES = 500; // o corpo fica abaixo disso
const SUMMARY_FROM_LINES = 100; // acima disso, o arquivo abre com um sumário
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const RESERVED = ["anthropic", "claude"];
const XML_TAG = /<\/?[A-Za-z][^>]*>/;
const USE_WHEN = /\bUse when\b/;
const SUMMARY_HEADING = /^#{2,3}\s+(contents|table of contents|summary|sumário|conteúdo|índice)\b/i;
const SECTION_HEADING = /^#{2,3}\s/;

function lineCount(text: string): number {
  if (text === "") return 0;
  const n = text.split("\n").length;
  return text.endsWith("\n") ? n - 1 : n;
}

/** O primeiro título `##`/`###` do arquivo é o sumário. */
function hasSummary(text: string): boolean {
  let inFence = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("```")) inFence = !inFence;
    if (inFence || !SECTION_HEADING.test(line)) continue;
    return SUMMARY_HEADING.test(line);
  }
  return false;
}

function listFiles(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const abs = join(dir, entry);
    const rel = prefix ? `${prefix}/${entry}` : entry;
    if (statSync(abs).isDirectory()) out.push(...listFiles(abs, rel));
    else out.push(rel);
  }
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Cita `rel` como caminho: entre crases, aspas, num link markdown ou num `file=`. */
function mentions(text: string, rel: string): boolean {
  return new RegExp(`(?:^|[\`"'(/=\\s])${escapeRe(rel)}(?:$|[\`"')#\\s,.;:])`, "m").test(text);
}

export function lintPrompts(root: string): Finding[] {
  const findings: Finding[] = [];
  const add = (rule: string, severity: Finding["severity"], path: string, message: string) => {
    findings.push({ rule, severity, path, message });
  };

  /** Regras comuns a SKILL.md e perfil: frontmatter, nome, descrição, corpo e sumário. */
  const checkPromptFile = (path: string, text: string, expectedName: string): void => {
    const { meta, body } = parseFrontmatter(text);
    const missing = ["name", "description"].filter((k) => !meta[k]);
    if (missing.length > 0) {
      add("frontmatter-incompleto", "error", path, `faltam no frontmatter: ${missing.join(", ")}`);
    }
    const name = meta.name ?? "";
    if (name) {
      const problems = [
        name.length > MAX_NAME ? `mais de ${MAX_NAME} caracteres` : null,
        NAME_RE.test(name) ? null : "use só minúsculas, dígitos e hífen",
        RESERVED.some((w) => name.includes(w)) ? `palavra reservada (${RESERVED.join("/")})` : null,
        name === expectedName
          ? null
          : `difere de '${expectedName}', o nome pelo qual o hx o carrega`,
      ].filter((p): p is string => p !== null);
      if (problems.length > 0) {
        add("nome-invalido", "error", path, `name '${name}': ${problems.join("; ")}`);
      }
    }
    const desc = meta.description ?? "";
    if (desc) {
      if (desc.length > MAX_DESCRIPTION) {
        add(
          "descricao-invalida",
          "error",
          path,
          `description com ${desc.length} caracteres (> ${MAX_DESCRIPTION})`,
        );
      } else if (desc.length > CATALOG_DESCRIPTION_LIMIT) {
        add(
          "descricao-truncada",
          "warning",
          path,
          `description com ${desc.length} caracteres; o catálogo do hx corta em ${CATALOG_DESCRIPTION_LIMIT}`,
        );
      }
      if (XML_TAG.test(desc)) {
        add("descricao-invalida", "error", path, "description contém tag XML");
      }
      if (!USE_WHEN.test(desc)) {
        add(
          "use-when-ausente",
          "error",
          path,
          'description não diz quando usar: inclua "Use when …; when …"',
        );
      }
    }
    const bodyLines = lineCount(body);
    if (bodyLines >= MAX_BODY_LINES) {
      add(
        "corpo-longo",
        "error",
        path,
        `corpo com ${bodyLines} linhas (mantenha abaixo de ${MAX_BODY_LINES}); mova ramos para arquivos de apoio`,
      );
    }
    checkSummary(path, text);
  };

  const checkSummary = (path: string, text: string): void => {
    const total = lineCount(text);
    if (total > SUMMARY_FROM_LINES && !hasSummary(text)) {
      add(
        "sumario-ausente",
        "error",
        path,
        `${total} linhas (> ${SUMMARY_FROM_LINES}) sem sumário: a primeira seção deve ser "## Contents" com os títulos`,
      );
    }
  };

  /** Ferramenta fora do registro derruba o run ao montar o subconjunto do perfil (`subset`). */
  const checkProfileTools = (path: string, text: string): void => {
    const tools = (parseFrontmatter(text).meta.tools ?? "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const unknown = tools.filter((t) => !isKnownProfileTool(t));
    if (unknown.length > 0) {
      add(
        "ferramenta-desconhecida",
        "error",
        path,
        `tools: lista ferramenta que o hx não registra: ${unknown.join(", ")} (veja src/tools/catalog.ts)`,
      );
    }
  };

  const skillsDir = join(root, ".ai", "skills");
  if (existsSync(skillsDir)) {
    for (const dirName of readdirSync(skillsDir).sort()) {
      const dir = join(skillsDir, dirName);
      if (!statSync(dir).isDirectory() || !existsSync(join(dir, "SKILL.md"))) continue;
      const base = `.ai/skills/${dirName}`;
      checkPromptFile(`${base}/SKILL.md`, readFileSync(join(dir, "SKILL.md"), "utf-8"), dirName);
      const support = listFiles(dir).filter((rel) => rel !== "SKILL.md");
      for (const rel of support.filter((r) => r.endsWith(".md"))) {
        const text = readFileSync(join(dir, rel), "utf-8");
        checkSummary(`${base}/${rel}`, text);
        const nested = support.filter((other) => other !== rel && mentions(text, other));
        if (nested.length > 0) {
          add(
            "referencia-aninhada",
            "error",
            `${base}/${rel}`,
            `aponta para ${nested.join(", ")}; referências ficam a um nível — aponte a partir do SKILL.md`,
          );
        }
      }
    }
  }

  const agentsDir = join(root, ".ai", "agents");
  if (existsSync(agentsDir)) {
    for (const file of readdirSync(agentsDir).sort()) {
      if (!file.endsWith(".md")) continue;
      const text = readFileSync(join(agentsDir, file), "utf-8");
      checkPromptFile(`.ai/agents/${file}`, text, basename(file, ".md"));
      checkProfileTools(`.ai/agents/${file}`, text);
    }
  }
  return findings;
}

// Página da feature (SPEC-0016 D4/L3): `docs/features/SPEC-NNNN-<slug>.md`, uma por spec.
// Os blocos entre `<!-- hx:gerado:<bloco> -->` e `<!-- /hx:gerado:<bloco> -->` são gerados
// por código a partir dos runs da spec (`report.json.spec`, `events.jsonl`) e do git; só o
// Summary, o Changelog entry e os Open items são texto livre (do agente ou de um humano).
// `--check` confere que os blocos batem com uma renderização nova, como `index --check`.
// Também mora aqui o arquivamento (D5): status da spec e entrada no `CHANGELOG.md`.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FEATURES_DIR, type WikiDoc, loadDocs } from "./docs.ts";
import { type CriteriaTable, criteriaTable } from "./gate.ts";
import { INDEX_PATH } from "./index-gen.ts";
import { LOG_PATH } from "./log.ts";

/** Roda `git <args>` na raiz do projeto; null quando o git falha. Injetável nos testes. */
export type GitRunner = (args: string[]) => string | null;

export function defaultGit(root: string): GitRunner {
  return (args) => {
    try {
      const r = Bun.spawnSync(["git", "-c", "core.quotePath=false", ...args], {
        cwd: root,
        windowsHide: true,
      });
      return r.exitCode === 0 ? r.stdout.toString() : null;
    } catch {
      return null;
    }
  };
}

export const BLOCKS = [
  "criterios",
  "runs",
  "portoes",
  "diff",
  "testes",
  "adrs",
  "glossario",
  "paginas",
] as const;
export type BlockName = (typeof BLOCKS)[number];

const BLOCK_TITLE: Record<BlockName, string> = {
  criterios: "Criteria and evidence",
  runs: "Runs",
  portoes: "Gates",
  diff: "Diff",
  testes: "Tests added",
  adrs: "ADRs",
  glossario: "Glossary",
  paginas: "Affected pages",
};

/** As três seções que o agente escreve (D4), na ordem da página. */
export const AGENT_SECTIONS = ["Summary", "Changelog entry", "Open items"] as const;
export type AgentSectionName = (typeof AGENT_SECTIONS)[number];
export type AgentSections = Partial<Record<AgentSectionName, string>>;

/** Títulos das mesmas seções nas páginas e respostas em português (antes de 2026-10-14). */
const SECTION_ALIASES: Record<AgentSectionName, string[]> = {
  Summary: ["Resumo"],
  "Changelog entry": ["Entrada de changelog"],
  "Open items": ["Pendências"],
};

const PLACEHOLDER = "_To be filled (DOCUMENT phase of `hx implement --spec`, or by hand)._";
/** Runs mostrados na tabela; os totais cobrem todos (SPEC-0016 §5). */
const LAST_RUNS = 10;

export interface RunRecord {
  runId: string;
  outcome: string;
  phases: string[];
  correctionLoops: number;
  review: string | null;
  usd: number;
  baseCommit: string | null;
  /** Última validação (`validation` do events.jsonl, senão a do report). */
  validation: string | null;
  validationPassed: boolean | null;
  wikiGate: boolean | null;
  impact: string[];
}

export interface FeatureOptions {
  /** Pasta dos runs; padrão `<root>/.ai/runs`. */
  runsDir?: string;
  git?: GitRunner;
  now?: Date;
  /** O run em andamento (o report.json dele ainda não existe quando o DOCUMENT roda). */
  current?: RunRecord;
}

interface DiffRow {
  path: string;
  added: number | null;
  removed: number | null;
  status: string;
}

export interface FeatureData {
  spec: WikiDoc;
  path: string;
  criteria: CriteriaTable | null;
  runs: RunRecord[];
  baseCommit: string | null;
  diff: DiffRow[] | null;
  adrs: { created: string[]; cited: string[] };
  docs: WikiDoc[];
}

// ---------- coleta ----------

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function readJsonl(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) return [];
  const out: Record<string, unknown>[] = [];
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      out.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // linha parcial (run interrompido): ignora
    }
  }
  return out;
}

/** Eventos `validation`, `wiki_gate` e `wiki_impact` do run (o último de cada vence). */
export function runEvents(
  runDir: string,
): Pick<RunRecord, "validation" | "validationPassed" | "wikiGate" | "impact"> {
  let validation: string | null = null;
  let validationPassed: boolean | null = null;
  let wikiGate: boolean | null = null;
  const impact = new Set<string>();
  for (const ev of readJsonl(join(runDir, "events.jsonl"))) {
    if (ev.kind === "validation") {
      validation = typeof ev.summary === "string" ? ev.summary : validation;
      validationPassed = typeof ev.passed === "boolean" ? ev.passed : validationPassed;
    } else if (ev.kind === "wiki_gate" && typeof ev.passed === "boolean") {
      wikiGate = ev.passed;
    } else if (ev.kind === "wiki_impact" && Array.isArray(ev.pages)) {
      for (const p of ev.pages) if (typeof p === "string") impact.add(p);
    }
  }
  return { validation, validationPassed, wikiGate, impact: [...impact].sort() };
}

function usdOf(spend: unknown): number {
  if (!spend || typeof spend !== "object") return 0;
  const s = spend as Record<string, unknown>;
  return num(s.usdEquivalent ?? s.usd);
}

/** Runs cujo `report.json.spec` é a spec, em ordem de runId (o prefixo é o carimbo). */
export function specRuns(runsDir: string, specId: string): RunRecord[] {
  if (!existsSync(runsDir)) return [];
  const out: RunRecord[] = [];
  for (const entry of readdirSync(runsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(runsDir, entry.name);
    const reportPath = join(dir, "report.json");
    if (!existsSync(reportPath)) continue;
    let report: Record<string, unknown>;
    try {
      report = JSON.parse(readFileSync(reportPath, "utf-8")) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (report.spec !== specId) continue;
    const ev = runEvents(dir);
    const review = report.review as { status?: unknown } | undefined;
    out.push({
      runId: typeof report.runId === "string" ? report.runId : entry.name,
      outcome: typeof report.outcome === "string" ? report.outcome : "?",
      phases: Array.isArray(report.phases)
        ? report.phases.filter((p): p is string => typeof p === "string")
        : [],
      correctionLoops: num(report.correctionLoops),
      review: typeof review?.status === "string" ? review.status : null,
      usd: usdOf(report.spend),
      baseCommit: typeof report.baseCommit === "string" ? report.baseCommit : null,
      ...ev,
      validation:
        ev.validation ?? (typeof report.validation === "string" ? report.validation : null),
    });
  }
  return out.sort((a, b) => a.runId.localeCompare(b.runId));
}

/** Arquivos que não entram no diff da feature: a própria página e o que a wiki deriva. */
function excluded(path: string, self: string): boolean {
  return path === self || path === INDEX_PATH || path === LOG_PATH || path.startsWith(".ai/runs/");
}

function lineTotal(root: string, path: string): number | null {
  try {
    const text = readFileSync(join(root, path), "utf-8");
    if (text === "") return 0;
    return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  } catch {
    return null;
  }
}

/** Diff da árvore de trabalho contra `base`, com os não rastreados como adicionados: o mesmo
 *  resultado antes e depois do commit do trabalho, para o `--check` não envelhecer à toa. */
export function workingDiff(
  root: string,
  git: GitRunner,
  base: string,
  self: string,
): DiffRow[] | null {
  const numstat = git(["diff", "--no-renames", "--numstat", base, "--"]);
  const names = git(["diff", "--no-renames", "--name-status", base, "--"]);
  const untracked = git(["ls-files", "--others", "--exclude-standard"]);
  if (numstat === null || names === null || untracked === null) return null;
  const status = new Map<string, string>();
  for (const line of names.split("\n")) {
    const [st, path] = line.split("\t");
    if (st && path) status.set(path, st.charAt(0));
  }
  const rows = new Map<string, DiffRow>();
  for (const line of numstat.split("\n")) {
    const [a, r, path] = line.split("\t");
    if (!path || excluded(path, self)) continue;
    rows.set(path, {
      path,
      added: a === "-" ? null : Number(a),
      removed: r === "-" ? null : Number(r),
      status: status.get(path) ?? "M",
    });
  }
  for (const path of untracked.split("\n").map((p) => p.trim())) {
    if (path === "" || excluded(path, self) || path === ".ai-jail" || rows.has(path)) continue;
    rows.set(path, { path, added: lineTotal(root, path), removed: 0, status: "A" });
  }
  return [...rows.values()].sort((a, b) => a.path.localeCompare(b.path));
}

export function featurePathFor(spec: WikiDoc): string {
  return `${FEATURES_DIR}/${spec.path.split("/").pop() ?? `${spec.id}.md`}`;
}

function findSpec(docs: WikiDoc[], specId: string): WikiDoc {
  if (!/^SPEC-\d{4}$/.test(specId)) throw new Error(`id de spec inválido '${specId}'`);
  const spec = docs.find((d) => d.kind === "spec" && d.id === specId);
  if (!spec) throw new Error(`${specId} não existe em docs/spec/`);
  return spec;
}

const ADR_ID = /\bADR-\d{4}\b/g;

export function collectFeature(
  root: string,
  specId: string,
  opts: FeatureOptions = {},
): FeatureData {
  const docs = loadDocs(root);
  const spec = findSpec(docs, specId);
  const path = featurePathFor(spec);
  const git = opts.git ?? defaultGit(root);
  const runs = specRuns(opts.runsDir ?? join(root, ".ai/runs"), specId).filter(
    (r) => r.runId !== opts.current?.runId,
  );
  if (opts.current) runs.push(opts.current);
  runs.sort((a, b) => a.runId.localeCompare(b.runId));
  const baseCommit = runs.find((r) => r.baseCommit)?.baseCommit ?? null;
  const diff = baseCommit ? workingDiff(root, git, baseCommit, path) : null;
  const adrDocs = new Map(
    docs.filter((d) => d.kind === "adr" && d.id).map((d) => [d.path, d.id as string]),
  );
  const created = (diff ?? [])
    .filter((r) => r.status === "A" && adrDocs.has(r.path))
    .map((r) => adrDocs.get(r.path) as string);
  const known = new Set(adrDocs.values());
  const header = [spec.status ?? "", ...Object.values(spec.fields)].join(" ");
  const cited = [...new Set([...`${header}\n${spec.body}`.matchAll(ADR_ID)].map((m) => m[0]))]
    .filter((id) => known.has(id) && !created.includes(id))
    .sort();
  return {
    spec,
    path,
    criteria: criteriaTable(spec.body),
    runs,
    baseCommit,
    diff,
    adrs: { created: [...new Set(created)].sort(), cited },
    docs,
  };
}

// ---------- renderização ----------

function cell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim() || "—";
}

function rowsOrNone(header: string[], rows: string[][], none: string): string {
  if (rows.length === 0) return none;
  return [
    `| ${header.join(" | ")} |`,
    `|${header.map(() => "---").join("|")}|`,
    ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`),
  ].join("\n");
}

const NO_BASE =
  "_No base commit: no run with `--spec` recorded a `baseCommit` (or git did not answer)._";

function changes(d: FeatureData, keep: (r: DiffRow) => boolean, none: string): string {
  if (!d.diff) return NO_BASE;
  return rowsOrNone(
    ["File", "Status", "+", "−"],
    d.diff
      .filter(keep)
      .map((r) => [
        `\`${r.path}\``,
        r.status,
        String(r.added ?? "bin"),
        String(r.removed ?? "bin"),
      ]),
    none,
  );
}

const GLOSSARY = (p: string) =>
  p === ".ai/CONTEXT.md" || p.startsWith(".ai/contexts/") || p.startsWith("docs/domain/");

export function renderBlocks(d: FeatureData): Record<BlockName, string> {
  const shown = d.runs.slice(-LAST_RUNS);
  const usd = d.runs.reduce((sum, r) => sum + r.usd, 0);
  const done = d.runs.filter((r) => r.outcome.startsWith("completed")).length;
  const loops = d.runs.reduce((sum, r) => sum + r.correctionLoops, 0);
  const runsHead =
    d.runs.length === 0
      ? "_No run with `--spec` recorded in `.ai/runs/`._"
      : `${d.runs.length} run(s), ${done} completed, ${loops} correction(s), US$ ${usd.toFixed(4)} in total${d.runs.length > shown.length ? `; last ${shown.length} below` : ""}.`;
  const total = d.diff
    ? d.diff.reduce((acc, r) => ({ a: acc.a + (r.added ?? 0), r: acc.r + (r.removed ?? 0) }), {
        a: 0,
        r: 0,
      })
    : null;
  const pages = new Set<string>(d.runs.flatMap((r) => r.impact));
  for (const r of d.diff ?? []) if (r.path.startsWith("docs/")) pages.add(r.path);
  const yesNo = (v: boolean | null) => (v === null ? "—" : v ? "ok" : "failed");
  return {
    criterios: d.criteria
      ? rowsOrNone(
          ["#", "Criterion", "State", "Evidence"],
          d.criteria.rows.map((r) => [r.id, r.criterion, r.state, r.evidence]),
          "_The spec's criteria table is empty._",
        )
      : "_The spec has no criteria table._",
    runs:
      d.runs.length === 0
        ? runsHead
        : `${runsHead}\n\n${rowsOrNone(
            ["Run", "Outcome", "Phases", "Corrections", "Review", "US$"],
            shown.map((r) => [
              `\`${r.runId}\``,
              r.outcome,
              r.phases.join(" → "),
              String(r.correctionLoops),
              r.review ?? "—",
              r.usd.toFixed(4),
            ]),
            "",
          )}`,
    portoes: rowsOrNone(
      ["Run", "Validation", "Gates", "Wiki"],
      shown.map((r) => [
        `\`${r.runId}\``,
        yesNo(r.validationPassed),
        r.validation ?? "—",
        yesNo(r.wikiGate),
      ]),
      "_No run recorded gates._",
    ),
    diff: d.diff
      ? `Base \`${d.baseCommit}\` → working tree: ${d.diff.length} file(s), +${total?.a ?? 0} −${total?.r ?? 0}.\n\n${changes(d, () => true, "_No changes._")}`
      : NO_BASE,
    testes: d.diff
      ? rowsOrNone(
          ["Test"],
          d.diff
            .filter((r) => r.status === "A" && r.path.startsWith("test/"))
            .map((r) => [`\`${r.path}\``]),
          "_No new test file._",
        )
      : NO_BASE,
    adrs:
      d.adrs.created.length + d.adrs.cited.length === 0
        ? "_No ADR created or cited._"
        : [
            ...(d.adrs.created.length ? [`- Created: ${d.adrs.created.join(", ")}`] : []),
            ...(d.adrs.cited.length ? [`- Cited by the spec: ${d.adrs.cited.join(", ")}`] : []),
          ].join("\n"),
    glossario: changes(d, (r) => GLOSSARY(r.path), "_No glossary changes._"),
    paginas:
      pages.size === 0
        ? "_No wiki page affected._"
        : [...pages]
            .sort()
            .map((p) => `- \`${p}\``)
            .join("\n"),
  };
}

function open(name: string): string {
  return `<!-- hx:gerado:${name} -->`;
}
function close(name: string): string {
  return `<!-- /hx:gerado:${name} -->`;
}
function wrap(name: BlockName, content: string): string {
  return `${open(name)}\n${content}\n${close(name)}`;
}

function blockRe(name: string): RegExp {
  return new RegExp(`${open(name)}\\n([\\s\\S]*?)\\n?${close(name)}`);
}

/** Conteúdo atual de cada bloco gerado da página (ausente = não existe). */
export function readBlocks(text: string): Partial<Record<BlockName, string>> {
  const out: Partial<Record<BlockName, string>> = {};
  for (const name of BLOCKS) {
    const m = blockRe(name).exec(text);
    if (m) out[name] = m[1] ?? "";
  }
  return out;
}

function specTitle(spec: WikiDoc): string {
  return (spec.title ?? spec.id ?? "").replace(/^SPEC-\d{4}\s*[:—–-]\s*/, "");
}

/** Modelo FEATURE (SPEC-0016 D4): cabeçalho, três seções livres e os blocos gerados. */
export function renderFeaturePage(
  d: FeatureData,
  sections: AgentSections = {},
  now: Date = new Date(),
): string {
  const blocks = renderBlocks(d);
  const specFile = d.spec.path.split("/").pop() ?? "";
  const out = [
    `# Feature ${d.spec.id} — ${specTitle(d.spec)}`,
    "",
    `- **Spec:** [${d.spec.id}](../spec/${specFile})`,
    "- **Status:** current",
    `- **Date:** ${now.toISOString().slice(0, 10)}`,
    "",
    `<!-- The hx:gerado blocks come from \`hx wiki feature ${d.spec.id}\` (runs and git); do not edit them by hand: \`--check\` compares them. -->`,
    "",
  ];
  for (const name of AGENT_SECTIONS) {
    out.push(`## ${name}`, "", (sections[name] ?? "").trim() || PLACEHOLDER, "");
  }
  for (const name of BLOCKS) out.push(`## ${BLOCK_TITLE[name]}`, "", wrap(name, blocks[name]), "");
  return `${out.join("\n").trimEnd()}\n`;
}

/** Troca só os blocos gerados; o resto (cabeçalho, seções livres) fica como está. */
export function refreshBlocks(text: string, d: FeatureData): string {
  const blocks = renderBlocks(d);
  let out = text;
  for (const name of BLOCKS) {
    const re = blockRe(name);
    if (re.test(out)) out = out.replace(re, () => wrap(name, blocks[name]));
    else out = `${out.trimEnd()}\n\n## ${BLOCK_TITLE[name]}\n\n${wrap(name, blocks[name])}\n`;
  }
  return out;
}

/** Troca o corpo de uma seção `## <nome>` (ou de um dos `aliases`, até a próxima `## `), ou a
 *  acrescenta como `## <nome>`. */
export function replaceSection(
  text: string,
  name: string,
  body: string,
  aliases: readonly string[] = [],
): string {
  const lines = text.split("\n");
  const heads = new Set([name, ...aliases].map((n) => `## ${n}`));
  const start = lines.findIndex((l) => heads.has(l.trim()));
  if (start < 0) return `${text.trimEnd()}\n\n## ${name}\n\n${body.trim()}\n`;
  let end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  if (end < 0) end = lines.length;
  return [...lines.slice(0, start + 1), "", body.trim(), "", ...lines.slice(end)].join("\n");
}

function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

/** As três seções na resposta do agente (`## Summary`, …, ou os títulos em português); o
 *  que faltar fica de fora. */
export function parseAgentSections(text: string): AgentSections {
  const out: AgentSections = {};
  const parts = text.split(/^#{2,3}\s+/m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf("\n");
    const head = fold(nl < 0 ? part : part.slice(0, nl)).replace(/[:*]/g, "");
    const body = nl < 0 ? "" : part.slice(nl + 1).trim();
    const name = AGENT_SECTIONS.find((s) =>
      [s, ...SECTION_ALIASES[s]].some((alias) => head.startsWith(fold(alias))),
    );
    if (name && body !== "") out[name] = body;
  }
  return out;
}

export interface WriteResult {
  path: string;
  created: boolean;
  content: string;
}

/** `hx wiki feature`: cria a página (modelo completo) ou só renova os blocos gerados;
 *  `sections` (do DOCUMENT) substitui as seções livres. */
export function writeFeature(
  root: string,
  specId: string,
  opts: FeatureOptions & { sections?: AgentSections } = {},
): WriteResult {
  const d = collectFeature(root, specId, opts);
  const abs = join(root, d.path);
  const created = !existsSync(abs);
  let content = created
    ? renderFeaturePage(d, opts.sections, opts.now)
    : refreshBlocks(readFileSync(abs, "utf-8"), d);
  if (!created) {
    for (const name of AGENT_SECTIONS) {
      const body = opts.sections?.[name];
      if (body?.trim()) content = replaceSection(content, name, body, SECTION_ALIASES[name]);
    }
  }
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  return { path: d.path, created, content };
}

export interface CheckResult {
  ok: boolean;
  path: string;
  /** Blocos ausentes ou diferentes da renderização nova. */
  stale: BlockName[];
}

/** `hx wiki feature --check`: os blocos gerados batem com uma renderização nova? */
export function checkFeature(root: string, specId: string, opts: FeatureOptions = {}): CheckResult {
  const d = collectFeature(root, specId, opts);
  const abs = join(root, d.path);
  if (!existsSync(abs)) return { ok: false, path: d.path, stale: [...BLOCKS] };
  const current = readBlocks(readFileSync(abs, "utf-8"));
  const fresh = renderBlocks(d);
  const stale = BLOCKS.filter((name) => current[name] !== fresh[name]);
  return { ok: stale.length === 0, path: d.path, stale };
}

// ---------- arquivamento (SPEC-0016 D5) ----------

/** Categorias do Keep a Changelog (pt-BR), com os nomes em inglês aceitos na entrada. */
const CATEGORY: Record<string, string> = {
  adicionado: "Adicionado",
  added: "Adicionado",
  modificado: "Modificado",
  alterado: "Modificado",
  changed: "Modificado",
  obsoleto: "Obsoleto",
  deprecated: "Obsoleto",
  removido: "Removido",
  removed: "Removido",
  corrigido: "Corrigido",
  fixed: "Corrigido",
  seguranca: "Segurança",
  security: "Segurança",
};

export interface ChangelogEntry {
  category: string;
  line: string;
}

/** `Categoria: linha` (primeira linha não vazia); categoria desconhecida vira Modificado. */
export function parseChangelogEntry(text: string, fallback: string): ChangelogEntry {
  const first = text
    .split("\n")
    .map((l) => l.trim().replace(/^[-*]\s+/, ""))
    .find((l) => l !== "" && !l.startsWith("_A preencher") && !l.startsWith("_To be filled"));
  if (!first) return { category: "Modificado", line: fallback };
  const m = /^\**\s*([\p{L}]+)\s*\**\s*[:—–-]\s*\**\s*(.+)$/u.exec(first);
  const category = m ? CATEGORY[fold(m[1] ?? "")] : undefined;
  if (m && category) return { category, line: (m[2] ?? "").trim() };
  return { category: "Modificado", line: first };
}

export const CHANGELOG_PATH = "CHANGELOG.md";
const CHANGELOG_HEADER = `# Changelog

Mudanças relevantes do projeto, no formato do [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/).

`;

/** Acrescenta `- linha` sob `## [Unreleased]` → `### Categoria` (idempotente). */
export function appendChangelog(root: string, entry: ChangelogEntry): boolean {
  const abs = join(root, CHANGELOG_PATH);
  const text = existsSync(abs) ? readFileSync(abs, "utf-8") : CHANGELOG_HEADER;
  const bullet = `- ${entry.line.replace(/\s+/g, " ").trim()}`;
  const lines = text.replace(/\n+$/, "").split("\n");
  let start = lines.findIndex((l) => /^## \[Unreleased\]/i.test(l.trim()));
  if (start < 0) {
    const firstRelease = lines.findIndex((l) => l.startsWith("## "));
    const at = firstRelease < 0 ? lines.length : firstRelease;
    lines.splice(at, 0, ...(at > 0 && lines[at - 1] !== "" ? [""] : []), "## [Unreleased]", "");
    start = lines.findIndex((l) => /^## \[Unreleased\]/i.test(l.trim()));
  }
  let end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  if (end < 0) end = lines.length;
  const section = lines.slice(start, end);
  if (section.some((l) => l.trim() === bullet)) return false;
  const cat = section.findIndex((l) => l.trim() === `### ${entry.category}`);
  if (cat >= 0) {
    let at = start + cat + 1;
    while (at < end && !lines[at]?.startsWith("#")) at++;
    while (at > start + cat + 1 && (lines[at - 1] ?? "").trim() === "") at--;
    lines.splice(at, 0, bullet);
  } else {
    let at = end;
    while (at > start + 1 && (lines[at - 1] ?? "").trim() === "") at--;
    lines.splice(at, 0, "", `### ${entry.category}`, bullet);
  }
  const out = lines.join("\n").replace(/\n{3,}/g, "\n\n");
  writeFileSync(abs, `${out}\n`);
  return true;
}

/** Status de arquivamento: `implemented (feature: docs/features/…; commit X)`. */
export function archivedStatus(key: "implemented" | "partial", feature: string, sha: string) {
  return `${key} (feature: ${feature}; commit ${sha})`;
}

/** Troca a linha `- **Status:**` do cabeçalho da spec (e as continuações indentadas). */
export function setSpecStatus(root: string, spec: WikiDoc, status: string): void {
  const abs = join(root, spec.path);
  const lines = readFileSync(abs, "utf-8").split("\n");
  const at = lines.findIndex((l) => /^- \*\*Status:\*\*/.test(l));
  const firstSection = lines.findIndex((l) => l.startsWith("## "));
  if (at < 0 || (firstSection >= 0 && at > firstSection)) {
    throw new Error(`${spec.id}: cabeçalho sem \`- **Status:**\``);
  }
  let end = at + 1;
  while (end < lines.length && /^\s+\S/.test(lines[end] ?? "")) end++;
  lines.splice(at, end - at, `- **Status:** ${status}`);
  writeFileSync(abs, lines.join("\n"));
}

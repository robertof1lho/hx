// decisão: ADR-0019
// Lint determinístico da wiki (ADR-0019). Sem LLM: custa ~0 e roda como portão. Cobre o
// que o padrão "LLM wiki" deixa a cargo da disciplina do agente: referências quebradas,
// páginas órfãs, fontes brutas alteradas, status que envelhece e índice fora de dia.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { ENTRY_PAGE, type WikiDoc, loadDocs } from "./docs.ts";
import { INDEX_PATH, renderIndex } from "./index-gen.ts";
import { lintDecisionLinks } from "./lint-decisoes.ts";
import { lintPrompts } from "./lint-prompts.ts";
import { LOG_PATH, parseLog } from "./log.ts";
import { fold, sections, tableRows } from "./spec-check.ts";

export type Severity = "error" | "warning";

export interface Finding {
  rule: string;
  severity: Severity;
  path: string;
  message: string;
}

export interface LintOptions {
  root: string;
  now?: Date;
  staleProposalDays?: number;
  staleConceptDays?: number;
}

// Chaves canônicas (inglês): `statusKey` já traduz o status escrito em português.
const KNOWN_STATUS = new Set([
  "proposed",
  "draft",
  "accepted",
  "implemented",
  "done",
  "partial",
  "superseded",
  "obsolete",
  "rejected",
  "current",
  "contested",
  "open",
  "closed",
  "amended",
]);
// Status de documentos que descrevem o passado: não cobramos que citem só caminhos vivos.
export const HISTORICAL = new Set(["superseded", "obsolete", "rejected"]);
export const OPEN_STATUS = new Set(["proposed", "draft"]);
const STALE_STATUS = OPEN_STATUS;

const CONCEPT_REQUIRED = ["title", "type", "status", "updated", "summary", "sources"];
const RAW_REQUIRED = ["source_url", "ingested", "sha256"];
// A integridade da fonte bruta não se desliga por comentário: o corpo é texto de fora (Q46),
// e um `wiki-lint-ignore` dentro dele esconderia a própria adulteração.
const NOT_IGNORABLE = new Set(["raw-alterado", "frontmatter-incompleto"]);
const CONFIDENCE = new Set(["high", "medium", "low"]);
const MAX_CONCEPT_LINES = 200;
const MAX_LOG_ENTRIES = 500;

const ID_RE = /\b(ADR|SPEC|RESEARCH)-(\d{4})\b/g;
const LINK_RE = /\[[^\]]*\]\(([^)\s]+)\)/g;
const CODE_PATH_RE = /`((?:src|test|scripts|\.ai|docs)\/[^`\s*<>{}$]+)`/g;
const PLACEHOLDER_PATH = /N{3,}|\.\.\.|000x|xxxx/i;

/** Caminhos de código entre crases (`src/x.ts:10` → `src/x.ts`), únicos e sem exemplos. */
export function citedCodePaths(prose: string): string[] {
  const seen = new Set<string>();
  for (const m of stripFences(prose).matchAll(CODE_PATH_RE)) {
    const p = (m[1] ?? "").split(":")[0]?.replace(/[.,;)]+$/, "") ?? "";
    if (p !== "" && !PLACEHOLDER_PATH.test(p)) seen.add(p);
  }
  return [...seen];
}

/** Proposta descreve o futuro e documento histórico descreve o passado: nenhum dos dois é
 *  cobrado por caminhos de código, nem entra na análise de impacto. */
export function checksCodePaths(d: WikiDoc): boolean {
  if (HISTORICAL.has(d.statusKey ?? "") || STALE_STATUS.has(d.statusKey ?? "")) return false;
  return (
    d.kind === "adr" ||
    d.kind === "spec" ||
    d.kind === "research" ||
    d.kind === "concept" ||
    d.kind === "other"
  );
}

function stripFences(body: string): string {
  return body.replace(/^```[\s\S]*?^```/gm, "");
}

function idsIn(text: string): string[] {
  return [...text.matchAll(ID_RE)].map((m) => `${m[1]}-${m[2]}`);
}

function ignoredRules(body: string): Set<string> {
  const rules = new Set<string>();
  for (const m of body.matchAll(/<!--\s*wiki-lint-ignore:\s*([a-z, -]+?)\s*-->/g)) {
    for (const r of (m[1] ?? "").split(",")) rules.add(r.trim());
  }
  return rules;
}

function daysBetween(from: string, now: Date): number {
  return Math.floor((now.getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000);
}

function csv(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

// Resolve um alvo de link relativo ao documento; null para externos e âncoras.
function resolveLink(doc: WikiDoc, target: string): string | null {
  const clean = target.split("#")[0] ?? "";
  if (clean === "" || /^[a-z][a-z0-9+.-]*:/i.test(clean)) return null;
  return normalize(join(dirname(doc.path), clean)).replace(/\\/g, "/");
}

export function lintWiki(opts: LintOptions): Finding[] {
  const { root } = opts;
  const now = opts.now ?? new Date();
  const staleProposal = opts.staleProposalDays ?? 60;
  const staleConcept = opts.staleConceptDays ?? 90;
  const findings: Finding[] = [];
  const add = (rule: string, severity: Severity, path: string, message: string): void => {
    findings.push({ rule, severity, path, message });
  };

  if (!existsSync(join(root, "docs"))) {
    add("wiki-ausente", "error", "docs", "pasta docs/ não existe; rode `hx wiki init`");
    return findings;
  }

  const docs = loadDocs(root);
  const byId = new Map<string, WikiDoc[]>();
  for (const d of docs) {
    if (d.id) byId.set(d.id, [...(byId.get(d.id) ?? []), d]);
  }
  const byPath = new Map(docs.map((d) => [d.path, d]));
  // Exceção explícita e revisável, dentro da própria página: <!-- wiki-lint-ignore: regra, regra -->
  const ignored = new Map(docs.map((d) => [d.path, ignoredRules(d.body)]));
  const inbound = new Map<string, Set<string>>();
  const markInbound = (target: WikiDoc | undefined, from: WikiDoc): void => {
    if (!target || target.path === from.path) return;
    inbound.set(target.path, (inbound.get(target.path) ?? new Set()).add(from.path));
  };

  for (const [id, group] of byId) {
    if (group.length > 1) {
      for (const d of group) {
        add("id-duplicado", "error", d.path, `${id} aparece em ${group.length} arquivos`);
      }
    }
  }

  for (const d of docs) {
    const prose = stripFences(d.body);
    const idKinds = d.kind === "adr" || d.kind === "spec" || d.kind === "research";

    // --- estrutura por tipo ---
    if (idKinds) {
      const missing = [
        d.status ? null : "Status",
        d.date ? null : "Date",
        d.title ? null : "título (H1)",
      ].filter((s): s is string => s !== null);
      if (missing.length > 0) {
        add("cabecalho-ausente", "error", d.path, `faltam no cabeçalho: ${missing.join(", ")}`);
      }
      if (d.id && d.title && !d.title.startsWith(d.id)) {
        add("id-divergente", "error", d.path, `H1 '${d.title}' não começa por ${d.id}`);
      }
      if (d.statusKey && !KNOWN_STATUS.has(d.statusKey)) {
        add(
          "status-desconhecido",
          "warning",
          d.path,
          `status '${d.statusKey}' fora do vocabulário`,
        );
      }
    } else if (d.kind === "concept") {
      const missing = CONCEPT_REQUIRED.filter((k) => !d.meta[k]);
      if (missing.length > 0) {
        add(
          "frontmatter-incompleto",
          "error",
          d.path,
          `faltam no frontmatter: ${missing.join(", ")}`,
        );
      }
      if (d.meta.confidence && !CONFIDENCE.has(d.meta.confidence)) {
        add(
          "confianca-invalida",
          "error",
          d.path,
          `confidence '${d.meta.confidence}' (use high|medium|low)`,
        );
      }
      for (const src of csv(d.meta.sources)) {
        if (existsSync(join(root, src))) markInbound(byPath.get(src), d);
        else add("fonte-ausente", "error", d.path, `fonte '${src}' não existe`);
      }
      if (d.lineCount > MAX_CONCEPT_LINES) {
        add(
          "pagina-longa",
          "warning",
          d.path,
          `${d.lineCount} linhas (> ${MAX_CONCEPT_LINES}); divida em subtemas`,
        );
      }
      if (d.date && daysBetween(d.date, now) > staleConcept) {
        add(
          "conceito-parado",
          "warning",
          d.path,
          `sem atualização há ${daysBetween(d.date, now)} dias; revalide`,
        );
      }
    } else if (d.kind === "raw") {
      const missing = RAW_REQUIRED.filter((k) => !d.meta[k]);
      if (missing.length > 0) {
        add(
          "frontmatter-incompleto",
          "error",
          d.path,
          `faltam no frontmatter: ${missing.join(", ")}`,
        );
      } else if (createHash("sha256").update(d.body.trim()).digest("hex") !== d.meta.sha256) {
        add(
          "raw-alterado",
          "error",
          d.path,
          "conteúdo difere do sha256 registrado; fontes brutas são imutáveis",
        );
      }
    }

    if (STALE_STATUS.has(d.statusKey ?? "") && d.date && daysBetween(d.date, now) > staleProposal) {
      add(
        "proposta-parada",
        "warning",
        d.path,
        `'${d.statusKey}' há ${daysBetween(d.date, now)} dias; implemente, rejeite ou atualize`,
      );
    }

    // --- referências por ID ---
    const headerText = [d.status ?? "", ...Object.values(d.fields)].join(" ");
    const headerIds = new Set(idsIn(headerText));
    for (const id of new Set([...headerIds, ...idsIn(prose)])) {
      if (id === d.id) continue;
      const target = byId.get(id)?.[0];
      if (target) {
        markInbound(target, d);
      } else if (headerIds.has(id)) {
        add("ref-quebrada", "error", d.path, `cabeçalho cita ${id}, que não existe`);
      } else {
        add("ref-corpo", "warning", d.path, `texto cita ${id}, que não existe`);
      }
    }

    // --- links relativos ---
    for (const m of prose.matchAll(LINK_RE)) {
      const raw = m[1] ?? "";
      const resolved = resolveLink(d, raw);
      if (resolved === null) continue;
      if (existsSync(join(root, resolved))) markInbound(byPath.get(resolved), d);
      else add("link-quebrado", "error", d.path, `link para '${raw}' não existe`);
    }

    // --- supersessão: o alvo precisa estar marcado como substituído ---
    const supersedes = new Set(
      idsIn(d.fields.supersedes ?? d.fields.supersede ?? d.fields.substitui ?? ""),
    );
    for (const id of supersedes) {
      const target = byId.get(id)?.[0];
      if (target && !HISTORICAL.has(target.statusKey ?? "")) {
        add(
          "supersessao",
          "warning",
          d.path,
          `supersede ${id}, mas ${target.path} não está marcado como substituído`,
        );
      }
    }

    // --- caminhos de código citados: sinal de página que envelheceu. Proposta descreve o
    // futuro e documento histórico descreve o passado: nenhum dos dois é cobrado. ---
    if (checksCodePaths(d)) {
      for (const p of citedCodePaths(prose)) {
        if (!existsSync(join(root, p)))
          add("caminho-quebrado", "warning", d.path, `caminho \`${p}\` não existe`);
      }
    }
  }

  // --- SPEC-0016 L5: vínculo spec ↔ feature (bloco isolado) ---
  for (const f of featureLinkFindings(docs, root)) {
    if (f.inbound) markInbound(byPath.get(f.inbound.to), f.inbound.from);
    if (f.finding) add("feature-vinculo", "warning", f.finding.path, f.finding.message);
  }

  // --- órfãs: nada aponta para a página ---
  for (const d of docs) {
    if (d.kind === "plan" || d.kind === "debt" || d.kind === "other") continue;
    if (d.path === ENTRY_PAGE) continue; // a raiz: AGENTS.md e `hx wiki orient` apontam para ela
    if (!inbound.has(d.path))
      add("orfa", "warning", d.path, "nenhuma página referencia este documento");
  }

  findings.push(...domainCoherence(root, docs)); // SPEC-0016 D8

  // --- RESEARCH-0004: skills/perfis bem escritos e links código→docs que apontam para ADR vivo ---
  findings.push(...lintPrompts(root));
  findings.push(
    ...lintDecisionLinks(root, (id) => {
      const target = byId.get(id)?.[0];
      if (!target) return "ausente";
      return HISTORICAL.has(target.statusKey ?? "") ? "substituido" : "vigente";
    }),
  );

  // --- índice e log ---
  const indexPath = join(root, INDEX_PATH);
  if (!existsSync(indexPath)) {
    add("indice-desatualizado", "error", INDEX_PATH, "índice ausente; rode `hx wiki index`");
  } else if (readFileSync(indexPath, "utf-8") !== renderIndex(docs)) {
    add(
      "indice-desatualizado",
      "error",
      INDEX_PATH,
      "índice difere do conteúdo; rode `hx wiki index`",
    );
  }
  const logPath = join(root, LOG_PATH);
  if (!existsSync(logPath)) {
    add("log-invalido", "error", LOG_PATH, "log ausente; rode `hx wiki init`");
  } else {
    const { entries, invalid } = parseLog(readFileSync(logPath, "utf-8"));
    for (const line of invalid) {
      add(
        "log-invalido",
        "error",
        LOG_PATH,
        `linha ${line}: entrada fora do formato '## [data] operação | mensagem'`,
      );
    }
    if (entries.length > MAX_LOG_ENTRIES) {
      add(
        "log-longo",
        "warning",
        LOG_PATH,
        `${entries.length} entradas (> ${MAX_LOG_ENTRIES}); arquive em log-AAAA.md`,
      );
    }
  }

  return findings.filter((f) => NOT_IGNORABLE.has(f.rule) || !ignored.get(f.path)?.has(f.rule));
}

interface FeatureLink {
  inbound?: { from: WikiDoc; to: string };
  finding?: { path: string; message: string };
}

const FEATURE_IN_STATUS = /feature:\s*`?(docs\/features\/[^\s;`)]+)/;

/** SPEC-0016 L5: a feature cita a spec do próprio nome; a spec aponta, no status, para a
 *  feature (`feature: docs/features/…`) — o que conta como referência para a regra `orfa`. */
export function featureLinkFindings(docs: WikiDoc[], root: string): FeatureLink[] {
  const out: FeatureLink[] = [];
  const specs = new Map(docs.filter((d) => d.kind === "spec" && d.id).map((d) => [d.id, d]));
  for (const d of docs.filter((x) => x.kind === "feature")) {
    const id = /^(SPEC-\d{4})-/.exec(d.path.split("/").pop() ?? "")?.[1];
    const spec = id ? specs.get(id) : undefined;
    if (!id || !spec) {
      const why = id ? `a spec ${id} não existe` : "nome fora do padrão SPEC-NNNN-<slug>.md";
      out.push({ finding: { path: d.path, message: `feature sem spec: ${why}` } });
      continue;
    }
    if (!d.body.includes(id)) {
      out.push({ finding: { path: d.path, message: `a feature não cita a spec ${id}` } });
    }
    if (FEATURE_IN_STATUS.exec(spec.status ?? "")?.[1] === d.path) {
      out.push({ inbound: { from: spec, to: d.path } });
    } else {
      out.push({
        finding: {
          path: d.path,
          message: `o status de ${id} não aponta para esta página (\`feature: ${d.path}\`)`,
        },
      });
    }
  }
  for (const spec of specs.values()) {
    const target = FEATURE_IN_STATUS.exec(spec.status ?? "")?.[1];
    if (target && !existsSync(join(root, target))) {
      out.push({
        finding: {
          path: spec.path,
          message: `o status aponta para a feature ${target}, que não existe`,
        },
      });
    }
  }
  return out;
}

// --- dominio-coerente (SPEC-0016 D8) ---------------------------------------------------------
// Confere §Domínio, §Modelo e §Plano de cada spec. Seção ausente não gera achado (D1: cerimônia
// opcional). Contexto fora do mapa, invariante sem critério e plano incoerente são erros: a
// correção cabe em `docs/`. Termo fora do glossário é aviso: o glossário vive em `.ai/`, fora do
// perímetro do curador, e entra no glossário quando a spec é implementada.

const CONTEXT_MAP = "docs/domain/mapa-de-contextos.md";
const GLOSSARY = ".ai/CONTEXT.md";
const GLOSSARY_DIR = ".ai/contexts";
const NONE = /^(—|-|–|nenhum|nenhuma|none|n\/a|unico|único|single)?$/i;

function readOr(path: string): string {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return "";
  }
}

function sectionWhere(secs: Map<string, string>, re: RegExp): string | null {
  for (const [k, v] of secs) if (re.test(k.replace(/^\d+\.\s*/, ""))) return v;
  return null;
}

/** Itens de uma lista em prosa: `A, \`b\`; C (nota)` → [A, b, C]; placeholders `<…>` fora. */
function listItems(text: string): string[] {
  return text
    .replace(/<[^>]*>/g, "")
    .split(/[,;]/)
    .map((t) =>
      t
        .replace(/`/g, "")
        .replace(/\([^)]*\)/g, "")
        .replace(/\.$/, "")
        .trim(),
    )
    .filter((t) => !NONE.test(t) && !t.startsWith("<"));
}

function bulletValue(section: string, label: string): string {
  const re = new RegExp(`^-\\s*\\*\\*${label}[^:*]*:\\*\\*\\s*(.*)$`, "im");
  return re.exec(section)?.[1] ?? "";
}

function hasWord(haystack: string, needle: string): boolean {
  const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])`, "u").test(haystack);
}

/** Contextos do mapa: primeira coluna das tabelas cujo cabeçalho é "Contexto" ou "Context". */
function mapContexts(root: string): Set<string> | null {
  const text = readOr(join(root, CONTEXT_MAP));
  if (text === "") return null;
  const out = new Set<string>();
  let inMap = false;
  for (const line of text.split("\n")) {
    if (!line.trim().startsWith("|")) {
      inMap = false;
      continue;
    }
    const cells = tableRows(line)[0];
    if (!cells) continue; // separador
    const first = fold(cells[0] ?? "");
    if (/^(contextos?|contexts?)$/.test(first)) inMap = true;
    else if (inMap && first !== "") out.add(first.replace(/`/g, ""));
  }
  return out;
}

/** Títulos do glossário (todo nível ≥ 2), dobrados: `.ai/CONTEXT.md` e `.ai/contexts/*.md`. */
function glossaryHeadings(root: string): string[] {
  const files = [join(root, GLOSSARY)];
  try {
    for (const f of readdirSync(join(root, GLOSSARY_DIR))) {
      if (f.endsWith(".md")) files.push(join(root, GLOSSARY_DIR, f));
    }
  } catch {
    // sem glossário por contexto: o caso comum (SPEC-0016 D7, criado sob demanda)
  }
  const out: string[] = [];
  for (const f of files) {
    for (const m of readOr(f).matchAll(/^#{2,6}\s+(.+?)\s*$/gm)) out.push(fold(m[1] ?? ""));
  }
  return out;
}

/** Tabela da seção com cabeçalho; índice da coluna cujo título dobrado começa por `col`. */
function tableWith(section: string, col: string): { idx: number; rows: string[][] } | null {
  const rows = tableRows(section);
  const header = rows[0];
  if (!header) return null;
  const idx = header.findIndex((c) => fold(c).startsWith(col));
  return idx < 0 ? null : { idx, rows: rows.slice(1) };
}

function domainCoherence(root: string, docs: WikiDoc[]): Finding[] {
  const out: Finding[] = [];
  let contexts: Set<string> | null | undefined;
  let glossary: string[] | undefined;
  for (const d of docs) {
    if (d.kind !== "spec" || HISTORICAL.has(d.statusKey ?? "")) continue;
    const add = (severity: Severity, message: string): void => {
      out.push({ rule: "dominio-coerente", severity, path: d.path, message });
    };
    const secs = sections(stripFences(d.body));
    const criteriaSec = sectionWhere(secs, /criterios|criteria/);
    const criteria = (criteriaSec ? tableRows(criteriaSec).slice(1) : [])
      .map((r) => (r[0] ?? "").trim())
      .filter((id) => /^[A-Za-z]{0,4}\d+[a-z]?$/.test(id));

    const domain = sectionWhere(secs, /^(dominio|domain)\b/);
    if (domain !== null) {
      // "Context" casa também "Contexto" (o rótulo é prefixo); idem "Terms?" × "Termos?".
      for (const ctx of listItems(bulletValue(domain, "Context"))) {
        contexts ??= mapContexts(root);
        if (contexts === null)
          add("error", `contexto '${ctx}' citado, mas ${CONTEXT_MAP} não existe`);
        else if (!contexts.has(fold(ctx)))
          add("error", `contexto '${ctx}' ausente de ${CONTEXT_MAP}`);
      }
      for (const term of listItems(bulletValue(domain, "(?:Termos?|Terms?)"))) {
        glossary ??= glossaryHeadings(root);
        if (!glossary.some((h) => hasWord(h, fold(term))))
          add("warning", `termo '${term}' ausente do glossário (${GLOSSARY} ou ${GLOSSARY_DIR}/)`);
      }
    }

    const model = sectionWhere(secs, /^(modelo|model)\b/);
    const inv = model === null ? null : tableWith(model, "invariant");
    for (const row of inv?.rows ?? []) {
      const cell = row[inv?.idx ?? 0] ?? "";
      if (cell === "" || cell.startsWith("<")) continue;
      if (!criteria.some((id) => hasWord(cell, id)))
        add("error", `invariante '${cell.slice(0, 60)}' não cita um ID de critério`);
    }

    const plan = sectionWhere(secs, /^(plano|plan)\b/);
    if (plan !== null) checkPlan(plan, criteria, add);
  }
  return out;
}

function checkPlan(
  plan: string,
  criteria: string[],
  add: (severity: Severity, message: string) => void,
): void {
  const rows = tableRows(plan);
  const header = (rows[0] ?? []).map(fold);
  const col = (...prefixes: string[]): number =>
    header.findIndex((c) => prefixes.some((p) => c.startsWith(p)));
  const [cT, cCrit, cFiles, cDeps] = [
    col("t"),
    col("criteri"),
    col("altere", "change"),
    col("depend"),
  ];
  if (cT < 0 || cCrit < 0) return;
  const tasks = new Map<string, { crit: string; files: string[]; deps: string[] }>();
  for (const r of rows.slice(1)) {
    const id = (r[cT] ?? "").trim();
    if (id === "") continue;
    const filesCell = cFiles < 0 ? "" : (r[cFiles] ?? "");
    const ticks = [...filesCell.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? "");
    tasks.set(id, {
      crit: r[cCrit] ?? "",
      files: (ticks.length > 0 ? ticks : listItems(filesCell)).map((f) => f.trim()),
      deps: cDeps < 0 ? [] : listItems(r[cDeps] ?? ""),
    });
  }
  for (const id of criteria) {
    if (![...tasks.values()].some((t) => hasWord(t.crit, id)))
      add("error", `critério ${id} não é coberto por nenhuma tarefa da §Plano`);
  }
  // Onda = 1 + a maior onda das dependências; tarefas da mesma onda podem rodar em paralelo.
  const wave = new Map<string, number>();
  const visiting = new Set<string>();
  const waveOf = (id: string): number => {
    const known = wave.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) {
      add("error", `dependência circular na §Plano envolvendo ${id}`);
      return 1;
    }
    visiting.add(id);
    let w = 1;
    for (const dep of tasks.get(id)?.deps ?? []) {
      if (!tasks.has(dep)) add("error", `tarefa ${id} depende de ${dep}, que não existe`);
      else w = Math.max(w, waveOf(dep) + 1);
    }
    visiting.delete(id);
    wave.set(id, w);
    return w;
  };
  const owner = new Map<string, string>(); // `onda|arquivo` → tarefa
  for (const [id, t] of tasks) {
    const w = waveOf(id);
    for (const f of t.files) {
      if (f === "" || f.startsWith("<")) continue;
      const prev = owner.get(`${w}|${f}`);
      if (prev !== undefined) add("error", `arquivo '${f}' em ${prev} e ${id}, ambas da onda ${w}`);
      else owner.set(`${w}|${f}`, id);
    }
  }
}

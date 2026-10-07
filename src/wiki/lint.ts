// Lint determinístico da wiki (ADR-0019). Sem LLM: custa ~0 e roda como portão. Cobre o
// que o padrão "LLM wiki" deixa a cargo da disciplina do agente: referências quebradas,
// páginas órfãs, fontes brutas alteradas, status que envelhece e índice fora de dia.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { ENTRY_PAGE, type WikiDoc, loadDocs } from "./docs.ts";
import { INDEX_PATH, renderIndex } from "./index-gen.ts";
import { LOG_PATH, parseLog } from "./log.ts";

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

const KNOWN_STATUS = new Set([
  "proposta",
  "proposed",
  "rascunho",
  "aceito",
  "accepted",
  "implementada",
  "implementado",
  "concluida",
  "concluido",
  "parcial",
  "substituido",
  "superado",
  "obsoleto",
  "rejeitado",
  "vigente",
  "contestado",
  "aberto",
  "fechado",
]);
// Status de documentos que descrevem o passado: não cobramos que citem só caminhos vivos.
const HISTORICAL = new Set(["substituido", "superado", "obsoleto", "rejeitado"]);
const STALE_STATUS = new Set(["proposta", "proposed", "rascunho"]);

const CONCEPT_REQUIRED = ["title", "type", "status", "updated", "summary", "sources"];
const RAW_REQUIRED = ["source_url", "ingested", "sha256"];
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
        d.date ? null : "Data",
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
    const supersedes = new Set(idsIn(d.fields.supersede ?? d.fields.substitui ?? ""));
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

  return findings.filter((f) => !ignored.get(f.path)?.has(f.rule));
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

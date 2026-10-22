// Portão de regressão da wiki (ADR-0020). Roda dentro do VALIDATE de uma run autônoma e
// reprova só o que ESTA run introduziu: o backlog antigo de avisos não bloqueia trabalho
// alheio, mas a wiki não pode piorar. Também fecha a spec alvo (`--spec`).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type WikiDoc, loadDocs } from "./docs.ts";
import { INDEX_PATH, renderIndex } from "./index-gen.ts";
import { type Finding, OPEN_STATUS, lintWiki } from "./lint.ts";

export interface WikiRun {
  /** Chaves dos achados que já existiam quando a run começou. */
  baseline: string[];
  /** Spec alvo (`SPEC-NNNN`) a ser fechada ao implementar; null quando não há. */
  spec: string | null;
  /** SPEC-0016 L1: HEAD quando a run começou (base do diff da página da feature). */
  baseCommit?: string | null;
}

export interface GateOutcome {
  passed: boolean;
  output: string;
  introduced: Finding[];
}

// Avisos que valem como regressão. `orfa` e a idade de propostas/conceitos ficam de fora:
// a primeira pune criar página (o certo é criar), as outras dependem do calendário, não da run.
const REGRESSION_WARNINGS = new Set([
  "caminho-quebrado",
  "ref-corpo",
  "supersessao",
  "status-desconhecido",
  "pagina-longa",
  "feature-vinculo",
]);

const HINT: Record<string, string> = {
  "caminho-quebrado": "aponte para o caminho atual ou remova a citação",
  "link-quebrado": "corrija o link relativo ou crie o arquivo",
  "ref-quebrada": "corrija o ID no cabeçalho ou crie a página citada",
  "ref-corpo": "corrija o ID ou crie a página citada",
  supersessao: "marque a página antiga como `superseded by ID`",
  "cabecalho-ausente": "complete o cabeçalho (Status e Date) conforme docs/templates",
  "frontmatter-incompleto": "preencha o frontmatter exigido",
  "fonte-ausente": "liste só fontes que existem em `sources`",
  "raw-alterado": "restaure docs/raw/ (fontes brutas são imutáveis) e corrija a página compilada",
  "id-duplicado": "renumere uma das páginas",
  "id-divergente": "alinhe o H1 ao ID do nome do arquivo",
  "log-invalido": "use `hx wiki log`; não edite docs/log.md à mão",
};

function key(f: Finding): string {
  return `${f.rule}|${f.path}|${f.message}`;
}

export function startWikiRun(root: string, spec: string | null | undefined): WikiRun | null {
  if (!existsSync(join(root, INDEX_PATH))) return null;
  return { baseline: lintWiki({ root }).map(key), spec: spec ?? null, baseCommit: head(root) };
}

function head(root: string): string | null {
  try {
    const r = Bun.spawnSync(["git", "rev-parse", "--verify", "-q", "HEAD^{commit}"], {
      cwd: root,
      windowsHide: true,
    });
    const sha = r.stdout.toString().trim();
    return r.exitCode === 0 && sha !== "" ? sha : null;
  } catch {
    return null;
  }
}

/** O índice é derivado: o harness o regenera em vez de cobrar do agente. */
export function refreshIndex(root: string): boolean {
  const path = join(root, INDEX_PATH);
  if (!existsSync(path)) return false;
  const fresh = renderIndex(loadDocs(root));
  if (readFileSync(path, "utf-8") === fresh) return false;
  writeFileSync(path, fresh);
  return true;
}

export function checkWikiGate(root: string, run: WikiRun, now: Date = new Date()): GateOutcome {
  refreshIndex(root);
  const known = new Set(run.baseline);
  const introduced = lintWiki({ root, now }).filter(
    (f) => !known.has(key(f)) && (f.severity === "error" || REGRESSION_WARNINGS.has(f.rule)),
  );
  const blocks: string[] = [];

  if (introduced.length > 0) {
    blocks.push(
      `A wiki regrediu nesta mudança (${introduced.length} achado(s) novo(s)):`,
      ...introduced.slice(0, 20).flatMap((f) => {
        const hint = HINT[f.rule];
        return [`- [${f.rule}] ${f.path}: ${f.message}`, ...(hint ? [`  → ${hint}`] : [])];
      }),
    );
    if (introduced.length > 20) blocks.push(`(+${introduced.length - 20} achado(s))`);
  }

  if (run.spec) {
    const spec = loadDocs(root).find((d) => d.id === run.spec);
    if (!spec) {
      blocks.push(`A spec alvo ${run.spec} não existe em docs/spec/.`);
    } else if (OPEN_STATUS.has(spec.statusKey ?? "")) {
      blocks.push(
        `${run.spec} ainda está '${spec.status}'. Atualize o status no cabeçalho para \`implemented\` (ou \`partial\`, se algum critério ficou de fora), com a evidência no próprio texto do status, e confira cada critério da tabela.`,
      );
    }
    const missing = spec ? specEvidenceProblems(root, spec) : [];
    if (missing.length > 0) {
      blocks.push(
        `[spec-evidencia] ${run.spec}: a tabela de critérios precisa de \`State\` e \`Evidence\` em toda linha, com evidência que exista:`,
        ...missing.slice(0, 20).map((m) => `- ${m}`),
      );
      if (missing.length > 20) blocks.push(`(+${missing.length - 20} problema(s))`);
    }
  }

  if (blocks.length === 0) return { passed: true, output: "wiki em dia", introduced };
  blocks.push(
    "\nCorrija as páginas em docs/ (a skill `wiki` descreve o procedimento) e reexecute os portões.",
  );
  return { passed: false, output: blocks.join("\n"), introduced };
}

// ---------- spec-evidencia (SPEC-0016 L2 / D3) ----------

export interface CriteriaRow {
  id: string;
  criterion: string;
  verify: string;
  state: string;
  evidence: string;
}

// Coluna em português (dobrada) → nome canônico em inglês.
const COLUMN_CANON: Record<string, string> = {
  criterio: "criterion",
  "como se verifica": "how to verify",
  estado: "state",
  evidencia: "evidence",
};

export interface CriteriaTable {
  /** Colunas dobradas (minúsculas, sem acento) e em inglês, na ordem do cabeçalho. */
  columns: string[];
  rows: CriteriaRow[];
}

function foldCell(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

/** Células de uma linha de tabela Markdown, respeitando `\|` escapado. */
export function tableCells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return inner.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

/** A tabela de critérios da spec: a primeira cujo cabeçalho tem `#` e `Criterion` (ou
 *  `Critério`). D1: sem tabela, null — o portão só cobra uma seção quando ela existe. As
 *  colunas são normalizadas para o nome inglês, venha a tabela em que língua vier. */
export function criteriaTable(body: string): CriteriaTable | null {
  const lines = body.replace(/^```[\s\S]*?^```/gm, "").split("\n");
  for (let i = 0; i < lines.length - 1; i++) {
    const head = lines[i]?.trim() ?? "";
    if (!head.startsWith("|") || !/^\|[\s:|-]+\|$/.test(lines[i + 1]?.trim() ?? "")) continue;
    const columns = tableCells(head)
      .map(foldCell)
      .map((c) => COLUMN_CANON[c] ?? c);
    if (columns[0] !== "#" || !columns.includes("criterion")) continue;
    const at = (name: string) => columns.indexOf(name);
    const rows: CriteriaRow[] = [];
    for (let j = i + 2; j < lines.length; j++) {
      const line = lines[j]?.trim() ?? "";
      if (!line.startsWith("|")) break;
      const cells = tableCells(line);
      const get = (name: string) => (at(name) >= 0 ? (cells[at(name)] ?? "") : "");
      rows.push({
        id: cells[0] ?? "",
        criterion: get("criterion"),
        verify: get("how to verify"),
        state: get("state"),
        evidence: get("evidence"),
      });
    }
    return { columns, rows };
  }
  return null;
}

const EMPTY_CELL = /^(?:|-|—|–|\?|n\/a|tbd|a preencher|to be filled)$/i;
const FILE_LINE = /(?:^|[\s`(\[,;])([\w.][\w./-]*\.[A-Za-z0-9]+):(\d+)/g;
const TEST_PATH = /(?:^|[\s`(\[,;])(test\/[^\s`),;:]+)/g;

function lineCount(path: string): number {
  return readFileSync(path, "utf-8").split("\n").length;
}

function pathExists(root: string, rel: string): boolean {
  if (!rel.includes("*")) return existsSync(join(root, rel));
  for (const _ of new Bun.Glob(rel).scanSync({ cwd: root })) return true;
  return false;
}

/** Problemas de evidência numa célula: `arquivo:linha` e `test/...` precisam existir. */
export function evidenceProblems(root: string, evidence: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of evidence.matchAll(FILE_LINE)) {
    const file = (m[1] ?? "").replace(/^\.\//, "");
    const line = Number(m[2]);
    seen.add(file);
    const abs = join(root, file);
    if (!existsSync(abs)) out.push(`\`${file}:${line}\` não existe`);
    else if (line < 1 || line > lineCount(abs))
      out.push(`\`${file}:${line}\` aponta além do fim do arquivo`);
  }
  for (const m of evidence.matchAll(TEST_PATH)) {
    const path = (m[1] ?? "").replace(/[.]+$/, "");
    if (seen.has(path)) continue;
    if (!pathExists(root, path)) out.push(`\`${path}\` não existe`);
  }
  return out;
}

/** SPEC-0016 L2: com `--spec`, cada critério tem `State` e `Evidence` (ou `Estado` e
 *  `Evidência`), e a evidência citada como caminho existe. Lista vazia = em dia. */
export function specEvidenceProblems(root: string, spec: WikiDoc): string[] {
  const table = criteriaTable(spec.body);
  if (!table) return [];
  const missingCols = ["state", "evidence"].filter((c) => !table.columns.includes(c));
  if (missingCols.length > 0) {
    return [
      `faltam as colunas ${missingCols.map((c) => (c === "state" ? "`State`" : "`Evidence`")).join(" e ")} na tabela de critérios`,
    ];
  }
  const out: string[] = [];
  for (const row of table.rows) {
    const label = row.id || "(sem #)";
    if (EMPTY_CELL.test(row.state.trim())) out.push(`${label}: \`State\` vazio`);
    if (EMPTY_CELL.test(row.evidence.trim())) {
      out.push(`${label}: \`Evidence\` vazia`);
      continue;
    }
    for (const p of evidenceProblems(root, row.evidence)) out.push(`${label}: ${p}`);
  }
  return out;
}

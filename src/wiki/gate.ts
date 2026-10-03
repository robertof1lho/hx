// Portão de regressão da wiki (ADR-0020). Roda dentro do VALIDATE de uma run autônoma e
// reprova só o que ESTA run introduziu: o backlog antigo de avisos não bloqueia trabalho
// alheio, mas a wiki não pode piorar. Também fecha a spec alvo (`--spec`).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadDocs } from "./docs.ts";
import { INDEX_PATH, renderIndex } from "./index-gen.ts";
import { type Finding, lintWiki } from "./lint.ts";

export interface WikiRun {
  /** Chaves dos achados que já existiam quando a run começou. */
  baseline: string[];
  /** Spec alvo (`SPEC-NNNN`) a ser fechada ao implementar; null quando não há. */
  spec: string | null;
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
]);
const OPEN = new Set(["proposta", "rascunho"]);

const HINT: Record<string, string> = {
  "caminho-quebrado": "aponte para o caminho atual ou remova a citação",
  "link-quebrado": "corrija o link relativo ou crie o arquivo",
  "ref-quebrada": "corrija o ID no cabeçalho ou crie a página citada",
  "ref-corpo": "corrija o ID ou crie a página citada",
  supersessao: "marque a página antiga como `substituído por ID`",
  "cabecalho-ausente": "complete o cabeçalho (Status e Data) conforme docs/templates",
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
  return { baseline: lintWiki({ root }).map(key), spec: spec ?? null };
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
    } else if (OPEN.has(spec.statusKey ?? "")) {
      blocks.push(
        `${run.spec} ainda está '${spec.status}'. Atualize o status no cabeçalho para \`implementada\` (ou \`parcial\`, se algum critério ficou de fora), com a evidência no próprio texto do status, e confira cada critério da tabela.`,
      );
    }
  }

  if (blocks.length === 0) return { passed: true, output: "wiki em dia", introduced };
  blocks.push(
    "\nCorrija as páginas em docs/ (a skill `wiki` descreve o procedimento) e reexecute os portões.",
  );
  return { passed: false, output: blocks.join("\n"), introduced };
}

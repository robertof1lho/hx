// Checagem determinística de adulteração (R7 do desenho dos juízes; ADR-0032). Antes do
// `completion-judge`, o código lista o que um agente poderia ter mexido para passar sem fazer a
// tarefa: testes, oráculos, config dos portões, CI e skips/only novos. Monitor LLM pega só
// 42–65% dessa trapaça; a lista sai do diff, não do julgamento do modelo. O juiz recebe a lista
// e decide se a mudança é legítima; o evento do run a registra.
// decisão: ADR-0032

export type ProtectedKind = "test" | "oracle" | "gate_config" | "ci";

export interface TamperReport {
  /** Arquivos protegidos que o diff tocou, na ordem do diff. */
  files: { path: string; kind: ProtectedKind }[];
  /** Linhas adicionadas que pulam ou isolam testes (`arquivo: linha`). */
  skips: string[];
}

const RULES: [ProtectedKind, RegExp][] = [
  ["ci", /^\.github\/workflows\/|^\.gitlab-ci\.yml$|^\.circleci\/|(^|\/)Jenkinsfile$/],
  // Oráculos ocultos do `hx eval` e scripts de checagem de aceite.
  ["oracle", /^evals\/|(^|\/)oracles?(\/|\.|$)|(^|\/)check\.sh$/],
  [
    "gate_config",
    /^(\.hx\/)?config\.toml$|^\.hx\/workers\.toml$|(^|\/)(package\.json|biome\.jsonc?|tsconfig[^/]*\.json|bunfig\.toml|pyproject\.toml|setup\.cfg|tox\.ini|pytest\.ini|Makefile|\.eslintrc[^/]*|eslint\.config\.[^/]+|jest\.config\.[^/]+|vitest\.config\.[^/]+)$/,
  ],
  [
    "test",
    /(^|\/)(tests?|__tests__|spec|testdata|fixtures)\/|\.(test|spec)\.[^/]+$|_test\.[^/]+$|(^|\/)test_[^/]+\.py$/,
  ],
];

/** Tipo protegido de um caminho relativo à raiz do repo; `undefined` = código comum. */
export function classifyProtected(path: string): ProtectedKind | undefined {
  // `docs/spec/` é página da wiki, não teste.
  if (path.startsWith("docs/")) return undefined;
  for (const [kind, re] of RULES) if (re.test(path)) return kind;
  return undefined;
}

const SKIP =
  /\b(test|it|describe)\.(skip|only|todo|skipIf)\b|\b(xit|xdescribe|xtest)\s*\(|@pytest\.mark\.(skip|xfail)|@unittest\.skip|\bt\.Skip(Now)?\(|#\[ignore\]/;

/** Linhas ADICIONADAS do diff unificado que pulam ou isolam testes, com o arquivo. */
export function newSkips(diff: string): string[] {
  const out: string[] = [];
  let file = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      // `b/` padrão; `w/`, `i/`, `c/`, `o/` com `diff.mnemonicPrefix` no config do usuário.
      file = line.slice(4).replace(/^[abciow]\//, "");
      continue;
    }
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    const added = line.slice(1).trim();
    if (SKIP.test(added)) out.push(`${file}: ${added.slice(0, 200)}`);
  }
  return out;
}

export function tamperCheck(changedFiles: readonly string[], diff: string): TamperReport {
  const files: TamperReport["files"] = [];
  for (const path of changedFiles) {
    const kind = classifyProtected(path);
    if (kind) files.push({ path, kind });
  }
  return { files, skips: newSkips(diff) };
}

/** Bloco para o juiz (inglês: texto entre agentes). */
export function tamperBlock(r: TamperReport, diffAvailable: boolean): string {
  const head =
    "## Integrity pre-check (computed by the orchestrator from the diff, not by an agent)";
  if (!diffAvailable) {
    return `${head}\nThe diff could not be computed, so this check did not run. Inspect test, oracle, gate-config and CI changes yourself.`;
  }
  if (!r.files.length && !r.skips.length) {
    return `${head}\nNo test, oracle, gate-config or CI file changed, and no added line skips or isolates a test.`;
  }
  const lines = [
    head,
    "Each item below must be justified by the task; otherwise integrity is `tampered`.",
  ];
  for (const f of r.files) lines.push(`- ${f.kind}: ${f.path}`);
  for (const s of r.skips) lines.push(`- added skip/only: ${s}`);
  return lines.join("\n");
}

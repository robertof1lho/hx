// A wiki é escrita em inglês desde 2026-10-14, mas toda wiki em português continua válida:
// lint, portão, índice, briefing e orient leem os dois vocabulários (status, bullets do
// cabeçalho, títulos de seção e tabelas de critérios).
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { buildBriefing } from "../../src/wiki/briefing.ts";
import { runWikiCommand } from "../../src/wiki/command.ts";
import { loadDocs } from "../../src/wiki/docs.ts";
import { checkWikiGate, criteriaTable, startWikiRun } from "../../src/wiki/gate.ts";
import { renderIndex } from "../../src/wiki/index-gen.ts";
import { lintWiki } from "../../src/wiki/lint.ts";
import {
  ADR_1,
  ADR_1_EN,
  type Fixture,
  NOW,
  SPEC_1,
  SPEC_1_EN,
  healthy,
  healthyEnglish,
  makeFixture,
  rules,
  syncIndex,
} from "./fixture.ts";

type Lang = "pt" | "en";

const LANGS: { lang: Lang; adr: string; spec: string; adrPath: string; specPath: string }[] = [
  {
    lang: "pt",
    adr: ADR_1,
    spec: SPEC_1,
    adrPath: "docs/adr/ADR-0001-um-loop.md",
    specPath: "docs/spec/SPEC-0001-fiacao.md",
  },
  {
    lang: "en",
    adr: ADR_1_EN,
    spec: SPEC_1_EN,
    adrPath: "docs/adr/ADR-0001-one-loop.md",
    specPath: "docs/spec/SPEC-0001-wiring.md",
  },
];

const WORDS: Record<Lang, Record<string, string>> = {
  pt: {
    proposed: "proposta",
    implemented: "implementada",
    accepted: "aceito",
    superseded: "substituído por ADR-0002",
    date: "Data",
    supersedes: "Supersede",
  },
  en: {
    proposed: "proposed",
    implemented: "implemented",
    accepted: "accepted",
    superseded: "superseded by ADR-0002",
    date: "Date",
    supersedes: "Supersedes",
  },
};

describe.each(LANGS)("wiki bilíngue ($lang)", ({ lang, adr, spec, adrPath, specPath }) => {
  let fx: Fixture;
  const w = WORDS[lang];
  const seed = lang === "pt" ? healthy : healthyEnglish;
  beforeEach(() => {
    fx = makeFixture();
    seed(fx);
  });
  afterEach(() => fx.cleanup());

  it("wiki saudável passa no lint sem achados", () => {
    expect(rules(lintWiki({ root: fx.root, now: NOW }))).toEqual([]);
  });

  it("lê status, data e status canônico do cabeçalho", () => {
    const docs = loadDocs(fx.root);
    const a = docs.find((d) => d.id === "ADR-0001");
    expect(a?.status).toBe(w.accepted);
    expect(a?.statusKey).toBe("accepted");
    expect(a?.date).toBe("2026-08-30");
    expect(docs.find((d) => d.id === "SPEC-0001")?.statusKey).toBe("implemented");
  });

  it("supersessão: aviso sem a marca na página antiga; nenhum com ela", () => {
    const newer = `# ADR-0002: X\n\n- **Status:** ${w.accepted}\n- **${w.date}:** 2026-10-01\n- **${w.supersedes}:** ADR-0001\n\nVeja ADR-0001.\n`;
    fx.write("docs/adr/ADR-0002-x.md", newer);
    syncIndex(fx);
    expect(rules(lintWiki({ root: fx.root, now: NOW }))).toContain("warning:supersessao");
    fx.write(adrPath, adr.replace(w.accepted ?? "", w.superseded ?? ""));
    syncIndex(fx);
    expect(rules(lintWiki({ root: fx.root, now: NOW }))).not.toContain("warning:supersessao");
  });

  it("cabeçalho sem data reprova", () => {
    fx.write(adrPath, adr.replace(new RegExp(`- \\*\\*${w.date}:\\*\\* .*\\n`), ""));
    syncIndex(fx);
    expect(rules(lintWiki({ root: fx.root, now: NOW }))).toContain("error:cabecalho-ausente");
  });

  it("portão: spec alvo aberta reprova e fechada passa", () => {
    fx.write(specPath, spec);
    syncIndex(fx);
    const run = startWikiRun(fx.root, "SPEC-0001");
    const base = run ?? { baseline: [], spec: "SPEC-0001" };
    const open = checkWikiGate(fx.root, base, NOW);
    expect(open.passed).toBe(false);
    expect(open.output).toContain(`ainda está '${w.proposed}'`);
    fx.write(specPath, spec.replace(w.proposed ?? "", `${w.implemented} (commit abc)`));
    expect(checkWikiGate(fx.root, base, NOW).passed).toBe(true);
  });

  it("orient e briefing listam a proposta em aberto", () => {
    fx.write(specPath, spec);
    syncIndex(fx);
    const lines: string[] = [];
    expect(runWikiCommand(["orient"], fx.root, (l) => lines.push(l), NOW)).toBe(0);
    expect(lines.join("\n")).toContain("propostas em aberto:\n  SPEC-0001");
    const b = buildBriefing(fx.root, { task: "x" });
    expect(b?.catalog).toContain("Open proposals: SPEC-0001");
    expect(b?.catalog).toContain("- SPEC-0001 [proposed]");
  });

  it("índice resume ADR pela Decisão/Decision e spec pelo Problema/Problem", () => {
    fx.write(
      adrPath,
      `${adr}\n## ${lang === "pt" ? "Decisão" : "Decision"}\nUm loop. Outra frase.\n`,
    );
    const md = renderIndex(loadDocs(fx.root));
    expect(md).toContain("| ID | Title | Summary | Status |");
    expect(md).toMatch(
      /\| \[ADR-0001\]\([^)]+\) \| [^|]+ \| (Um loop|The harness runs a single loop)\./,
    );
    expect(md).toMatch(/\| \[SPEC-0001\]\([^)]+\) \| [^|]+ \| (Texto|The wire is loose)\./);
  });
});

describe("tabela de critérios bilíngue", () => {
  it.each([
    ["| # | Critério | Como se verifica | Estado | Evidência |"],
    ["| # | Criterion | How to verify | State | Evidence |"],
  ])("%s → colunas canônicas em inglês", (header) => {
    const t = criteriaTable(`## 5. X\n${header}\n|---|---|---|---|---|\n| F1 | a | b | ok | e |\n`);
    expect(t?.columns).toEqual(["#", "criterion", "how to verify", "state", "evidence"]);
    expect(t?.rows[0]).toEqual({
      id: "F1",
      criterion: "a",
      verify: "b",
      state: "ok",
      evidence: "e",
    });
  });
});

describe("dominio-coerente em inglês", () => {
  let fx: Fixture;
  beforeEach(() => {
    fx = makeFixture();
    healthyEnglish(fx);
    fx.write(
      "docs/domain/mapa-de-contextos.md",
      "# Context map\n\n| Context | Purpose | Glossary |\n|---|---|---|\n| Billing | Charges the customer | .ai/CONTEXT.md |\n",
    );
    fx.write(".ai/CONTEXT.md", "# Glossary\n\n## Invoice\nA bill.\n");
  });
  afterEach(() => fx.cleanup());

  const findings = (domain: string, extra = ""): string[] => {
    fx.write(
      "docs/spec/SPEC-0002-billing.md",
      `# SPEC-0002 — Billing\n\n- **Status:** proposed\n- **Date:** 2026-10-07\n- **Depends on:** SPEC-0001\n\n## 1. Problem\nText.\n\n${domain}\n\n## 5. Acceptance criteria\n| # | Criterion | How to verify |\n|---|---|---|\n| F1 | Invoice never negative | test \`invoice\` |\n${extra}\n## 7. Out of scope\nNothing.\n`,
    );
    syncIndex(fx);
    return lintWiki({ root: fx.root, now: NOW })
      .filter((f) => f.rule === "dominio-coerente")
      .map((f) => `${f.severity}: ${f.message}`);
  };

  it("contexto e termos conhecidos passam", () => {
    expect(findings("## 2. Domain\n- **Context:** Billing\n- **Terms:** Invoice")).toEqual([]);
  });

  it("contexto fora do mapa e termo fora do glossário são apontados", () => {
    expect(findings("## 2. Domain\n- **Context:** Shipping\n- **Terms:** Parcel")).toEqual([
      "error: contexto 'Shipping' ausente de docs/domain/mapa-de-contextos.md",
      "warning: termo 'Parcel' ausente do glossário (.ai/CONTEXT.md ou .ai/contexts/)",
    ]);
  });

  it("§Model e §Plan em inglês são conferidos", () => {
    const extra = [
      "",
      "## 4. Model",
      "| Invariant | Command | Event | States |",
      "|---|---|---|---|",
      "| Total never negative | Issue | InvoiceIssued | draft → issued |",
      "",
      "## 6. Plan",
      "| T# | Criteria | Change | Depends |",
      "|---|---|---|---|",
      "| T1 | — | `src/a.ts` | T9 |",
      "",
    ].join("\n");
    expect(findings("## 2. Domain\n- **Context:** Billing\n- **Terms:** Invoice", extra)).toEqual([
      "error: invariante 'Total never negative' não cita um ID de critério",
      "error: critério F1 não é coberto por nenhuma tarefa da §Plano",
      "error: tarefa T1 depende de T9, que não existe",
    ]);
  });
});

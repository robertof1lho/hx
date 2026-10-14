// SPEC-0016 L3: página da feature gerada a partir de runs e git falsos; `--check` reprova
// bloco gerado editado à mão e aprova o recém-gerado.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runWikiCommand } from "../../src/wiki/command.ts";
import {
  type GitRunner,
  appendChangelog,
  checkFeature,
  parseAgentSections,
  parseChangelogEntry,
  readBlocks,
  writeFeature,
} from "../../src/wiki/feature.ts";
import { ADR_1, type Fixture, NOW, healthy, makeFixture } from "./fixture.ts";

const SPEC = `# SPEC-0001 — Fiação

- **Status:** implementada
- **Data:** 2026-09-01
- **Depende de:** ADR-0001

## 3. Critérios de aceite
| # | Critério | Como se verifica | Estado | Evidência |
|---|---|---|---|---|
| F1 | liga o fio | teste | ok | \`test/fio.test.ts\` |
`;

function fakeGit(): GitRunner {
  const out: Record<string, string> = {
    "diff --no-renames --numstat base123 --":
      "10\t2\tsrc/fio.ts\n3\t0\tdocs/adr/ADR-0002-fio.md\n1\t0\t.ai/CONTEXT.md\n4\t4\tdocs/index.md\n",
    "diff --no-renames --name-status base123 --":
      "M\tsrc/fio.ts\nA\tdocs/adr/ADR-0002-fio.md\nM\t.ai/CONTEXT.md\nM\tdocs/index.md\n",
    "ls-files --others --exclude-standard": "test/fio.test.ts\n",
  };
  return (args) => out[args.join(" ")] ?? null;
}

describe("wiki/feature (SPEC-0016 L3)", () => {
  let fx: Fixture;
  const runsDir = () => join(fx.root, ".ai/runs");

  beforeEach(() => {
    fx = makeFixture();
    healthy(fx);
    fx.write("docs/spec/SPEC-0001-fiacao.md", SPEC);
    fx.write("docs/adr/ADR-0002-fio.md", ADR_1.replace("0001", "0002"));
    fx.write("test/fio.test.ts", "a\nb\nc\n");
    const report = (id: string, spec: string, outcome: string) => ({
      runId: id,
      outcome,
      phases: ["IMPLEMENT", "VALIDATE", "REVIEW"],
      correctionLoops: 1,
      review: { status: "approved" },
      spend: { usd: 0.5, usdEquivalent: 0.5 },
      validation: "testes=ok",
      spec,
      baseCommit: "base123",
    });
    fx.write(
      ".ai/runs/20261001T000000-a/report.json",
      JSON.stringify(report("20261001T000000-a", "SPEC-0001", "completed")),
    );
    fx.write(
      ".ai/runs/20261001T000000-a/events.jsonl",
      [
        { kind: "validation", summary: "testes=ok wiki-regressao=ok", passed: true },
        { kind: "wiki_gate", passed: true },
        { kind: "wiki_impact", pages: ["docs/adr/ADR-0001-um-loop.md"] },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n"),
    );
    fx.write(
      ".ai/runs/20261002T000000-b/report.json",
      JSON.stringify(report("20261002T000000-b", "SPEC-0009", "completed")),
    );
  });
  afterEach(() => fx.cleanup());

  it("cria docs/features/SPEC-NNNN-<slug>.md com os blocos gerados de runs e git", () => {
    const r = writeFeature(fx.root, "SPEC-0001", { runsDir: runsDir(), git: fakeGit(), now: NOW });
    expect(r.created).toBe(true);
    expect(r.path).toBe("docs/features/SPEC-0001-fiacao.md");
    const text = readFileSync(join(fx.root, r.path), "utf-8");
    expect(text).toContain("# Feature SPEC-0001 — Fiação");
    expect(text).toContain("[SPEC-0001](../spec/SPEC-0001-fiacao.md)");
    for (const s of ["## Summary", "## Changelog entry", "## Open items"])
      expect(text).toContain(s);
    const b = readBlocks(text);
    expect(b.criterios).toContain("| F1 | liga o fio | ok | `test/fio.test.ts` |");
    expect(b.runs).toContain("1 run(s), 1 completed, 1 correction(s), US$ 0.5000");
    expect(b.runs).toContain("`20261001T000000-a`");
    expect(b.runs).not.toContain("20261002T000000-b"); // outra spec
    expect(b.portoes).toContain("testes=ok wiki-regressao=ok");
    expect(b.diff).toContain("Base `base123`");
    expect(b.diff).toContain("`src/fio.ts` | M | 10 | 2");
    expect(b.diff).not.toContain("docs/index.md"); // derivado, fora do diff
    expect(b.testes).toContain("`test/fio.test.ts`");
    expect(b.adrs).toContain("Created: ADR-0002");
    expect(b.adrs).toContain("Cited by the spec: ADR-0001");
    expect(b.glossario).toContain("`.ai/CONTEXT.md`");
    expect(b.paginas).toContain("`docs/adr/ADR-0001-um-loop.md`");
    expect(b.paginas).toContain("`docs/adr/ADR-0002-fio.md`");
  });

  it("--check aprova o recém-gerado e reprova bloco gerado editado à mão", () => {
    const opts = { runsDir: runsDir(), git: fakeGit(), now: NOW };
    const { path } = writeFeature(fx.root, "SPEC-0001", opts);
    expect(checkFeature(fx.root, "SPEC-0001", opts)).toEqual({ ok: true, path, stale: [] });
    const abs = join(fx.root, path);
    writeFileSync(abs, readFileSync(abs, "utf-8").replace("liga o fio", "liga o fio (editado)"));
    expect(checkFeature(fx.root, "SPEC-0001", opts)).toMatchObject({
      ok: false,
      stale: ["criterios"],
    });
  });

  it("regenerar preserva as seções livres e renova só os blocos", () => {
    const opts = { runsDir: runsDir(), git: fakeGit(), now: NOW };
    writeFeature(fx.root, "SPEC-0001", {
      ...opts,
      sections: { Summary: "Liga o fio.", "Open items": "None." },
    });
    const abs = join(fx.root, "docs/features/SPEC-0001-fiacao.md");
    writeFileSync(abs, readFileSync(abs, "utf-8").replace("US$ 0.5000 in total", "mexido"));
    const r = writeFeature(fx.root, "SPEC-0001", opts);
    expect(r.created).toBe(false);
    expect(r.content).toContain("Liga o fio.");
    expect(r.content).toContain("US$ 0.5000 in total");
    expect(checkFeature(fx.root, "SPEC-0001", opts).ok).toBe(true);
  });

  it("página antiga em português: as seções livres são trocadas no lugar, sem duplicar", () => {
    const opts = { runsDir: runsDir(), git: fakeGit(), now: NOW };
    const { content } = writeFeature(fx.root, "SPEC-0001", opts);
    const abs = join(fx.root, "docs/features/SPEC-0001-fiacao.md");
    writeFileSync(
      abs,
      content
        .replace("## Summary", "## Resumo")
        .replace("## Changelog entry", "## Entrada de changelog")
        .replace("## Open items", "## Pendências"),
    );
    const r = writeFeature(fx.root, "SPEC-0001", {
      ...opts,
      sections: { Summary: "Liga o fio.", "Changelog entry": "Fixed: o fio." },
    });
    expect(r.content).toContain("## Resumo\n\nLiga o fio.");
    expect(r.content).toContain("## Entrada de changelog\n\nFixed: o fio.");
    expect(r.content).not.toContain("## Summary");
    expect(r.content).not.toContain("## Changelog entry");
  });

  it("CLI: `hx wiki feature` cria e `--check` confere", () => {
    const out: string[] = [];
    const say = (l: string) => out.push(l);
    expect(runWikiCommand(["feature", "SPEC-0001", "--check"], fx.root, say, NOW)).toBe(1);
    expect(runWikiCommand(["feature", "SPEC-0001"], fx.root, say, NOW)).toBe(0);
    expect(out.at(-1)).toBe("criado docs/features/SPEC-0001-fiacao.md");
    expect(runWikiCommand(["feature", "SPEC-0001", "--check"], fx.root, say, NOW)).toBe(0);
    const abs = join(fx.root, "docs/features/SPEC-0001-fiacao.md");
    writeFileSync(abs, readFileSync(abs, "utf-8").replace("liga o fio", "x"));
    expect(runWikiCommand(["feature", "SPEC-0001", "--check"], fx.root, say, NOW)).toBe(1);
    expect(out.at(-1)).toContain("desatualizada");
    expect(runWikiCommand(["feature", "SPEC-0099"], fx.root, say, NOW)).toBe(1);
  });

  it("seções do agente e entrada de changelog são lidas da resposta", () => {
    const s = parseAgentSections(
      "## Resumo\nFaz X.\n\n## Entrada de changelog\nCorrigido: o fio.\n## Pendências\n- F2 parcial",
    );
    expect(s).toEqual({
      Summary: "Faz X.",
      "Changelog entry": "Corrigido: o fio.",
      "Open items": "- F2 parcial",
    });
    expect(
      parseAgentSections(
        "## Summary\nDoes X.\n\n## Changelog entry\nFixed: the wire.\n## Open items\nNone.",
      ),
    ).toEqual({
      Summary: "Does X.",
      "Changelog entry": "Fixed: the wire.",
      "Open items": "None.",
    });
    expect(parseChangelogEntry("Fixed: o fio", "x")).toEqual({
      category: "Corrigido",
      line: "o fio",
    });
    expect(parseChangelogEntry("", "Fiação")).toEqual({ category: "Modificado", line: "Fiação" });
  });

  it("CHANGELOG: cria [Unreleased], agrupa por categoria e não duplica", () => {
    appendChangelog(fx.root, { category: "Adicionado", line: "a (SPEC-0001)." });
    appendChangelog(fx.root, { category: "Corrigido", line: "b." });
    appendChangelog(fx.root, { category: "Adicionado", line: "c." });
    expect(appendChangelog(fx.root, { category: "Adicionado", line: "c." })).toBe(false);
    const text = readFileSync(join(fx.root, "CHANGELOG.md"), "utf-8");
    expect(text).toContain(
      "## [Unreleased]\n\n### Adicionado\n- a (SPEC-0001).\n- c.\n\n### Corrigido\n- b.\n",
    );
  });
});

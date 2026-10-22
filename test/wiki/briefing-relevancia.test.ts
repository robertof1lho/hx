// P2 (C2): wiki por relevância — `<wiki_preload>` com os ADRs dos marcadores `decisão` dos
// arquivos que a tarefa cita, e o `<wiki>` enxuto quando a wiki é grande.
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  MAX_DECISION_PAGES,
  buildBriefing,
  decisionPages,
  taskFiles,
  withWikiCatalog,
} from "../../src/wiki/briefing.ts";
import { type Fixture, healthy, makeFixture, syncIndex } from "./fixture.ts";

const adr = (n: number, title: string, status = "accepted") =>
  `# ADR-${String(n).padStart(4, "0")}: ${title}\n\n- **Status:** ${status}\n- **Date:** 2026-10-01\n\n## Context\nCorpo do ADR ${n}.\n`;

let fx: Fixture;
beforeEach(() => {
  fx = makeFixture();
  healthy(fx); // ADR-0001 + SPEC-0001
  const titles = ["", "", "Orçamento", "Compactação", "Workers", "Sandbox", "Proxy", "Fila"];
  for (let n = 2; n <= 7; n++) fx.write(`docs/adr/ADR-000${n}-a${n}.md`, adr(n, titles[n] ?? ""));
  fx.write("docs/adr/ADR-0008-velho.md", adr(8, "Velho", "superseded by ADR-0002"));
  syncIndex(fx);
  fx.write(
    "src/a.ts",
    "// decisão: ADR-0002\n// decisão: ADR-0003, ADR-0004\nexport const a = 1;\n",
  );
  fx.write("src/b.ts", "// decisão: ADR-0005\n// decisão: ADR-0008 (substituído)\n");
});
afterEach(() => fx.cleanup());

test("taskFiles: só caminhos citados que existem dentro da raiz", () => {
  expect(taskFiles(fx.root, "mude `src/a.ts` e src/b.ts. Nada em src/c.ts nem ../x.ts")).toEqual([
    "src/a.ts",
    "src/b.ts",
  ]);
  expect(decisionPages(fx.root, "mude src/a.ts")).toEqual(["ADR-0002", "ADR-0003", "ADR-0004"]);
});

test("X2: ADRs dos marcadores entram no preload, IDs citados primeiro, com teto", () => {
  const b = buildBriefing(fx.root, { task: "Ajuste src/b.ts e src/a.ts conforme ADR-0006" });
  expect(MAX_DECISION_PAGES).toBe(3);
  expect(b?.preloaded).toEqual([
    "docs/adr/ADR-0006-a6.md", // citado por ID: prioridade
    "docs/adr/ADR-0005-a5.md", // src/b.ts primeiro, como na tarefa; ADR-0008 substituído fica fora
    "docs/adr/ADR-0002-a2.md",
    "docs/adr/ADR-0003-a3.md", // teto de 3 por marcador: ADR-0004 fica fora
  ]);
  expect(b?.preload).toContain('reason="decision cited by a file the task names"');
  expect(b?.preload).toContain("Corpo do ADR 5.");
  expect(b?.preload).not.toContain("Corpo do ADR 4.");
});

test("X2: tarefa sem caminho de arquivo não muda o preload", () => {
  const b = buildBriefing(fx.root, { task: "Ajuste o proxy conforme ADR-0006" });
  expect(b?.preloaded).toEqual(["docs/adr/ADR-0006-a6.md"]);
});

test("X3: wiki grande e página que casa → catálogo enxuto com a página de entrada", () => {
  fx.write(
    "docs/concepts/visao-geral.md",
    "---\ntitle: Overview and where to start\ntype: concept\nstatus: current\nupdated: 2026-10-06\nsummary: s\n---\n\n# Overview\n\nTexto.\n",
  );
  syncIndex(fx);
  const b = buildBriefing(fx.root, { task: "Mexa na compactação do contexto", focusThreshold: 3 });
  expect(b?.focused).toBeDefined();
  const focused = b?.focused ?? "";
  expect(focused).toContain("ADR-0003 [accepted] Compactação");
  expect(focused).toContain("docs/concepts/visao-geral.md");
  expect(focused).not.toContain("Um loop só");
  expect(focused).toContain("the full catalog is docs/index.md");
  expect(focused.startsWith("<wiki>\n")).toBe(true);
  expect(focused.endsWith("\n</wiki>")).toBe(true);
  // o inteiro segue em `catalog`
  expect(b?.catalog).toContain("Um loop só");
  expect(focused.length).toBeLessThan(b?.catalog.length ?? 0);
});

test("X3: nada casa ou wiki pequena → sem enxuto (vale o catálogo inteiro)", () => {
  expect(
    buildBriefing(fx.root, { task: "xyz qwerty", focusThreshold: 3 })?.focused,
  ).toBeUndefined();
  expect(
    buildBriefing(fx.root, { task: "Mexa na compactação do contexto" })?.focused,
  ).toBeUndefined();
});

test("withWikiCatalog troca só o bloco <wiki>", () => {
  const ctx = "<a>\n1\n</a>\n\n<wiki>\nenxuto\n</wiki>\n\n<wiki_preload>\np\n</wiki_preload>";
  expect(withWikiCatalog(ctx, "<wiki>\ninteiro\n</wiki>")).toBe(
    "<a>\n1\n</a>\n\n<wiki>\ninteiro\n</wiki>\n\n<wiki_preload>\np\n</wiki_preload>",
  );
  expect(withWikiCatalog("sem wiki", "<wiki>\nx\n</wiki>")).toBe("sem wiki");
});

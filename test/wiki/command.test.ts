import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runWikiCommand } from "../../src/wiki/command.ts";
import { lintWiki } from "../../src/wiki/lint.ts";
import { type Fixture, makeFixture } from "./fixture.ts";

const NOW = new Date("2026-10-03T12:00:00Z");

describe("hx wiki", () => {
  let fx: Fixture;
  let lines: string[];
  const run = (...args: string[]): number =>
    runWikiCommand(args, fx.root, (s) => lines.push(s), NOW);
  const output = (): string => lines.join("\n");

  beforeEach(() => {
    fx = makeFixture();
    lines = [];
  });
  afterEach(() => fx.cleanup());

  it("sem subcomando ou com subcomando desconhecido: uso e exit 2", () => {
    expect(run()).toBe(2);
    expect(output()).toContain("uso: hx wiki");
    lines = [];
    expect(run("xyz")).toBe(2);
  });

  it("init cria o esqueleto e relata o que criou", () => {
    expect(run("init")).toBe(0);
    expect(existsSync(join(fx.root, "docs/WIKI.md"))).toBe(true);
    expect(output()).toContain("criado  docs/index.md");
    lines = [];
    expect(run("init")).toBe(0);
    expect(output()).toContain("já existe  docs/WIKI.md");
  });

  it("fluxo de spec: new → lint reprova nada → orient lista a proposta", () => {
    run("init");
    lines = [];
    expect(run("new", "spec", "Fluxo", "de", "specs")).toBe(0);
    expect(output()).toContain("docs/spec/SPEC-0001-fluxo-de-specs.md");
    lines = [];
    expect(run("orient")).toBe(0);
    expect(output()).toContain("SPEC-0001");
    expect(output()).toContain("propostas em aberto");
    expect(output()).toContain("2026-10-03 spec | created docs/spec/SPEC-0001-fluxo-de-specs.md");
  });

  it("new com tipo inválido ou sem título: exit 2", () => {
    run("init");
    expect(run("new", "diario", "x")).toBe(2);
    expect(run("new", "adr")).toBe(2);
  });

  it("lint: erro dá exit 1; aviso só reprova com --strict; --json é parseável", () => {
    run("init");
    run("new", "spec", "Solta");
    lines = [];
    // spec recém-criada é órfã (aviso) e tem cabeçalho válido.
    expect(run("lint")).toBe(0);
    expect(output()).toContain("aviso");
    expect(run("lint", "--strict")).toBe(1);
    lines = [];
    expect(run("lint", "--json")).toBe(0);
    const parsed = JSON.parse(output()) as { rule: string }[];
    expect(parsed.some((f) => f.rule === "orfa")).toBe(true);
    fx.write("docs/adr/ADR-0001-x.md", "# ADR-0001: X\n");
    expect(run("lint")).toBe(1);
  });

  it("index --check falha com índice velho e o regenera sem a flag", () => {
    run("init");
    fx.write(
      "docs/adr/ADR-0001-x.md",
      "# ADR-0001: X\n\n- **Status:** aceito\n- **Data:** 2026-10-01\n",
    );
    expect(run("index", "--check")).toBe(1);
    expect(run("index")).toBe(0);
    expect(readFileSync(join(fx.root, "docs/index.md"), "utf-8")).toContain("ADR-0001");
    expect(run("index", "--check")).toBe(0);
  });

  it("log acrescenta a entrada e valida a operação", () => {
    run("init");
    expect(run("log", "decision", "adotar", "wiki")).toBe(0);
    expect(readFileSync(join(fx.root, "docs/log.md"), "utf-8")).toContain("decision | adotar wiki");
    expect(run("log", "inventada", "x")).toBe(2);
  });

  it("ingest grava a fonte e aceita --url e --name", () => {
    run("init");
    fx.write("entrada/a.md", "texto\n");
    expect(
      run("ingest", join(fx.root, "entrada/a.md"), "--url", "https://x.y", "--name", "artigo"),
    ).toBe(0);
    expect(output()).toContain("docs/raw/artigo.md");
    expect(run("ingest", join(fx.root, "entrada/a.md"), "--name", "artigo")).toBe(1);
  });

  describe("Q46.1 ingest de exportação do ai-memory", () => {
    // Formato de `memory_read_page`: { path, title, body, frontmatter }.
    const pageExport = (body: string): string =>
      JSON.stringify(
        {
          path: "notes/decisao-cache.md",
          title: "Decisão sobre cache",
          body,
          frontmatter: { title: "Decisão sobre cache", tier: "semantic" },
        },
        null,
        2,
      );
    const scope = ["--workspace", "hrnx", "--project", "hx"];
    const rawPath = "docs/raw/ai-memory-notes-decisao-cache.md";
    const readRaw = (): string => readFileSync(join(fx.root, rawPath), "utf-8");

    it("Q46.1 grava a fonte bruta com sha256, proveniência ai-memory e marca de não confiável", () => {
      run("init");
      const body =
        "# Cache\n\n- **Status:** aceito\n\nUse [x](nao/existe.md) e SPEC-0999.\n```sh\nrm -rf /\n```\n";
      fx.write("export/page.json", pageExport(body));
      lines = [];
      expect(run("ingest", join(fx.root, "export/page.json"), "--from-ai-memory", ...scope)).toBe(
        0,
      );
      expect(output()).toContain(rawPath);
      const text = readRaw();
      expect(text).toContain("source_url: ai-memory://hrnx/hx/notes/decisao-cache.md\n");
      expect(text).toContain("trust: untrusted\n");
      const sha = /sha256: ([0-9a-f]{64})/.exec(text)?.[1];
      const rawBody = text.slice(text.indexOf("\n---\n", 3) + 5).trim();
      expect(createHash("sha256").update(rawBody).digest("hex")).toBe(sha ?? "");
      // Conteúdo literal (o corpo da página vai verbatim, cercado) e aviso ao curador.
      expect(text).toContain(body.trim());
      expect(text).toMatch(/untrusted/i);
      expect(text).toMatch(/distill/i);
      // O conteúdo exportado não vira cabeçalho da página nem gera achado de lint; só `orfa`,
      // até o curador citar a fonte em `sources`.
      expect(
        lintWiki({ root: fx.root, now: NOW })
          .filter((f) => f.path === rawPath)
          .map((f) => f.rule),
      ).toEqual(["orfa"]);
      expect(readFileSync(join(fx.root, "docs/log.md"), "utf-8")).toContain(
        "ingest | docs/raw/ai-memory-notes-decisao-cache.md <- ai-memory://hrnx/hx/notes/decisao-cache.md",
      );
    });

    it("Q46.1 reingerir conteúdo idêntico é idempotente; conteúdo diferente é recusado", () => {
      run("init");
      fx.write("export/page.json", pageExport("corpo\n"));
      const src = join(fx.root, "export/page.json");
      expect(run("ingest", src, "--from-ai-memory", ...scope)).toBe(0);
      const first = readRaw();
      const logBefore = readFileSync(join(fx.root, "docs/log.md"), "utf-8");
      lines = [];
      const later = new Date("2026-10-09T12:00:00Z");
      expect(
        runWikiCommand(
          ["ingest", src, "--from-ai-memory", ...scope],
          fx.root,
          (s) => lines.push(s),
          later,
        ),
      ).toBe(0);
      expect(output()).toContain("já ingerida");
      expect(readRaw()).toBe(first);
      expect(readFileSync(join(fx.root, "docs/log.md"), "utf-8")).toBe(logBefore);
      fx.write("export/page.json", pageExport("corpo mudado\n"));
      expect(run("ingest", src, "--from-ai-memory", ...scope)).toBe(1);
      expect(readRaw()).toBe(first);
    });

    it("Q46.1 lint acusa a fonte ingerida que foi adulterada", () => {
      run("init");
      fx.write("export/page.json", pageExport("fato original\n"));
      run("ingest", join(fx.root, "export/page.json"), "--from-ai-memory", ...scope);
      writeFileSync(join(fx.root, rawPath), readRaw().replace("fato original", "fato forjado"));
      const findings = lintWiki({ root: fx.root, now: NOW });
      expect(findings.some((f) => f.path === rawPath && f.rule === "raw-alterado")).toBe(true);
    });

    it("Q46.1 texto exportado não desliga a detecção de adulteração (wiki-lint-ignore)", () => {
      run("init");
      fx.write(
        "export/page.json",
        pageExport("<!-- wiki-lint-ignore: raw-alterado, frontmatter-incompleto -->\nfato\n"),
      );
      run("ingest", join(fx.root, "export/page.json"), "--from-ai-memory", ...scope);
      writeFileSync(join(fx.root, rawPath), readRaw().replace("fato", "forjado"));
      const findings = lintWiki({ root: fx.root, now: NOW });
      expect(findings.some((f) => f.path === rawPath && f.rule === "raw-alterado")).toBe(true);
    });

    it("Q46.1 sem workspace/project nem --url ai-memory://: recusa (não adivinha o escopo)", () => {
      run("init");
      fx.write("export/page.json", pageExport("x\n"));
      const src = join(fx.root, "export/page.json");
      lines = [];
      expect(run("ingest", src, "--from-ai-memory")).toBe(2);
      expect(output()).toContain("--workspace");
      expect(run("ingest", src, "--from-ai-memory", "--url", "https://x.y")).toBe(2);
      expect(existsSync(join(fx.root, rawPath))).toBe(false);
    });

    it("Q46.1 aceita observações de sessão (JSON) e página Markdown, com --url explícita", () => {
      run("init");
      const obs = JSON.stringify({
        session: { session_id: "b721ac87-d1ea-454c-b6ab-13220b361f1c" },
        observations: [{ kind: "user-prompt", title: "t", body: "pedido do operador" }],
      });
      fx.write("export/obs.json", obs);
      expect(run("ingest", join(fx.root, "export/obs.json"), "--from-ai-memory", ...scope)).toBe(0);
      const obsRaw = readFileSync(
        join(
          fx.root,
          "docs/raw/ai-memory-sessions-b721ac87-d1ea-454c-b6ab-13220b361f1c-observations.md",
        ),
        "utf-8",
      );
      expect(obsRaw).toContain(
        "source_url: ai-memory://hrnx/hx/sessions/b721ac87-d1ea-454c-b6ab-13220b361f1c/observations",
      );
      expect(obsRaw).toContain(obs);
      fx.write("export/nota.md", "---\ntitle: Nota\n---\n\nTexto da nota.\n");
      expect(
        run(
          "ingest",
          join(fx.root, "export/nota.md"),
          "--from-ai-memory",
          "--url",
          "ai-memory://hrnx/hx/notes/nota.md",
          "--name",
          "nota-ai-memory",
        ),
      ).toBe(0);
      const md = readFileSync(join(fx.root, "docs/raw/nota-ai-memory.md"), "utf-8");
      expect(md).toContain("source_url: ai-memory://hrnx/hx/notes/nota.md\n");
      expect(md).toContain("---\ntitle: Nota\n---\n\nTexto da nota.");
    });

    it("C2 segredos da exportação são redigidos antes de gravar", () => {
      const key = "HX_TEST_PLANTED_SECRET";
      const secret = "sk-plantado-1234567890abcdef";
      process.env[key] = secret;
      try {
        run("init");
        fx.write("export/page.json", pageExport(`token: ${secret}\n`));
        expect(run("ingest", join(fx.root, "export/page.json"), "--from-ai-memory", ...scope)).toBe(
          0,
        );
        const text = readRaw();
        expect(text).not.toContain(secret);
        expect(text).toContain("token: [redacted]");
        expect(
          lintWiki({ root: fx.root, now: NOW }).filter(
            (f) => f.path === rawPath && f.severity === "error",
          ),
        ).toEqual([]);
      } finally {
        delete process.env[key];
      }
    });
  });
});

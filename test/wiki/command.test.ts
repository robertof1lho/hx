import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runWikiCommand } from "../../src/wiki/command.ts";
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
    expect(output()).toContain("2026-10-03 spec | criada docs/spec/SPEC-0001-fluxo-de-specs.md");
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
});

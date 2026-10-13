// ADR-0038 C1: presets de pilha (allowlist, portões, setup e manifestos) e a detecção pelos
// manifestos ou pelo texto dos ADRs/AGENTS.md.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  STACK_IDS,
  STACK_PRESETS,
  detectProjectStack,
  parseStackId,
  presetGates,
  stackFromText,
} from "../../src/config/stack-presets.ts";

function put(root: string, rel: string, body = ""): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
}

const tmp = (): string => mkdtempSync(join(tmpdir(), "hx-preset-"));

describe("presets", () => {
  test("ao menos 6 pilhas, cada uma com allowlist, portões, setup e manifestos", () => {
    expect(STACK_IDS.length).toBeGreaterThanOrEqual(6);
    for (const id of STACK_IDS) {
      const p = STACK_PRESETS[id];
      expect(p.id).toBe(id);
      expect(p.allow.length).toBeGreaterThan(0);
      expect(p.gates.length).toBeGreaterThan(0);
      expect(p.setup.length).toBeGreaterThan(0);
      expect(p.manifests.length).toBeGreaterThan(0);
      // nenhum portão fica bloqueado pela allowlist do próprio preset
      for (const g of p.gates)
        expect(p.allow.some((a) => g.cmd === a || g.cmd.startsWith(`${a} `))).toBe(true);
    }
  });

  test("Python com uv: os comandos que faltaram no run do finance-plan", () => {
    const p = STACK_PRESETS["python-uv"];
    expect(p.allow).toEqual(
      expect.arrayContaining(["uv run", "python", "python -m pytest", "pytest", "ruff", "mypy"]),
    );
    expect(p.gates.map((g) => g.cmd)).toEqual([
      "uv run pytest -q",
      "uv run ruff check .",
      "uv run mypy src",
    ]);
    expect(p.setup).toEqual(["uv sync --all-extras --all-groups"]);
    expect(p.manifests).toEqual(["pyproject.toml", "uv.lock"]);
    expect(p.ignore).toContain(".venv/");
  });
});

describe("detecção", () => {
  test.each([
    ["uv.lock", "python-uv"],
    ["pnpm-lock.yaml", "node-pnpm"],
    ["bun.lock", "bun"],
    ["package-lock.json", "node-npm"],
    ["go.mod", "go"],
    ["Cargo.toml", "rust"],
  ])("manifesto %s → %s", (file, id) => {
    const root = tmp();
    put(root, file);
    if (file.endsWith("lock.yaml") || file.endsWith(".lock") || file.endsWith("lock.json"))
      put(root, file.startsWith("uv") ? "pyproject.toml" : "package.json", "{}");
    expect(detectProjectStack(root)).toEqual({ id: id as never, source: "manifest" });
  });

  test("pyproject com [tool.uv] é uv; sem ele é pip", () => {
    const uv = tmp();
    put(uv, "pyproject.toml", '[project]\nname = "x"\n\n[tool.uv]\npackage = false\n');
    expect(detectProjectStack(uv)?.id).toBe("python-uv");
    const pip = tmp();
    put(pip, "pyproject.toml", '[project]\nname = "x"\n');
    expect(detectProjectStack(pip)).toEqual({ id: "python-pip", source: "manifest" });
  });

  test("projeto novo: a pilha vem do ADR (o caso do finance-plan)", () => {
    const root = tmp();
    put(
      root,
      "docs/adr/ADR-0001-python-3-12-com-uv-como-linguagem-e-runtime.md",
      "# ADR-0001: Python 3.12 com uv como linguagem e runtime\n\nUsamos uv para dependências.",
    );
    put(root, "AGENTS.md", "Run `python -m uvicorn app:app` locally.");
    expect(detectProjectStack(root)).toEqual({ id: "python-uv", source: "docs" });
  });

  test("sem ADR, o AGENTS.md decide; sem nada, null", () => {
    const root = tmp();
    expect(detectProjectStack(root)).toBeNull();
    put(root, "AGENTS.md", "A Go 1.23 service; `go test ./...` checks it.");
    expect(detectProjectStack(root)?.id).toBe("go");
  });

  test("manifesto ambíguo é refinado pelo ADR da mesma família, nunca por outra", () => {
    const root = tmp();
    put(root, "package.json", "{}");
    put(root, "docs/adr/ADR-0001-x.md", "TypeScript com Bun como runtime.");
    expect(detectProjectStack(root)).toEqual({ id: "bun", source: "docs" });
    const other = tmp();
    put(other, "package.json", "{}");
    put(other, "docs/adr/ADR-0001-x.md", "Rust com cargo.");
    expect(detectProjectStack(other)).toEqual({ id: "node-npm", source: "manifest" });
  });

  test.each([
    ["Python 3.12 com uv; FastAPI", "python-uv"],
    ["Python 3.12, pytest e pip", "python-pip"],
    ["Node 22 com pnpm workspaces", "node-pnpm"],
    ["TypeScript on Node.js with npm", "node-npm"],
    ["Escrito em Rust (cargo workspaces)", "rust"],
    ["Serviço em Go com go.mod", "go"],
    ["TypeScript com Bun", "bun"],
    ["uvicorn só, sem linguagem", null],
    ["vamos go embora", null],
  ])("texto %j → %s", (text, id) => {
    expect(stackFromText(text)).toBe(id as never);
  });

  test("valor explícito", () => {
    expect(parseStackId("rust")).toBe("rust");
    expect(parseStackId("cobol")).toBeNull();
  });
});

describe("detecção pela decisão, não pelas alternativas", () => {
  test("ADR 'TypeScript sobre Bun' que rejeita Python numa tabela → bun (regressão do finance-plan)", () => {
    const root = tmp();
    put(
      root,
      "docs/adr/ADR-0001-typescript-sobre-bun.md",
      [
        "# ADR-0001: TypeScript sobre Bun como linguagem e runtime",
        "",
        "## Decisão",
        "Usar TypeScript rodando com Bun.",
        "",
        "## Alternativas consideradas",
        "| Opção | Por que não |",
        "|---|---|",
        "| Python | Fora da escolha do dono. |",
        "Python com FastAPI também foi visto.",
      ].join("\n"),
    );
    expect(detectProjectStack(root)).toEqual({ id: "bun", source: "docs" });
  });

  test("Python decidido no título continua Python", () => {
    const root = tmp();
    put(root, "docs/adr/ADR-0001-python-com-uv.md", "# ADR-0001: Python 3.12 com uv\n\nUsar uv.\n");
    expect(detectProjectStack(root)?.id).toBe("python-uv");
  });
});

describe("presetGates", () => {
  test("bun com scripts.lint: portão lint antes de testes", () => {
    const root = tmp();
    put(root, "package.json", JSON.stringify({ scripts: { lint: "biome check ." } }));
    expect(presetGates("bun", root)).toEqual([
      { name: "tipos", cmd: "bun x tsc --noEmit" },
      { name: "lint", cmd: "bun run lint" },
      { name: "testes", cmd: "bun test" },
    ]);
  });

  test("bun sem scripts.lint (ou sem package.json legível): sem portão lint", () => {
    const sem = tmp();
    put(sem, "package.json", JSON.stringify({ scripts: { test: "bun test" } }));
    expect(presetGates("bun", sem)).toEqual(STACK_PRESETS.bun.gates);
    const quebrado = tmp();
    put(quebrado, "package.json", "{ não é json");
    expect(presetGates("bun", quebrado)).toEqual(STACK_PRESETS.bun.gates);
    expect(presetGates("bun", tmp())).toEqual(STACK_PRESETS.bun.gates);
  });

  test("npm e pnpm ficam como estão (lint incondicional)", () => {
    const root = tmp();
    put(root, "package.json", "{}");
    expect(presetGates("node-npm", root)).toEqual(STACK_PRESETS["node-npm"].gates);
    expect(presetGates("node-pnpm", root)).toEqual(STACK_PRESETS["node-pnpm"].gates);
  });
});

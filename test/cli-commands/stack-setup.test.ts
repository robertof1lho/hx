// ADR-0038: o preset da pilha entra no `.hx/config.toml` (portões, allowlist, `[setup]`) e no
// `.gitignore` com edição cirúrgica — o conteúdo do usuário fica como estava.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { applyStackPreset, setTomlValue } from "../../src/cli-commands/stack-setup.ts";
import { loadConfig } from "../../src/config/index.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { agenticTools } from "../../src/tools/agentic.ts";
import { EnvSetup } from "../../src/validation/setup.ts";
import { fakeOps } from "../fake-ops.ts";

function put(root: string, rel: string, body: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
}

const USER = `# minha config, não mexa
[operations]
backend = "local"

[validation]
review_enabled = true   # comentário do usuário
`;

/** `loadConfig` importa o TOML (cache por caminho): recarrega por uma cópia em outro diretório. */
async function reload(root: string) {
  const copy = mkdtempSync(join(tmpdir(), "hx-stacksetup-reload-"));
  put(copy, ".hx/config.toml", readFileSync(join(root, ".hx/config.toml"), "utf8"));
  const cfg = await loadConfig(copy);
  return { ...cfg, projectRoot: root };
}

function project(cfgText = USER): string {
  const root = mkdtempSync(join(tmpdir(), "hx-stacksetup-"));
  put(root, ".hx/config.toml", cfgText);
  put(root, ".gitignore", ".ai/runs/\n.env\n");
  return root;
}

describe("applyStackPreset", () => {
  test("projeto novo com ADR de uv: portões, allowlist, [setup] e .gitignore; usuário intacto", async () => {
    const root = project();
    put(root, "docs/adr/ADR-0001-python-com-uv.md", "# Python 3.12 com uv\n");
    const cfg = await loadConfig(root);
    const lines: string[] = [];
    const a = applyStackPreset(cfg, { print: (s) => lines.push(s) });
    expect(a?.preset.id).toBe("python-uv");
    expect(a?.source).toBe("docs");
    const text = readFileSync(join(root, ".hx/config.toml"), "utf8");
    expect(text.startsWith(USER)).toBe(true);
    // o arquivo recarregado tem o que o run precisa
    const again = await reload(root);
    expect(again.gates.map((g) => g.cmd)).toEqual([
      "uv run pytest -q",
      "uv run ruff check .",
      "uv run mypy src",
    ]);
    expect(again.allowCommands).toEqual(
      expect.arrayContaining(["git commit", "uv run", "python -m pytest", "ruff", "mypy"]),
    );
    expect(again.setup).toMatchObject({
      stack: "python-uv",
      commands: ["uv sync --all-extras --all-groups"],
      manifests: ["pyproject.toml", "uv.lock"],
    });
    // o cfg em memória já reflete o arquivo
    expect(cfg.gates).toEqual(again.gates);
    expect(cfg.allowCommands).toEqual(again.allowCommands);
    expect(cfg.setup).toEqual(again.setup);
    const ignore = readFileSync(join(root, ".gitignore"), "utf8");
    expect(ignore).toContain(".ai/runs/\n.env\n");
    expect(ignore).toContain(".venv/");
    expect(ignore).toContain("__pycache__/");
    expect(lines.join("\n")).toContain("Pilha: Python com uv");
    // idempotente: rodar de novo não duplica nada
    applyStackPreset(again);
    expect(readFileSync(join(root, ".hx/config.toml"), "utf8")).toBe(text);
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe(ignore);
  });

  test("projeto existente: gates=false mantém os portões detectados; allowlist do usuário cresce", async () => {
    const root = project(`${USER}
[tools]
allow_commands = ["make docs",
                  "git status"]   # do usuário

[[validation.gates]]
name = "testes"
cmd  = "uv run pytest"
`);
    put(root, "pyproject.toml", '[project]\nname = "x"\n');
    put(root, "uv.lock", "");
    const cfg = await loadConfig(root);
    const a = applyStackPreset(cfg, { gates: false });
    expect(a?.source).toBe("manifest");
    expect(a?.gatesWritten).toEqual([]);
    const again = await reload(root);
    expect(again.gates.map((g) => g.cmd)).toEqual(["uv run pytest"]);
    expect(again.allowCommands.slice(0, 2)).toEqual(["make docs", "git status"]);
    expect(again.allowCommands).toEqual(expect.arrayContaining(["uv run", "uv run pytest"]));
    expect(again.setup?.commands).toEqual(["uv sync --all-extras --all-groups"]);
  });

  test("[setup] do usuário não é trocado; pilha desconhecida não muda nada", async () => {
    const custom = project(`${USER}\n[setup]\ncommands = ["make deps"]\n`);
    put(custom, "go.mod", "module x\n");
    const cfg = await loadConfig(custom);
    expect(applyStackPreset(cfg)?.setupWritten).toBe(false);
    expect((await reload(custom)).setup?.commands).toEqual(["make deps"]);
    const empty = project();
    expect(applyStackPreset(await loadConfig(empty))).toBeNull();
    expect(readFileSync(join(empty, ".hx/config.toml"), "utf8")).toBe(USER);
  });

  test("pilha explícita vence a detecção", async () => {
    const root = project();
    put(root, "docs/adr/ADR-0001-x.md", "Python com uv");
    const a = applyStackPreset(await loadConfig(root), { stack: "rust" });
    expect(a?.preset.id).toBe("rust");
    expect(a?.source).toBe("explicit");
  });
});

test("C3: depois do preset, o commit do esqueleto não é recusado por falta de portões; o setup roda antes", async () => {
  const root = project();
  put(root, "docs/adr/ADR-0001-python-com-uv.md", "# Python 3.12 com uv\n");
  const cfg = await loadConfig(root);
  // sem preset: a recusa do run do finance-plan
  const log = new EventLog(mkdtempSync(join(tmpdir(), "hx-stacksetup-log-")), { echo: false });
  const before = agenticTools(cfg, log, { ops: fakeOps() }).find((t) => t.name === "commit");
  expect(await before?.fn({ message: "scaffold" })).toContain("no validation gates are configured");
  applyStackPreset(cfg);
  const order: string[] = [];
  const ops = fakeOps((cmd) => {
    order.push(cmd);
    return cmd === "git rev-parse HEAD" ? { stdout: `${"a".repeat(40)}\n` } : {};
  });
  const setup = new EnvSetup({
    setup: cfg.setup ?? { commands: [], manifests: [], timeoutS: 1 },
    network: "teste",
    readManifest: (rel) => (rel === "pyproject.toml" ? "x" : null),
    emit: () => {},
    run: async (cmd) => {
      order.push(`setup:${cmd}`);
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  });
  const tools = agenticTools(cfg, log, { ops, setup, identity: { name: "t", email: "t@t" } });
  const out = await tools.find((t) => t.name === "commit")?.fn({ message: "scaffold" });
  expect(out).not.toContain("BLOCKED");
  expect(order.slice(0, 4)).toEqual([
    "setup:uv sync --all-extras --all-groups",
    "uv run pytest -q",
    "uv run ruff check .",
    "uv run mypy src",
  ]);
});

test("setTomlValue troca um array em várias linhas sem quebrar o resto", () => {
  const text = '[tools]\nallow_commands = ["a",\n  "b"]\nother = 1\n\n[x]\ny = 2\n';
  const out = setTomlValue(text, "tools", "allow_commands", '["c"]');
  expect(out).toBe('[tools]\nallow_commands = ["c"]\nother = 1\n\n[x]\ny = 2\n');
  expect(Bun.TOML.parse(out)).toEqual({ tools: { allow_commands: ["c"], other: 1 }, x: { y: 2 } });
});

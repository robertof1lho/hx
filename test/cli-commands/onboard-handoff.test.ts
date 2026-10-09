// ADR-0037 (adendo): o fim do `hx onboard` entrega o projeto ao Claude Code — `.mcp.json` com o
// servidor MCP do hx, o brief do orquestrador no CLAUDE.md e o `claude` aberto com o 1º prompt.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileAsker } from "../../src/cli-commands/asker.ts";
import {
  BRIEF,
  CLAUDE_PROMPT,
  type ClaudeLauncher,
  ensureMcpJson,
  hxMcpEntry,
} from "../../src/cli-commands/onboard-handoff.ts";
import { onboardCommand, parseOnboardArgs } from "../../src/cli-commands/onboard.ts";
import { scaffoldProject } from "../../src/cli-commands/project-template.ts";
import { loadConfig } from "../../src/config/index.ts";

function put(root: string, rel: string, body: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
}

describe("registro do MCP do hx (C2)", () => {
  test("binário compilado: o próprio executável, com --root absoluto e a chave por referência", () => {
    const e = hxMcpEntry("/p/app", "HX_PROXY_KEY", {
      execPath: "/home/u/.local/bin/hx-exe",
      argv1: "/$bunfs/root/hx-exe",
    });
    expect(e).toEqual({
      command: "/home/u/.local/bin/hx-exe",
      args: ["mcp", "--root", "/p/app"],
      env: { HX_PROXY_KEY: "${HX_PROXY_KEY}" },
    });
  });

  test("do código-fonte: bun + o cli.ts absoluto", () => {
    const e = hxMcpEntry("/p/app", "OUTRA_KEY", {
      execPath: "/usr/bin/bun",
      argv1: "/src/hx/src/cli.ts",
    });
    expect(e.command).toBe("/usr/bin/bun");
    expect(e.args).toEqual(["/src/hx/src/cli.ts", "mcp", "--root", "/p/app"]);
    expect(e.env).toEqual({ OUTRA_KEY: "${OUTRA_KEY}" });
  });

  test("cria o .mcp.json e nunca grava o valor da chave", () => {
    const root = mkdtempSync(join(tmpdir(), "hx-mcp-"));
    const prev = process.env.HX_PROXY_KEY;
    process.env.HX_PROXY_KEY = "sk-segredo-123";
    try {
      const entry = hxMcpEntry(root, "HX_PROXY_KEY", { execPath: "/bin/hx-exe", argv1: "x" });
      expect(ensureMcpJson(root, entry)).toBe("created");
      const text = readFileSync(join(root, ".mcp.json"), "utf8");
      expect(text).not.toContain("sk-segredo-123");
      expect(JSON.parse(text)).toEqual({ mcpServers: { hx: entry } });
      expect(ensureMcpJson(root, entry)).toBe("unchanged");
    } finally {
      process.env.HX_PROXY_KEY = prev;
    }
  });

  test("um .mcp.json existente é mesclado: os outros servidores e chaves ficam", () => {
    const root = mkdtempSync(join(tmpdir(), "hx-mcp-"));
    put(
      root,
      ".mcp.json",
      JSON.stringify({
        mcpServers: {
          outro: { command: "outro-mcp" },
          hx: { command: "velho", args: [] },
        },
        extra: true,
      }),
    );
    const entry = hxMcpEntry(root, "HX_PROXY_KEY", { execPath: "/bin/hx-exe", argv1: "x" });
    expect(ensureMcpJson(root, entry)).toBe("updated");
    const j = JSON.parse(readFileSync(join(root, ".mcp.json"), "utf8"));
    expect(j.extra).toBe(true);
    expect(j.mcpServers.outro).toEqual({ command: "outro-mcp" });
    expect(j.mcpServers.hx).toEqual(entry);
  });

  test("um .mcp.json inválido não é sobrescrito", () => {
    const root = mkdtempSync(join(tmpdir(), "hx-mcp-"));
    put(root, ".mcp.json", "{ quebrado");
    const entry = hxMcpEntry(root, "HX_PROXY_KEY", { execPath: "/bin/hx-exe", argv1: "x" });
    expect(ensureMcpJson(root, entry)).toBe("invalid");
    expect(readFileSync(join(root, ".mcp.json"), "utf8")).toBe("{ quebrado");
  });
});

// ---------- --handoff num projeto já onboardado ----------

const SPEC = `# SPEC-0001 — Planejar finanças

- **Status:** proposta
- **Data:** 2026-10-08

## 1. Problema
Planejar as finanças da casa.
`;

const ADR = `# ADR-0001: TypeScript com Bun

- **Status:** proposta
- **Data:** 2026-10-08

## Decisão
Bun.
`;

const SCAFFOLD = `## Goal
Create the skeleton.

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| C1 | bun test passes | \`bun test\` exits 0 |

## Done when
Gates green.
`;

/** Projeto como o onboarding (modo novo) o deixa: visão, ADR, tarefa do esqueleto. */
function onboarded(): string {
  const root = mkdtempSync(join(tmpdir(), "hx-handoff-"));
  scaffoldProject(root, { name: "app" });
  put(root, "config.toml", '[operations]\nbackend = "local"\n');
  put(root, "docs/spec/SPEC-0001-planejar-financas.md", SPEC);
  put(root, "docs/adr/ADR-0001-typescript-com-bun.md", ADR);
  put(root, ".ai/onboard/scaffold-task.md", SCAFFOLD);
  put(root, ".ai/onboard/gates.json", '[{"name":"testes","cmd":"bun test"}]\n');
  return root;
}

class FakeLauncher implements ClaudeLauncher {
  launched: { bin: string; args: string[]; cwd: string }[] = [];
  constructor(private bin: string | null) {}
  find(): string | null {
    return this.bin;
  }
  async launch(bin: string, args: string[], cwd: string): Promise<number> {
    this.launched.push({ bin, args, cwd });
    return 0;
  }
}

async function handoff(root: string, answers: string, launcher?: ClaudeLauncher) {
  const cfg = await loadConfig(root);
  const lines: string[] = [];
  const file = fileAsker(answers);
  // o asker de arquivo não ecoa a pergunta; aqui ela entra na saída para o teste ver
  const asker = {
    ...file,
    confirm: async (key: "claude", prompt: string, dflt: boolean) => {
      lines.push(prompt);
      return file.confirm(key, prompt, dflt);
    },
  };
  const code = await onboardCommand(
    cfg,
    { handoff: true },
    {
      runner: async () => {
        throw new Error("--handoff não roda agente");
      },
      asker: asker as typeof file,
      print: (s) => lines.push(s),
      hxHost: { execPath: "/opt/hx/hx-exe", argv1: "/$bunfs/root/hx-exe" },
      ccUserSettings: join(root, "nao-existe-settings-do-usuario.json"),
      ...(launcher ? { claude: launcher } : {}),
    },
  );
  return { code, out: lines.join("\n") };
}

describe("hx onboard --handoff (C3, C4, C5)", () => {
  test("parseOnboardArgs aceita --handoff e --verbose", () => {
    expect(parseOnboardArgs(["--handoff", "--verbose"])).toEqual({
      handoff: true,
      verbose: true,
    });
  });

  test("C5/C4: sim e claude no PATH → .mcp.json, brief no CLAUDE.md e o claude com o prompt", async () => {
    const root = onboarded();
    const launcher = new FakeLauncher("/usr/bin/claude");
    const { code, out } = await handoff(root, '{"confirm":{"claude":true}}', launcher);
    expect(code).toBe(0);
    // MCP registrado com o executável absoluto
    const mcp = JSON.parse(readFileSync(join(root, ".mcp.json"), "utf8"));
    expect(mcp.mcpServers.hx.command).toBe("/opt/hx/hx-exe");
    expect(mcp.mcpServers.hx.args).toEqual(["mcp", "--root", root]);
    // ADR-0040: statusline e hooks do hx no .claude/settings.json do projeto
    const cc = JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf8"));
    expect(cc.statusLine).toEqual({
      type: "command",
      command: "/opt/hx/hx-exe cc statusline",
      refreshInterval: 5,
    });
    expect(cc.hooks.PostToolUse).toEqual([
      { matcher: "mcp__hx__.*", hooks: [{ type: "command", command: "/opt/hx/hx-exe cc hook" }] },
    ]);
    expect(out).toContain("a sua statusline de usuário continua aparecendo");
    // CLAUDE.md importa o brief, e o brief aponta as páginas e a primeira tarefa
    const claude = readFileSync(join(root, "CLAUDE.md"), "utf8");
    expect(claude).toContain("@AGENTS.md");
    expect(claude).toContain(`@${BRIEF}`);
    const brief = readFileSync(join(root, BRIEF), "utf8");
    expect(brief).toContain("docs/spec/SPEC-0001-planejar-financas.md");
    expect(brief).toContain("docs/adr/ADR-0001-typescript-com-bun.md");
    expect(brief).toContain(".ai/onboard/scaffold-task.md");
    expect(brief).toContain("hx_start");
    expect(brief).toContain("hx_wait");
    expect(brief).toContain("hx_interrupt");
    // gestão de runs: as quatro ferramentas e a política de quando usar
    expect(brief).toContain("## Managing runs");
    for (const tool of ["hx_pause", "hx_continue", "hx_delete_run", "hx_forget_project"])
      expect(brief).toContain(tool);
    expect(brief).toContain("Pause only when the user asks");
    expect(brief).toContain("your own failed corrective attempts");
    expect(brief).toContain("never touches the");
    expect(brief).toContain("proposta");
    expect(brief).toContain("Brazilian Portuguese");
    // ADR-0038: a pilha (Bun) já dá os portões no --handoff; nada fica para o --gates
    expect(brief).not.toContain("onboard --gates");
    // antes do primeiro run, o doctor confirma o ambiente
    expect(brief).toContain("/opt/hx/hx-exe doctor");
    expect(brief.split("\n").length).toBeLessThanOrEqual(95);
    // o claude abriu na pasta do projeto com o prompt inicial como argumento
    expect(launcher.launched).toEqual([
      { bin: "/usr/bin/claude", args: [CLAUDE_PROMPT], cwd: root },
    ]);
    expect(out).toContain("Abrindo o Claude Code");
    // rodar de novo não duplica o import
    await handoff(root, "{}", new FakeLauncher(null));
    const again = readFileSync(join(root, "CLAUDE.md"), "utf8");
    expect(again.split(`@${BRIEF}`).length).toBe(2);
  });

  test("C4: sem o claude no PATH → instruções e o comando do hx, sem lançar nada", async () => {
    const root = onboarded();
    const launcher = new FakeLauncher(null);
    const { code, out } = await handoff(root, '{"confirm":{"claude":true}}', launcher);
    expect(code).toBe(0);
    expect(launcher.launched).toEqual([]);
    expect(out).toContain("Não encontrei o Claude Code");
    expect(out).toContain(CLAUDE_PROMPT);
    expect(out).toContain('hx run "$(cat .ai/onboard/scaffold-task.md)"');
  });

  test("C4: não (ou sem resposta no arquivo) → as duas alternativas", async () => {
    const root = onboarded();
    const launcher = new FakeLauncher("/usr/bin/claude");
    const { code, out } = await handoff(root, "{}", launcher);
    expect(code).toBe(0);
    expect(launcher.launched).toEqual([]);
    expect(out).toContain("Abrir o Claude Code para seguir com o projeto? [S/n]");
    expect(out).toContain(`claude '${CLAUDE_PROMPT}'`);
    expect(out).toContain('hx run "$(cat .ai/onboard/scaffold-task.md)"');
  });

  test("ADR-0038: projeto onboardado antes dos presets ganha allowlist, [setup] e portões da pilha (com sim)", async () => {
    const root = onboarded();
    put(root, "docs/adr/ADR-0001-typescript-com-bun.md", "");
    put(
      root,
      "docs/adr/ADR-0001-python-3-12-com-uv.md",
      "# ADR-0001: Python 3.12 com uv\n\n- **Status:** proposta\n\nUsar Python 3.12 gerenciado pelo uv.\n",
    );
    put(root, "pyproject.toml", '[project]\nname = "app"\nrequires-python = ">=3.12"\n');
    put(root, "uv.lock", "version = 1\n");
    const cfgPath = join(root, ".hx/config.toml");
    put(
      root,
      ".hx/config.toml",
      '[[validation.gates]]\nname = "testes"\ncmd  = "python -m pytest -q"\n',
    );
    const { code, out } = await handoff(root, '{"confirm": {"gates": true}}');
    expect(code).toBe(0);
    expect(out).toContain("não usam o ambiente da pilha");
    const cfg = readFileSync(cfgPath, "utf8");
    expect(cfg).not.toContain("python -m pytest -q");
    expect(cfg).toContain('cmd  = "uv run pytest -q"');
    expect(cfg).toContain('stack     = "python-uv"');
    expect(cfg).toMatch(/allow_commands = \[[^\]]*"uv run"/);
  });

  test("ADR-0038: com não, os portões atuais ficam; allowlist e [setup] entram mesmo assim", async () => {
    const root = onboarded();
    put(root, "pyproject.toml", '[project]\nname = "app"\n');
    put(root, "uv.lock", "version = 1\n");
    const cfgPath = join(root, ".hx/config.toml");
    put(
      root,
      ".hx/config.toml",
      '[[validation.gates]]\nname = "testes"\ncmd  = "python -m pytest -q"\n',
    );
    const { code } = await handoff(root, '{"confirm": {"gates": false}}');
    expect(code).toBe(0);
    const cfg = readFileSync(cfgPath, "utf8");
    expect(cfg).toContain("python -m pytest -q");
    expect(cfg).not.toContain('cmd  = "uv run pytest -q"');
    expect(cfg).toContain('stack     = "python-uv"');
  });

  test("pilha detectada errada antes (Python) num projeto Bun: com sim, troca portões, allowlist e [setup]", async () => {
    const root = onboarded();
    put(
      root,
      ".hx/config.toml",
      [
        "[tools]",
        'allow_commands = ["git status", "ls", ".venv/bin/python", "pytest", "ruff", "mypy", ".venv/bin/python -m pytest -q"]',
        "",
        "[[validation.gates]]",
        'name = "testes"',
        'cmd  = ".venv/bin/python -m pytest -q"',
        "",
        "[setup]",
        'stack     = "python-pip"',
        'commands  = ["python3 -m venv .venv"]',
        'manifests = ["pyproject.toml"]',
        "",
      ].join("\n"),
    );
    const { code } = await handoff(root, '{"confirm": {"gates": true}}');
    expect(code).toBe(0);
    const cfg = readFileSync(join(root, ".hx/config.toml"), "utf8");
    expect(cfg).toContain('stack     = "bun"');
    expect(cfg).not.toContain("python-pip");
    expect(cfg).not.toContain(".venv/bin/python");
    expect(cfg).toContain('cmd  = "bun test"');
    expect(cfg).toMatch(/allow_commands = \[[^\]]*"git status"/);
  });

  test("política de autonomia: segue sem pedir ok, juiz para decidir, pendências no fim", async () => {
    const root = onboarded();
    const { code } = await handoff(root, '{"confirm": {"claude": false}}');
    expect(code).toBe(0);
    const brief = readFileSync(join(root, BRIEF), "utf8");
    expect(brief).toContain("## Autonomy policy");
    expect(brief).toContain('never ask "can I commit?" or "can I go on?"');
    expect(brief).toContain("at most 2 corrective attempts");
    expect(brief).toContain("Claude Code subagent (Agent tool)");
    expect(brief).toContain("Critical (stop and ask; never decide alone)");
    expect(brief).toContain(".ai/onboard/pendencias.md");
    expect(brief).not.toContain("Start a run only after the user agrees");
    // a mensagem inicial do Claude Code começa a primeira tarefa sem esperar o ok
    expect(CLAUDE_PROMPT).toContain(
      "start the first task through the hx MCP tool hx_start right away",
    );
    expect(CLAUDE_PROMPT).not.toContain("wait for my ok");
  });

  test("--handoff num projeto sem hx init falha com a orientação", async () => {
    const root = mkdtempSync(join(tmpdir(), "hx-handoff-vazio-"));
    put(root, "config.toml", '[operations]\nbackend = "local"\n');
    const { code, out } = await handoff(root, "{}");
    expect(code).toBe(1);
    expect(out).toContain("hx init");
    expect(existsSync(join(root, ".mcp.json"))).toBe(false);
  });
});

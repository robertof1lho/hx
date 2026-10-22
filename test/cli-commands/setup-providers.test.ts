// ADR-0045/0046: o menu do `hx setup` (OpenAI, Claude, Gemini, Outro). Os de login configuram
// CLIProxy e shim e apontam o hx para o shim; "Outro → endpoint direto" é o fluxo de antes. No
// fim, a pergunta da statusline do Claude Code só grava com "sim".
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Asker } from "../../src/cli-commands/asker.ts";
import { initProject } from "../../src/cli-commands/init.ts";
import { type SetupDeps, parseSetupArgs, setupCommand } from "../../src/cli-commands/setup.ts";
import { existingProxy, fakeMachine } from "./fake-proxy.ts";

const AI = join(import.meta.dir, "..", "..", ".ai");
let prevVanilla: string | undefined;
let prevHome: string | undefined;
beforeEach(() => {
  prevVanilla = process.env.HX_VANILLA_DIR;
  prevHome = process.env.HX_HOME;
  process.env.HX_VANILLA_DIR = AI;
  process.env.HX_HOME = mkdtempSync(join(tmpdir(), "hx-home-prov-"));
});
afterEach(() => {
  process.env.HX_VANILLA_DIR = prevVanilla;
  process.env.HX_HOME = prevHome;
});

async function projeto(): Promise<string> {
  const dir = join(mkdtempSync(join(tmpdir(), "hx-prov-")), "p");
  const log = console.log;
  console.log = () => undefined;
  try {
    await initProject(dir, { offline: true, hasAiJail: false, platform: "linux" });
  } finally {
    console.log = log;
  }
  return dir;
}

function roteiro(
  answers: string[],
  confirm: Record<string, boolean> = {},
): Asker & {
  asked: string[];
} {
  const asked: string[] = [];
  return {
    asked,
    ask: async (p) => {
      asked.push(p);
      return answers.shift() ?? "";
    },
    confirm: async (key, p, dflt) => {
      asked.push(p);
      return confirm[key] ?? dflt;
    },
  };
}

const MODELS = ["gpt-5.5", "claude-opus-5-5", "claude-sonnet-5-5", "gemini-3-pro"];

function deps(
  root: string,
  m: ReturnType<typeof fakeMachine>,
  asker: Asker,
  over: Partial<SetupDeps> = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const listed: { url: string; key: string }[] = [];
  const settingsPath = join(m.homeDir, ".claude", "settings.json");
  const d: SetupDeps = {
    root,
    home: m.hxHome,
    tty: true,
    asker,
    askSecret: (p) => asker.ask(p),
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    env: {},
    listModels: async (url, key) => {
      listed.push({ url, key });
      return MODELS;
    },
    sandbox: {
      platform: "linux",
      arch: "x64",
      which: () => "/usr/bin/bwrap",
      fetch: async () => {
        throw new Error("rede proibida no teste");
      },
    },
    managed: { proxy: m.deps, hxHome: m.hxHome, hx: ["/opt/hx/bin/hx"] },
    statusline: { settingsPath, home: m.hxHome, command: "/opt/hx/bin/hx cc statusline" },
    ...over,
  };
  return { d, out, err, listed, settingsPath };
}

const FLAGS = { global: false, yes: false, sandbox: false };

test("Claude: login no CLIProxy, shim de pé, hx aponta para o shim com a chave no .env", async () => {
  const root = await projeto();
  const m = fakeMachine();
  existingProxy(m, "chave-proxy");
  m.deps.env = { CLIPROXY_KEY: "chave-proxy" };
  // 2 = Claude; "" = não conectar outro; Enter nos modelos (defaults).
  const asker = roteiro(["2", "3", "", ""]);
  const { d, out, err, listed } = deps(root, m, asker);
  expect(await setupCommand(FLAGS, d)).toBe(0);
  expect(err).toEqual([]);
  expect(m.calls.some((c) => c.includes("-claude-login"))).toBe(true);
  const cfg = readFileSync(join(root, ".hx", "config.toml"), "utf8");
  expect(cfg).toContain('base_url = "http://127.0.0.1:8788/openai/v1"');
  expect(cfg).toContain('api_key_env = "HX_PROXY_KEY"');
  // main da família do provedor escolhido
  expect(cfg).toContain('main = "claude-opus-5-5"');
  const key = readFileSync(join(m.hxHome, "shim.env"), "utf8").match(/HX_PROXY_KEY=(.*)/)?.[1];
  expect(readFileSync(join(root, ".env"), "utf8")).toContain(`HX_PROXY_KEY=${key}`);
  expect(listed[0]).toEqual({ url: "http://127.0.0.1:8788/openai/v1", key: key ?? "" });
  expect(out.join("\n")).toContain("Claude (Anthropic) conectado");
});

test("segundo provedor para os juízes: juiz sai da outra família", async () => {
  const root = await projeto();
  const m = fakeMachine();
  existingProxy(m, "k");
  m.deps.env = { CLIPROXY_KEY: "k" };
  // 2 = Claude; depois "1" = OpenAI na lista de outros; Enter nos modelos.
  const asker = roteiro(["2", "1", "", ""]);
  const { d } = deps(root, m, asker);
  expect(await setupCommand(FLAGS, d)).toBe(0);
  expect(m.calls.some((c) => c.includes("-codex-login"))).toBe(true);
  const cfg = readFileSync(join(root, ".hx", "config.toml"), "utf8");
  expect(cfg).toContain('main = "claude-opus-5-5"');
  expect(cfg).toMatch(/reviewer = "gpt-5.5"/);
});

test("máquina limpa: CLIProxy configurado pelo hx, chave nova dele vai para o shim.env", async () => {
  const root = await projeto();
  const m = fakeMachine();
  // binário já presente (download é testado à parte); sem config, sem unit
  const { mkdirSync } = await import("node:fs");
  const dir = join(m.homeDir, ".local", "bin", "cliproxy");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "cli-proxy-api"), "#!/bin/sh\n");
  const asker = roteiro(["1", "3", "", ""]);
  const { d, err } = deps(root, m, asker);
  expect(await setupCommand(FLAGS, d)).toBe(0);
  expect(err).toEqual([]);
  const proxyKey = readFileSync(join(dir, "config.yaml"), "utf8").match(/- "(.*)"/)?.[1];
  expect(readFileSync(join(m.hxHome, "shim.env"), "utf8")).toContain(`CLIPROXY_KEY=${proxyKey}`);
  expect(m.calls.some((c) => c.includes("-codex-login"))).toBe(true);
});

test("Outro → OpenRouter: chave no shim.env, sem login de CLIProxy", async () => {
  const root = await projeto();
  const m = fakeMachine();
  const asker = roteiro(["4", "1", "sk-or-teste", "", ""]);
  const { d } = deps(root, m, asker);
  expect(await setupCommand(FLAGS, d)).toBe(0);
  expect(readFileSync(join(m.hxHome, "shim.env"), "utf8")).toContain(
    "OPENROUTER_API_KEY=sk-or-teste",
  );
  expect(m.calls.some((c) => c.some((a) => a.endsWith("-login")))).toBe(false);
  expect(readFileSync(join(root, ".hx", "config.toml"), "utf8")).toContain("8788/openai/v1");
});

test("Outro → endpoint direto: o fluxo de antes (URL, variável, chave), sem shim", async () => {
  const root = await projeto();
  const m = fakeMachine();
  const asker = roteiro(["4", "3", "https://api.exemplo.com/v1", "EXEMPLO_KEY", "sk-x", "", ""]);
  const { d } = deps(root, m, asker);
  expect(await setupCommand(FLAGS, d)).toBe(0);
  const cfg = readFileSync(join(root, ".hx", "config.toml"), "utf8");
  expect(cfg).toContain('base_url = "https://api.exemplo.com/v1"');
  expect(readFileSync(join(root, ".env"), "utf8")).toContain("EXEMPLO_KEY=sk-x");
  expect(existsSync(join(m.hxHome, "shim.env"))).toBe(false);
});

test("--llm-url nas flags pula o menu", async () => {
  const root = await projeto();
  const m = fakeMachine();
  const asker = roteiro(["HX_LLM_KEY", "", "", ""]);
  const { d } = deps(root, m, asker);
  await setupCommand({ ...FLAGS, llmUrl: "https://x.test/v1" }, d);
  expect(asker.asked.some((p) => p.startsWith("escolha"))).toBe(false);
});

test("--provider valida o nome", () => {
  expect(parseSetupArgs(["--provider", "claude"])).toMatchObject({ provider: "claude" });
  expect(parseSetupArgs(["--provider", "mistral"])).toContain("provedor desconhecido");
});

test("statusline: só grava com sim; guarda o original e faz backup", async () => {
  const root = await projeto();
  const m = fakeMachine();
  existingProxy(m, "k");
  m.deps.env = { CLIPROXY_KEY: "k" };
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(m.homeDir, ".claude"), { recursive: true });
  const settingsPath = join(m.homeDir, ".claude", "settings.json");
  writeFileSync(
    settingsPath,
    JSON.stringify({
      model: "x",
      statusLine: { type: "command", command: "~/sl.sh", refreshInterval: 5 },
    }),
  );
  const nao = deps(root, m, roteiro(["2", "3", "", ""], { statusline: false }));
  await setupCommand(FLAGS, nao.d);
  expect(JSON.parse(readFileSync(settingsPath, "utf8")).statusLine.command).toBe("~/sl.sh");
  const sim = deps(root, m, roteiro(["2", "3", "", ""], { statusline: true }));
  await setupCommand(FLAGS, sim.d);
  const now = JSON.parse(readFileSync(settingsPath, "utf8"));
  expect(now.statusLine.command).toBe("/opt/hx/bin/hx cc statusline");
  expect(now.model).toBe("x");
  expect(existsSync(`${settingsPath}.hx-bak`)).toBe(true);
  const saved = JSON.parse(readFileSync(join(m.hxHome, "cc", "statusline.json"), "utf8"));
  expect(saved.original.command).toBe("~/sl.sh");
});

/** Asker como o da TUI: `select` por rótulo, `note`, `pause`/`resume` — e a ordem de tudo. */
function tuiRoteiro(picks: string[]): Asker & { events: string[] } {
  const events: string[] = [];
  return {
    events,
    ask: async (p) => {
      events.push(`ask:${p}`);
      return "";
    },
    confirm: async (_k, p, dflt) => {
      events.push(`confirm:${p}`);
      return dflt;
    },
    select: async (prompt, options, opts) => {
      events.push(
        `select:${prompt}|${options.map((o) => `${o.label}${o.hint ? `(${o.hint})` : ""}`).join(",")}|${opts?.initial ?? 0}`,
      );
      const want = picks.shift();
      if (want === undefined) return { index: opts?.initial ?? 0 };
      const i = options.findIndex((o) => o.label === want);
      return i >= 0 ? { index: i } : { custom: want };
    },
    secret: async (p) => {
      events.push(`secret:${p}`);
      return "";
    },
    note: (title) => events.push(`note:${title}`),
    pause: () => {
      events.push("pause");
    },
    resume: () => events.push("resume"),
  };
}

test("TUI: menu com o estado das contas, quadro do login antes de soltar o terminal", async () => {
  const root = await projeto();
  const m = fakeMachine();
  existingProxy(m, "k");
  m.deps.env = { CLIPROXY_KEY: "k" };
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(m.homeDir, ".cli-proxy-api"), { recursive: true });
  writeFileSync(join(m.homeDir, ".cli-proxy-api", "codex-a@b.json"), "{}");
  const asker = tuiRoteiro(["Claude (Anthropic)", "Não, seguir só com Claude (Anthropic)"]);
  const { d } = deps(root, m, asker);
  expect(await setupCommand(FLAGS, d)).toBe(0);
  const ev = asker.events;
  const menu = ev.find((e) => e.startsWith("select:Qual provedor de LLM?")) ?? "";
  expect(menu).toContain("OpenAI(✓ 1 conta)");
  expect(menu).toContain("Claude (Anthropic)(— sem login)");
  // instruções → solta o terminal → (login) → retoma
  const note = ev.indexOf("note:Login Claude (Anthropic)");
  const pause = ev.indexOf("pause");
  const resume = ev.indexOf("resume");
  expect(note).toBeGreaterThanOrEqual(0);
  expect(pause).toBeGreaterThan(note);
  expect(resume).toBeGreaterThan(pause);
  expect(m.calls.some((c) => c.includes("-claude-login"))).toBe(true);
});

test("TUI: modelos pela lista, com a família e 'outra família' no juiz", async () => {
  const root = await projeto();
  const m = fakeMachine();
  existingProxy(m, "k");
  m.deps.env = { CLIPROXY_KEY: "k" };
  const asker = tuiRoteiro(["Claude (Anthropic)", "OpenAI", "claude-sonnet-5-5", "gpt-5.5"]);
  const { d } = deps(root, m, asker);
  expect(await setupCommand(FLAGS, d)).toBe(0);
  const judge = asker.events.find((e) => e.startsWith("select:modelo dos juízes")) ?? "";
  expect(judge).toContain("gpt-5.5(openai · outra família)");
  expect(judge).toContain("claude-opus-5-5(anthropic)");
  const cfg = readFileSync(join(root, ".hx", "config.toml"), "utf8");
  expect(cfg).toContain('main = "claude-sonnet-5-5"');
  expect(cfg).toMatch(/reviewer = "gpt-5.5"/);
  // nada de lista numerada impressa quando há TUI
  expect(asker.events.some((e) => e.startsWith("ask:"))).toBe(false);
});

test("TUI: id fora da lista vale como modelo", async () => {
  const root = await projeto();
  const m = fakeMachine();
  existingProxy(m, "k");
  m.deps.env = { CLIPROXY_KEY: "k" };
  const asker = tuiRoteiro(["Claude (Anthropic)", "OpenAI", "meu-modelo-x", "gpt-5.5"]);
  const { d } = deps(root, m, asker);
  expect(await setupCommand(FLAGS, d)).toBe(0);
  expect(readFileSync(join(root, ".hx", "config.toml"), "utf8")).toContain('main = "meu-modelo-x"');
});

// `hx setup`: as mesmas tabelas das flags do `hx init` ([llm], [models] main e panel_reviewer,
// [models.profiles]) escritas num config existente sem tocar no resto; no terminal, pergunta o
// que faltou e escolhe main/juiz do /models; `--sandbox` instala o ai-jail e liga o backend.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Asker } from "../../src/cli-commands/asker.ts";
import { initProject, profileLines, providerSetup } from "../../src/cli-commands/init.ts";
import {
  type SetupDeps,
  type SetupFlags,
  parseSetupArgs,
  setupCommand,
  suggestJudge,
} from "../../src/cli-commands/setup.ts";
import { loadConfig } from "../../src/config/index.ts";
import { fakeFetch, fixture } from "./fake-ai-jail.ts";

const AI = join(import.meta.dir, "..", "..", ".ai");
let prevVanilla: string | undefined;
let prevHome: string | undefined;
beforeEach(() => {
  prevVanilla = process.env.HX_VANILLA_DIR;
  prevHome = process.env.HX_HOME;
  process.env.HX_VANILLA_DIR = AI;
  process.env.HX_HOME = mkdtempSync(join(tmpdir(), "hx-home-setup-"));
});
afterEach(() => {
  process.env.HX_VANILLA_DIR = prevVanilla;
  process.env.HX_HOME = prevHome;
});

async function projetoInit(): Promise<string> {
  const dir = join(mkdtempSync(join(tmpdir(), "hx-setup-")), "p");
  const log = console.log;
  console.log = () => undefined;
  try {
    await initProject(dir, { offline: true, hasAiJail: false, platform: "linux" });
  } finally {
    console.log = log;
  }
  return dir;
}

function deps(root: string, over: Partial<SetupDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const d: SetupDeps = {
    root,
    home: process.env.HX_HOME ?? "",
    tty: false,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    env: {},
    listModels: async () => null,
    sandbox: {
      platform: "linux",
      arch: "x64",
      which: () => "/usr/bin/bwrap",
      fetch: async () => {
        throw new Error("rede proibida no teste");
      },
    },
    ...over,
  };
  return { d, out, err };
}

const flags = (f: Partial<SetupFlags>): SetupFlags => ({ global: false, yes: false, ...f });

/** Asker de roteiro: respostas em ordem; confirmações pelo mapa. */
function roteiro(
  answers: string[],
  confirm: Record<string, boolean> = {},
): Asker & { asked: string[] } {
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

test("Q6: sem terminal, com flags, grava as mesmas tabelas do init num config existente e preserva o resto", async () => {
  const root = await projetoInit();
  const path = join(root, ".hx", "config.toml");
  const antes = readFileSync(path, "utf8");
  const { d } = deps(root);
  const f = flags({
    llmUrl: "http://127.0.0.1:9/v1",
    llmKeyEnv: "OPENAI_API_KEY",
    model: "gpt-4.1",
    judgeModel: "claude-x",
  });
  expect(await setupCommand(f, d)).toBe(0);
  const depois = readFileSync(path, "utf8");
  // as mesmas linhas de [models.profiles] que o hx init --model gera
  const linhas = profileLines(providerSetup(root, f));
  expect(linhas.length).toBeGreaterThan(5);
  expect(depois).toContain(`[models.profiles]\n${linhas.join("\n")}\n`);
  expect(depois).toContain('base_url = "http://127.0.0.1:9/v1"');
  // o resto, comentários inclusive, continua lá
  for (const trecho of [
    "[quota]",
    "[fallback_models]",
    "# Custo = equivalente de API (ADR-0011)",
    "[observability]",
    "unsandboxed_shell = true",
    'family_guard = "prefer"',
  ]) {
    expect(antes).toContain(trecho);
    expect(depois).toContain(trecho);
  }
  const cfg = await loadConfig(root);
  expect(cfg.llm.baseUrl).toBe("http://127.0.0.1:9/v1");
  expect(cfg.llm.apiKeyEnv).toBe("OPENAI_API_KEY");
  expect(cfg.models.main).toBe("gpt-4.1");
  expect(cfg.panelReviewer).toEqual([]);
  const raw = Bun.TOML.parse(depois) as { models: { profiles: Record<string, string> } };
  expect(raw.models.profiles.reviewer).toBe("claude-x");
  expect(raw.models.profiles.reader).toBe("gpt-4.1");
  // rodar de novo troca a tabela, não a duplica
  expect(await setupCommand(flags({ model: "gpt-5", judgeModel: "claude-y" }), d)).toBe(0);
  const terceira = readFileSync(path, "utf8");
  expect(terceira.match(/^\[models\.profiles\]$/gm)).toHaveLength(1);
  expect((Bun.TOML.parse(terceira) as { models: { main: string } }).models.main).toBe("gpt-5");
  expect(existsSync(`${path}.bak`)).toBe(false);
});

test("Q6: sem terminal e sem flags → sai 2 com o uso; --judge-model sem --model também", async () => {
  const root = await projetoInit();
  const a = deps(root);
  expect(await setupCommand(flags({}), a.d)).toBe(2);
  expect(a.err.join("\n")).toContain("uso: hx setup");
  const b = deps(root);
  expect(await setupCommand(flags({ judgeModel: "x" }), b.d)).toBe(2);
  expect(parseSetupArgs(["--model"])).toBe("--model espera um valor");
  expect(parseSetupArgs(["--sandbox", "--no-sandbox"])).toBe("--sandbox e --no-sandbox juntos");
  expect(parseSetupArgs(["--model", "m", "--global", "--yes"])).toEqual({
    global: true,
    yes: true,
    model: "m",
  });
});

test("Q6: config que não dá para editar no lugar → backup em .bak e um novo, avisado", async () => {
  const root = mkdtempSync(join(tmpdir(), "hx-setup-bak-"));
  const path = join(root, ".hx", "config.toml");
  (await import("node:fs")).mkdirSync(join(root, ".hx"));
  const velho = 'models = { main = "x" }\n';
  writeFileSync(path, velho);
  const { d, out } = deps(root);
  expect(await setupCommand(flags({ model: "gpt-4.1", judgeModel: "claude-x" }), d)).toBe(0);
  expect(readFileSync(`${path}.bak`, "utf8")).toBe(velho);
  expect(out.join("\n")).toContain(".bak");
  const cfg = await loadConfig(root);
  expect(cfg.models.main).toBe("gpt-4.1");
});

test("terminal: pergunta endpoint, variável e chave; escolhe main e juiz do /models; a chave vai ao .env sem eco", async () => {
  // projeto sem config: a variável sugerida é a de setup novo (HX_LLM_KEY)
  const root = mkdtempSync(join(tmpdir(), "hx-setup-tty-"));
  const asker = roteiro(["http://127.0.0.1:9/v1", "", "2", ""], { setup: false });
  const segredos: string[] = [];
  const listados: Array<{ baseUrl: string; key: string }> = [];
  const { d, out } = deps(root, {
    tty: true,
    asker,
    askSecret: async (p) => {
      segredos.push(p);
      return "sk-segredo-123";
    },
    listModels: async (baseUrl, key) => {
      listados.push({ baseUrl, key });
      return ["gpt-4.1", "gpt-4.1-mini", "claude-x"];
    },
  });
  expect(await setupCommand(flags({}), d)).toBe(0);
  expect(listados).toEqual([{ baseUrl: "http://127.0.0.1:9/v1", key: "sk-segredo-123" }]);
  expect(segredos[0]).toContain("$HX_LLM_KEY");
  const raw = Bun.TOML.parse(readFileSync(join(root, ".hx", "config.toml"), "utf8")) as {
    llm: { base_url: string; api_key_env: string };
    models: { main: string; profiles: Record<string, string> };
  };
  expect(raw.llm).toMatchObject({ base_url: "http://127.0.0.1:9/v1", api_key_env: "HX_LLM_KEY" });
  expect(raw.models.main).toBe("gpt-4.1-mini"); // escolheu o 2
  expect(raw.models.profiles.reviewer).toBe("claude-x"); // sugestão: outra família
  expect(readFileSync(join(root, ".env"), "utf8")).toBe("HX_LLM_KEY=sk-segredo-123\n");
  expect(statSync(join(root, ".env")).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(root, ".gitignore"), "utf8").split("\n")).toContain(".env");
  expect(out.join("\n")).not.toContain("sk-segredo-123");
  expect(asker.asked.join("\n")).not.toContain("sk-segredo-123");
});

test("terminal: /models fora → aceita ids digitados", async () => {
  const root = await projetoInit();
  const asker = roteiro(["", "OPENAI_API_KEY", "meu-main", "meu-juiz"], { setup: false });
  const { d, out } = deps(root, { tty: true, asker, askSecret: async () => "" });
  expect(await setupCommand(flags({}), d)).toBe(0);
  expect(out.join("\n")).toContain("não consegui listar");
  const raw = Bun.TOML.parse(readFileSync(join(root, ".hx", "config.toml"), "utf8")) as {
    models: { main: string; profiles: Record<string, string> };
  };
  expect(raw.models.main).toBe("meu-main");
  expect(raw.models.profiles.reviewer).toBe("meu-juiz");
  expect(existsSync(join(root, ".env"))).toBe(false);
});

test("suggestJudge prefere outra família conhecida", () => {
  expect(suggestJudge(["gpt-4.1", "gpt-4.1-mini", "gemini-3-flash"], "gpt-4.1")).toBe(
    "gemini-3-flash",
  );
  expect(suggestJudge(["gpt-4.1", "gpt-4.1-mini"], "gpt-4.1")).toBe("gpt-4.1-mini");
  expect(suggestJudge(["x"], "x")).toBe("x");
});

test("--global escreve $HX_HOME/config.toml só com as tabelas do provedor", async () => {
  const root = await projetoInit();
  const projeto = readFileSync(join(root, ".hx", "config.toml"), "utf8");
  const { d } = deps(root);
  expect(
    await setupCommand(flags({ global: true, model: "gpt-4.1", judgeModel: "claude-x" }), d),
  ).toBe(0);
  const global = readFileSync(join(process.env.HX_HOME ?? "", "config.toml"), "utf8");
  const raw = Bun.TOML.parse(global) as { models: { main: string; panel_reviewer: string[] } };
  expect(raw.models).toMatchObject({ main: "gpt-4.1", panel_reviewer: [] });
  expect(readFileSync(join(root, ".hx", "config.toml"), "utf8")).toBe(projeto);
});

test("Q7: --sandbox com bwrap instala o ai-jail, liga backend = jail e tira o unsandboxed_shell", async () => {
  const root = await projetoInit();
  const { tarball, sha } = fixture();
  const { d, out } = deps(root, {
    sandbox: {
      platform: "linux",
      arch: "x64",
      which: () => "/usr/bin/bwrap",
      fetch: fakeFetch(tarball, sha).fetch,
    },
  });
  expect(await setupCommand(flags({ sandbox: true }), d)).toBe(0);
  expect(out.join("\n")).toContain("ai-jail instalado");
  const text = readFileSync(join(root, ".hx", "config.toml"), "utf8");
  const raw = Bun.TOML.parse(text) as {
    operations: { backend: string };
    workers?: Record<string, unknown>;
  };
  expect(raw.operations.backend).toBe("jail");
  expect(raw.workers?.unsandboxed_shell).toBeUndefined();
  expect(existsSync(join(process.env.HX_HOME ?? "", "bin", "ai-jail"))).toBe(true);
});

test("Q7: --sandbox sem bwrap instala, dá a dica e não troca o backend", async () => {
  const root = await projetoInit();
  const { tarball, sha } = fixture();
  const { d, out } = deps(root, {
    sandbox: {
      platform: "linux",
      arch: "x64",
      which: () => null,
      fetch: fakeFetch(tarball, sha).fetch,
    },
  });
  expect(await setupCommand(flags({ sandbox: true }), d)).toBe(0);
  expect(out.join("\n")).toContain("sudo apt install bubblewrap");
  const raw = Bun.TOML.parse(readFileSync(join(root, ".hx", "config.toml"), "utf8")) as {
    operations: { backend: string };
  };
  expect(raw.operations.backend).toBe("local");
});

test("Q7: checksum errado → sai 1, nada instalado e o config fica igual", async () => {
  const root = await projetoInit();
  const path = join(root, ".hx", "config.toml");
  const antes = readFileSync(path, "utf8");
  const { tarball } = fixture();
  const { d, err } = deps(root, {
    sandbox: {
      platform: "linux",
      arch: "x64",
      which: () => "/usr/bin/bwrap",
      fetch: fakeFetch(tarball, "f".repeat(64)).fetch,
    },
  });
  expect(await setupCommand(flags({ sandbox: true, model: "gpt-4.1", judgeModel: "c" }), d)).toBe(
    1,
  );
  expect(err.join("\n")).toContain("checksum");
  expect(readFileSync(path, "utf8")).toBe(antes);
  expect(existsSync(join(process.env.HX_HOME ?? "", "bin", "ai-jail"))).toBe(false);
});

test("Q7: fora de Linux x86_64 o --sandbox avisa e mantém backend local", async () => {
  const root = await projetoInit();
  const { d, out } = deps(root, {
    sandbox: {
      platform: "darwin",
      arch: "arm64",
      which: () => null,
      fetch: async () => new Response(""),
    },
  });
  expect(await setupCommand(flags({ sandbox: true }), d)).toBe(0);
  expect(out.join("\n")).toContain("só existe para Linux x86_64");
});

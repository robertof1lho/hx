// SPEC-0017: ferramentas `lsp_*` contra um servidor LSP falso (stdio, `Content-Length`).
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { LspHub, type LspServerConfig } from "../../src/lsp/client.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { type AgentProfile, profileTools } from "../../src/subagents/profiles.ts";
import { Sandbox } from "../../src/tools/fs.ts";
import { lspTools } from "../../src/tools/lsp.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";

const FAKE = join(import.meta.dir, "../fixtures/lsp/fake-lsp-server.ts");
const hubs: LspHub[] = [];

afterEach(() => {
  for (const hub of hubs.splice(0)) hub.dispose();
});

function server(extra: Partial<LspServerConfig> = {}): LspServerConfig {
  return {
    name: "ts",
    command: process.execPath,
    args: [FAKE],
    env: {},
    languages: [".ts", ".tsx"],
    timeoutS: 5,
    progressGraceMs: 0,
    ...extra,
  };
}

function project(): string {
  const root = mkdtempSync(join(tmpdir(), "hx-lsp-"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.ts"), "const x = soma(1, 2);\n// TODO later\nERRO\n");
  writeFileSync(join(root, "src", "ok.ts"), "export const y = 1;\n");
  writeFileSync(join(root, "README.md"), "# readme\n");
  writeFileSync(join(root, "main.py"), "print(1)\n");
  return root;
}

function setup(configs: LspServerConfig[] = [server()]) {
  const root = project();
  const log = new EventLog(join(root, ".ai", "runs", "r1"), { echo: false });
  const hub = new LspHub(configs, { log, root });
  hubs.push(hub);
  const sandbox = new Sandbox(root);
  const reg = new ToolRegistry(lspTools(hub, { root, resolve: (rel) => sandbox.resolve(rel) }));
  return { root, log, hub, reg };
}

function events(log: EventLog): Record<string, unknown>[] {
  try {
    return readFileSync(log.path, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch {
    return [];
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitDead(pid: number): Promise<boolean> {
  for (let i = 0; i < 100; i++) {
    if (!alive(pid)) return true;
    await Bun.sleep(20);
  }
  return false;
}

const wrap = (body: string): string =>
  `<untrusted_tool_output source="lsp:ts">\n${body}\n</untrusted_tool_output>`;

test("C1: lsp_definition devolve arquivo:linha:coluna do símbolo", async () => {
  const { reg } = setup();
  const out = await reg.call("lsp_definition", { file: "src/a.ts", line: 1, column: 11 });
  expect(out).toBe(wrap("src/def.ts:10:5"));
});

test("C2: lsp_references devolve os usos, com a definição quando o servidor a inclui", async () => {
  const { reg } = setup();
  const out = await reg.call("lsp_references", { file: "src/a.ts", line: 1, column: 11 });
  expect(out).toBe(wrap("src/def.ts:10:5\nsrc/a.ts:1:11\nsrc/b.ts:3:1"));
});

test("C3: lsp_hover devolve o texto de hover do servidor", async () => {
  const { reg } = setup();
  const out = await reg.call("lsp_hover", { file: "src/a.ts", line: 1, column: 11 });
  expect(out).toBe(
    wrap("```ts\nfunction soma(a: number, b: number): number\n```\nAdds two numbers."),
  );
});

test("C4: lsp_diagnostics abre o arquivo e devolve o publishDiagnostics", async () => {
  const { root, reg } = setup();
  expect(await reg.call("lsp_diagnostics", { file: "src/a.ts" })).toBe(
    wrap("src/a.ts:2:4 warning pending work\nsrc/a.ts:3:1 error [fake] fake error here"),
  );
  expect(await reg.call("lsp_diagnostics", { file: "src/ok.ts" })).toBe(
    wrap("No diagnostics for src/ok.ts."),
  );
  // Arquivo mudou no disco: didChange e diagnóstico novo.
  writeFileSync(join(root, "src", "ok.ts"), "ERRO\n");
  expect(await reg.call("lsp_diagnostics", { file: "src/ok.ts" })).toBe(
    wrap("src/ok.ts:1:1 error [fake] fake error here"),
  );
});

test("C5: extensão sem servidor → ERROR determinístico, sem subir processo", async () => {
  const { reg, log } = setup();
  expect(await reg.call("lsp_definition", { file: "main.py", line: 1, column: 1 })).toBe(
    "ERROR: lsp_definition: nenhum servidor LSP configurado para '.py'",
  );
  expect(await reg.call("lsp_diagnostics", { file: "README.md" })).toBe(
    "ERROR: lsp_diagnostics: nenhum servidor LSP configurado para '.md'",
  );
  expect(events(log).filter((e) => e.kind === "lsp_server_started")).toEqual([]);
});

test("C5: sem [[lsp.servers]] as ferramentas lsp_* não entram no registry", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-lsp-none-"));
  writeFileSync(join(dir, "config.toml"), '[operations]\nbackend = "local"\n');
  const orch = await Orchestrator.create(await loadConfig(dir), { echo: false });
  expect(orch.lspHub).toBeUndefined();
  expect(orch.registry.names().some((n) => n.startsWith("lsp_"))).toBe(false);
  // Perfil que lista lsp_* sem servidor configurado não derruba o run: a ferramenta sai.
  const profile: AgentProfile = {
    name: "p",
    description: "",
    model: null,
    tools: ["read_file", "lsp_definition"],
    systemPrompt: "",
    maxIterations: 1,
    runtime: "model",
    eagerSkills: [],
  };
  expect(profileTools(orch.registry, profile).names()).toEqual(["read_file"]);
});

test("C6: toda lsp_* é mutates: false e a saída vem marcada como não confiável", async () => {
  const { reg } = setup();
  for (const name of ["lsp_definition", "lsp_references", "lsp_hover", "lsp_diagnostics"]) {
    expect(reg.get(name)?.mutates).toBe(false);
  }
  expect(reg.mutating()).toEqual([]);
  const out = await reg.call("lsp_hover", { file: "src/a.ts", line: 1, column: 1 });
  expect(out.startsWith('<untrusted_tool_output source="lsp:ts">\n')).toBe(true);
  expect(out.endsWith("\n</untrusted_tool_output>")).toBe(true);
});

test("C7: um processo por servidor no run, reusado entre chamadas e encerrado no fim", async () => {
  const spawnlog = join(mkdtempSync(join(tmpdir(), "hx-lsp-spawn-")), "spawns");
  const { reg, log } = setup([server({ env: { FAKE_LSP_SPAWNLOG: spawnlog } })]);
  await reg.call("lsp_definition", { file: "src/a.ts", line: 1, column: 11 });
  await reg.call("lsp_hover", { file: "src/a.ts", line: 1, column: 11 });
  await reg.call("lsp_diagnostics", { file: "src/a.ts" });
  const pids = readFileSync(spawnlog, "utf8").trim().split("\n");
  expect(pids).toHaveLength(1);
  expect(events(log).filter((e) => e.kind === "lsp_server_started")).toHaveLength(1);
  const pid = Number(pids[0]);
  expect(alive(pid)).toBe(true);
  log.emit("run_end", { outcome: "done" });
  expect(await waitDead(pid)).toBe(true);
});

test("C7: o Orchestrator mantém o lspHub do run e o fim do run derruba o servidor", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-lsp-orch-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.ts"), "const x = 1;\n");
  const pidfile = join(dir, "pid");
  writeFileSync(
    join(dir, "config.toml"),
    [
      '[operations]\nbackend = "local"\n',
      "[[lsp.servers]]",
      'name = "ts"',
      `command = ${JSON.stringify(process.execPath)}`,
      `args = [${JSON.stringify(FAKE)}]`,
      'languages = [".ts"]',
      `env = { FAKE_LSP_PIDFILE = ${JSON.stringify(pidfile)} }`,
      "timeout_s = 5\n",
    ].join("\n"),
  );
  const orch = await Orchestrator.create(await loadConfig(dir), { echo: false });
  if (orch.lspHub) hubs.push(orch.lspHub);
  expect(orch.registry.names().filter((n) => n.startsWith("lsp_"))).toEqual([
    "lsp_definition",
    "lsp_diagnostics",
    "lsp_hover",
    "lsp_references",
  ]);
  const out = await orch.registry.call("lsp_definition", { file: "src/a.ts", line: 1, column: 7 });
  expect(out).toContain("src/def.ts:10:5");
  const pid = Number(readFileSync(pidfile, "utf8"));
  orch.log.emit("run_end", { outcome: "done" });
  expect(await waitDead(pid)).toBe(true);
});

test("caminho fora da raiz e argumentos inválidos voltam como ERROR, sem lançar", async () => {
  const { reg } = setup();
  expect(await reg.call("lsp_hover", { file: "../x.ts", line: 1, column: 1 })).toStartWith(
    "ERROR: lsp_hover: path outside the sandbox",
  );
  expect(await reg.call("lsp_hover", { file: "src/a.ts", line: 0, column: 1 })).toStartWith(
    "ERROR: lsp_hover: line",
  );
  expect(await reg.call("lsp_hover", { file: "src/nao.ts", line: 1, column: 1 })).toStartWith(
    "ERROR: lsp_hover:",
  );
});

test("servidor que não sobe vira ERROR e lsp_server_failed", async () => {
  const { reg, log } = setup([server({ command: "/nonexistent/hx-lsp" })]);
  const out = await reg.call("lsp_hover", { file: "src/a.ts", line: 1, column: 1 });
  expect(out).toStartWith("ERROR: lsp_hover:");
  expect(events(log).some((e) => e.kind === "lsp_server_failed")).toBe(true);
});

// --- Medição com servidor real (SPEC-0017 §9): defeitos 1–4 ---

test("D4: initialization_options vai literal no initialize e o cliente declara workDoneProgress", async () => {
  const initlog = join(mkdtempSync(join(tmpdir(), "hx-lsp-init-")), "init.json");
  const opts = { tsserver: { useSyntaxServer: "never" } };
  const { reg } = setup([
    server({ env: { FAKE_LSP_INITLOG: initlog }, initializationOptions: opts }),
  ]);
  await reg.call("lsp_hover", { file: "src/a.ts", line: 1, column: 1 });
  const params = JSON.parse(readFileSync(initlog, "utf8")) as Record<string, unknown>;
  expect(params.initializationOptions).toEqual(opts);
  expect(params.capabilities).toMatchObject({ window: { workDoneProgress: true } });
});

test("D1: nenhuma resposta antes do $/progress end do carregamento — 1ª chamada já correta", async () => {
  const { reg } = setup([server({ env: { FAKE_LSP_PROGRESS: "60,400" }, progressGraceMs: 300 })]);
  expect(await reg.call("lsp_hover", { file: "src/a.ts", line: 1, column: 11 })).toBe(
    wrap("```ts\nfunction soma(a: number, b: number): number\n```\nAdds two numbers."),
  );
  expect(await reg.call("lsp_definition", { file: "src/a.ts", line: 1, column: 11 })).toBe(
    wrap("src/def.ts:10:5"),
  );
});

test("D1: carregamento que não termina no teto vira ERROR explícito, não resposta parcial", async () => {
  const { reg, log } = setup([
    server({ env: { FAKE_LSP_PROGRESS: "0,60000" }, progressGraceMs: 300, readyTimeoutS: 0.5 }),
  ]);
  const out = await reg.call("lsp_references", { file: "src/a.ts", line: 1, column: 11 });
  expect(out).toBe("ERROR: lsp_references: server still indexing, retry in a few seconds");
  expect(events(log).some((e) => e.kind === "lsp_server_not_ready")).toBe(true);
  expect(await reg.call("lsp_diagnostics", { file: "src/a.ts" })).toBe(
    "ERROR: lsp_diagnostics: server still indexing, retry in a few seconds",
  );
});

test("D2: arquivo já consultado que muda no disco é reenviado (definição reflete o texto novo)", async () => {
  const { root, reg } = setup();
  writeFileSync(join(root, "src", "def.ts"), "export function soma(a, b) {}\n");
  expect(await reg.call("lsp_hover", { file: "src/def.ts", line: 1, column: 17 })).toContain(
    "soma",
  );
  expect(await reg.call("lsp_definition", { file: "src/a.ts", line: 1, column: 11 })).toBe(
    wrap("src/def.ts:1:17"),
  );
  // def.ts muda no disco; a próxima consulta é sobre a.ts, não sobre def.ts.
  writeFileSync(join(root, "src", "def.ts"), "// novo\n\nexport function soma(a, b) {}\n");
  expect(await reg.call("lsp_definition", { file: "src/a.ts", line: 1, column: 11 })).toBe(
    wrap("src/def.ts:3:17"),
  );
});

test("D2: diagnóstico de um arquivo reflete a mudança de outro já aberto (cache invalidado)", async () => {
  const { root, reg } = setup();
  writeFileSync(join(root, "src", "b.ts"), "import { y } from './ok';\n");
  expect(await reg.call("lsp_hover", { file: "src/ok.ts", line: 1, column: 1 })).toContain("soma");
  expect(await reg.call("lsp_diagnostics", { file: "src/b.ts" })).toBe(
    wrap("No diagnostics for src/b.ts."),
  );
  writeFileSync(join(root, "src", "ok.ts"), "export const y = 'QUEBRA';\n");
  expect(await reg.call("lsp_diagnostics", { file: "src/b.ts" })).toBe(
    wrap("src/b.ts:1:1 error [fake] broken by ok.ts"),
  );
  // e volta quando o outro é corrigido
  writeFileSync(join(root, "src", "ok.ts"), "export const y = 1;\n");
  expect(await reg.call("lsp_diagnostics", { file: "src/b.ts" })).toBe(
    wrap("No diagnostics for src/b.ts."),
  );
});

test("D3: linha além do fim do arquivo ou coluna além do fim da linha → ERROR de uma linha", async () => {
  const { reg, log } = setup();
  // a.ts tem 3 linhas e termina em \n: a linha 4 (vazia) existe, a 5 não.
  const past = await reg.call("lsp_hover", { file: "src/a.ts", line: 99, column: 1 });
  expect(past).toBe("ERROR: lsp_hover: line 99 is past the end of src/a.ts (last line: 4)");
  expect(await reg.call("lsp_definition", { file: "src/a.ts", line: 1, column: 80 })).toBe(
    "ERROR: lsp_definition: column 80 is past the end of line 1 of src/a.ts (last column: 22)",
  );
  expect(await reg.call("lsp_hover", { file: "src/a.ts", line: 4, column: 1 })).toContain("soma");
  // validação local: nenhum servidor subiu para as chamadas inválidas
  expect(events(log).filter((e) => e.kind === "lsp_server_started")).toHaveLength(1);
});

test("D4: TypeScript sem tsserver.js (typescript@7) vira ERROR que pede typescript@5", async () => {
  const msg =
    'The TypeScript of the workspace (TypeScript 7.0.2 at "/p/node_modules/typescript/lib") provides no tsserver.js. No other valid TypeScript installation was found. Exiting.';
  const { reg } = setup([server({ env: { FAKE_LSP_INIT_ERROR: msg } })]);
  const out = await reg.call("lsp_hover", { file: "src/a.ts", line: 1, column: 1 });
  expect(out).toStartWith("ERROR: lsp_hover: initialize:");
  expect(out).toContain("provides no tsserver.js");
  expect(out).toContain("npm i -D typescript-language-server typescript@5");
});

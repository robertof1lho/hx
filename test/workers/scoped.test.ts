// A1 (SPEC-0011 F31 / SPEC-0013 Q44): as ferramentas de arquivo do worker executam no processo
// do hx com a política em código; escrita e shell passam pelo jail; jail ausente falha explícito;
// `model`, `wiki_ingest` e a validação de `jail`. O jail aqui é um espião (sem binário): as
// provas de kernel estão em test/operations/jail-scoped.test.ts e test/workers/wiki-curator.test.ts.
import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../../src/kernel/events.ts";
import { LocalOperations, type Operations, type RunResult } from "../../src/operations/local.ts";
import { withPipestatus } from "../../src/operations/pipestatus.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import type { ToolRegistry } from "../../src/tools/registry.ts";
import { loadWorkerPolicies } from "../../src/workers/config.ts";
import { type WorkerRunnerDeps, WorkerSetupError, runWorker } from "../../src/workers/runner.ts";

const profile: AgentProfile = {
  name: "main",
  description: "",
  model: "perfil/base",
  tools: [],
  systemPrompt: "",
  maxIterations: 5,
  runtime: "model",
  eagerSkills: [],
};
const DONE = { ok: true, output: "", iterations: 1, reason: "completed" };

/** Operations que registra cada chamada e delega ao disco local (o "jail" do teste). */
class SpyOps implements Operations {
  readonly calls: string[] = [];
  private readonly inner: LocalOperations;
  readonly root: string;
  constructor(root: string) {
    this.inner = new LocalOperations(root);
    this.root = this.inner.root;
  }
  readText(p: string): string {
    this.calls.push(`readText ${p}`);
    return this.inner.readText(p);
  }
  writeText(p: string, c: string): void {
    this.calls.push(`writeText ${p}`);
    this.inner.writeText(p, c);
  }
  exists(p: string): boolean {
    this.calls.push(`exists ${p}`);
    return this.inner.exists(p);
  }
  isDir(p: string): boolean {
    this.calls.push(`isDir ${p}`);
    return this.inner.isDir(p);
  }
  listEntries(p: string): [string, boolean][] {
    this.calls.push(`listEntries ${p}`);
    return this.inner.listEntries(p);
  }
  async run(cmd: string): Promise<RunResult> {
    this.calls.push(`run ${cmd}`);
    return { exitCode: 0, stdout: "saída-do-jail", stderr: "", timedOut: false };
  }
}

function project(workers: string) {
  const root = mkdtempSync(join(tmpdir(), "hx-scoped-w-"));
  for (const d of [".ai", "src", "docs", "test"]) mkdirSync(join(root, d));
  writeFileSync(join(root, ".ai", "workers.toml"), workers);
  writeFileSync(join(root, "src", "a.ts"), "export const alvo = 1;\n");
  writeFileSync(join(root, "docs", "d.md"), "# d\nalvo aqui\n");
  writeFileSync(join(root, "docs", ".env"), "TOKEN=alvo-secreto\n");
  writeFileSync(join(root, "docs", "k.pem"), "alvo-chave\n");
  writeFileSync(join(root, ".env"), "RAIZ=alvo-raiz\n");
  writeFileSync(join(root, "test", "t.ts"), "alvo de teste\n");
  const runDir = join(root, ".hx", "runs", "sc");
  return { root, runDir, log: new EventLog(runDir, { echo: false }) };
}

function deps(
  root: string,
  log: EventLog,
  run: WorkerRunnerDeps["runnerFor"],
  extra: Partial<WorkerRunnerDeps> = {},
): WorkerRunnerDeps {
  return {
    root,
    ops: new LocalOperations(root),
    log,
    profiles: { main: profile },
    skills: {},
    skillsTools: [],
    extraContext: "",
    runnerFor: run,
    retryDelayMs: 0,
    ...extra,
  };
}

const CODE_WRITER = `
[workers.cw]
base = "code-writer"
read_paths = ["src/**", "docs/**", "test/**"]
write_paths = ["docs/**"]
tools = ["read_file", "list_dir", "grep", "find_files", "write_file", "edit_file", "run_command"]
allow_commands = ["bun test"]
`;

test("Q44.14 leitura, listagem e busca do worker rodam no processo do hx (zero chamadas ao jail); escrita e shell vão ao jail", async () => {
  const { root, log } = project(CODE_WRITER);
  const jail = new SpyOps(root);
  const out: Record<string, string> = {};
  await runWorker(
    "cw",
    { task: "x" },
    deps(
      root,
      log,
      () => ({
        run: async (_p: AgentProfile, reg: ToolRegistry) => {
          out.read = await reg.call("read_file", { path: "src/a.ts" });
          out.list = await reg.call("list_dir", { path: "docs" });
          out.grep = await reg.call("grep", { pattern: "alvo" });
          out.find = await reg.call("find_files", { glob: "**/*.md" });
          expect(jail.calls).toEqual([]); // nada disso tocou o jail
          out.write = await reg.call("write_file", { path: "docs/novo.md", content: "# novo\n" });
          out.cmd = await reg.call("run_command", { command: "bun test" });
          return DONE;
        },
      }),
      { sandboxFor: () => jail },
    ),
  );
  expect(out.read).toContain("alvo = 1");
  expect(out.list).toContain("docs/d.md");
  expect(out.grep).toContain("src/a.ts:1:export const alvo = 1;");
  expect(out.find).toContain("docs/d.md");
  expect(jail.calls.filter((c) => c.startsWith("writeText"))).toEqual([
    `writeText ${join(root, "docs", "novo.md")}`,
  ]);
  expect(jail.calls.some((c) => c === `run ${withPipestatus("bun test")}`)).toBe(true);
  expect(out.cmd).toContain("saída-do-jail");
  expect(readFileSync(join(root, "docs", "novo.md"), "utf8")).toBe("# novo\n");
});

// ADR-0027 / SPEC-0014 W6: symlinks need admin or developer mode on Windows.
test.skipIf(process.platform === "win32")(
  "Q44.18 grep/find_files do worker respeitam escopo, segredos e symlinks (não vazam o que read_file negaria)",
  async () => {
    const { root, log } = project(CODE_WRITER);
    // docs/atalho → src/a.ts continua legível (src/** está no escopo); docs/fora → raiz/.env não
    symlinkSync(join(root, ".env"), join(root, "docs", "env-link"));
    symlinkSync(join(root, "src"), join(root, "docs", "src-link"));
    writeFileSync(join(root, "README.md"), "alvo no readme (fora do escopo)\n");
    const out: Record<string, string> = {};
    await runWorker(
      "cw",
      { task: "x" },
      deps(
        root,
        log,
        () => ({
          run: async (_p: AgentProfile, reg: ToolRegistry) => {
            out.grep = await reg.call("grep", { pattern: "alvo" });
            out.grepGlob = await reg.call("grep", { pattern: "alvo", glob: "*.md" });
            out.find = await reg.call("find_files", { glob: "**/*" });
            out.regex = await reg.call("grep", { pattern: "(" });
            out.posix = await reg.call("grep", { pattern: "[[:digit:]]+;" });
            out.none = await reg.call("grep", { pattern: "inexistente-xyz" });
            out.list = await reg.call("list_dir", { path: "docs" });
            return DONE;
          },
        }),
        { sandboxFor: (ops) => ops },
      ),
    );
    for (const text of [out.grep, out.grepGlob, out.find, out.list]) {
      expect(text).not.toContain("alvo-secreto"); // docs/.env
      expect(text).not.toContain("alvo-chave"); // docs/k.pem
      expect(text).not.toContain("alvo-raiz"); // .env da raiz via symlink
      expect(text).not.toContain("readme"); // README.md fora do escopo
      expect(text).not.toContain(".env");
      expect(text).not.toContain("k.pem");
    }
    expect(out.grep).toContain("docs/d.md:2:alvo aqui");
    expect(out.grep).toContain("test/t.ts:1:alvo de teste");
    expect(out.grepGlob).toContain("docs/d.md");
    expect(out.grepGlob).not.toContain("src/a.ts");
    expect(out.find).toContain("src/a.ts");
    expect(out.find).not.toContain("README.md");
    expect(out.regex).toMatch(/^ERROR: invalid regex/);
    expect(out.posix).toContain("src/a.ts:1:");
    expect(out.none).toBe("(no matches)");
  },
);

test("Q44.15 sem jail (PATH sem ai-jail e sem sandboxFor) o worker falha ANTES do runner, com WorkerSetupError env", async () => {
  const { root, log } = project(CODE_WRITER);
  let called = false;
  const prev = process.env.PATH;
  process.env.PATH = "/nonexistent";
  try {
    const failure = await runWorker(
      "cw",
      { task: "x" },
      deps(root, log, () => ({
        run: async () => {
          called = true;
          return DONE;
        },
      })),
    ).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(WorkerSetupError);
    const err = failure as WorkerSetupError;
    expect(err.failureClass).toBe("env");
    expect(err.message).toContain("jail indisponível (instale o ai-jail");
    expect(err.message).toContain("jail = false");
  } finally {
    process.env.PATH = prev;
  }
  expect(called).toBe(false);
});

test("Q44.15 política inválida/backend sem jail sobem como WorkerSetupError config (antes do aviso de binário)", async () => {
  const { root, log } = project(`
[workers.r]
base = "researcher"
read_paths = ["src/**"]
tools = ["read_file"]
network = ["loopback:8317"]
`);
  const prev = process.env.PATH;
  process.env.PATH = "/nonexistent"; // mesmo sem ai-jail, o erro de config é o que aparece
  try {
    const failure = await runWorker(
      "r",
      { task: "x" },
      deps(root, log, () => ({ run: async () => DONE })),
    ).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(WorkerSetupError);
    expect((failure as WorkerSetupError).failureClass).toBe("config");
    expect((failure as Error).message).toMatch(/só suporta --network irrestrito/);
  } finally {
    process.env.PATH = prev;
  }
});

test("Q44.15 `jail = false` dispensa o binário, mas é recusado em worker com run_command", async () => {
  const ok = project(`
[workers.cur]
base = "curator"
read_paths = ["docs/**"]
write_paths = ["docs/**"]
tools = ["read_file", "write_file"]
jail = false
`);
  let sandboxCalled = false;
  const prev = process.env.PATH;
  process.env.PATH = "/nonexistent";
  try {
    await runWorker(
      "cur",
      { task: "x" },
      deps(
        ok.root,
        ok.log,
        () => ({
          run: async (_p: AgentProfile, reg: ToolRegistry) => {
            await reg.call("write_file", { path: "docs/x.md", content: "ok\n" });
            await reg.call("write_file", { path: "src/y.ts", content: "no\n" });
            return DONE;
          },
        }),
        {
          sandboxFor: (ops) => {
            sandboxCalled = true;
            return ops;
          },
        },
      ),
    );
  } finally {
    process.env.PATH = prev;
  }
  expect(sandboxCalled).toBe(false); // sem jail: nenhum backend de sandbox é construído
  expect(readFileSync(join(ok.root, "docs", "x.md"), "utf8")).toBe("ok\n");
  expect(existsSync(join(ok.root, "src", "y.ts"))).toBe(false);

  const bad = project(`
[workers.cw]
base = "code-writer"
read_paths = ["src/**"]
tools = ["read_file", "run_command"]
allow_commands = ["bun test"]
jail = false
`);
  await expect(loadWorkerPolicies(bad.root)).rejects.toThrow(/jail = false não é permitido/);
  const typo = project(`
[workers.cw]
base = "reader"
read_paths = ["src/**"]
tools = ["read_file"]
jail = "nao"
`);
  await expect(loadWorkerPolicies(typo.root)).rejects.toThrow(/jail deve ser booleano/);
});

test("Q44.15b `git` no shell vira capacidade `git` do jail; sem `git` não", async () => {
  const seen: boolean[] = [];
  for (const cmd of ["git diff", "bun test"]) {
    const { root, log } = project(`
[workers.rv]
base = "reviewer"
read_paths = ["src/**"]
tools = ["read_file", "run_command"]
allow_commands = ["${cmd}"]
`);
    await runWorker(
      "rv",
      { task: "x" },
      deps(root, log, () => ({ run: async () => DONE }), {
        sandboxFor: (ops, caps) => {
          seen.push(caps.git === true);
          return ops;
        },
      }),
    );
  }
  expect(seen).toEqual([true, false]);
});

test("Q44.16 `model` das opções do worker sobrescreve o do perfil; sem ele vale o do perfil", async () => {
  const { root, log } = project(CODE_WRITER);
  const models: (string | null)[] = [];
  const mk = () =>
    deps(
      root,
      log,
      () => ({
        run: async (p: AgentProfile) => {
          models.push(p.model);
          return DONE;
        },
      }),
      { sandboxFor: (ops) => ops },
    );
  await runWorker("cw", { task: "x", model: "forte/escalado" }, mk());
  await runWorker("cw", { task: "x" }, mk());
  expect(models).toEqual(["forte/escalado", "perfil/base"]);
});

// ---------- wiki_ingest (tool do host) ----------
const CURATOR = (extra = "") => `
[workers.cur]
base = "curator"
read_paths = ["docs/**", "src/**"]
write_paths = ["docs/**"]
tools = ["read_file", "write_file", "wiki_ingest"]
${extra}
`;

function wikiProject(workers: string) {
  const p = project(workers);
  mkdirSync(join(p.root, "docs", "raw"), { recursive: true });
  mkdirSync(join(p.root, "docs", "templates"), { recursive: true });
  writeFileSync(join(p.root, "docs", "notas.txt"), "texto de uma fonte\n");
  writeFileSync(join(p.root, "docs", "bin.dat"), Buffer.from([1, 2, 0, 3]));
  return p;
}

async function viaWorker(
  p: ReturnType<typeof project>,
  calls: (reg: ToolRegistry) => Promise<void>,
): Promise<void> {
  await runWorker(
    "cur",
    { task: "x" },
    deps(
      p.root,
      p.log,
      () => ({
        run: async (_p: AgentProfile, reg: ToolRegistry) => {
          await calls(reg);
          return DONE;
        },
      }),
      { sandboxFor: (ops) => ops },
    ),
  );
}

test("Q44.17 wiki_ingest ingere uma fonte permitida em docs/raw/ (sha256, origem) e registra evento", async () => {
  const p = wikiProject(CURATOR());
  const out: Record<string, string> = {};
  await viaWorker(p, async (reg) => {
    out.names = reg.names().join(",");
    out.ok = await reg.call("wiki_ingest", {
      path: "docs/notas.txt",
      name: "Notas da Reunião",
      url: "https://exemplo.com/notas",
    });
  });
  expect(out.names).toContain("wiki_ingest");
  expect(out.ok).toBe("ok: docs/raw/notas-da-reuniao.md ingested");
  const page = readFileSync(join(p.root, "docs", "raw", "notas-da-reuniao.md"), "utf8");
  expect(page).toContain("source_url: https://exemplo.com/notas");
  expect(page).toMatch(/sha256: [0-9a-f]{64}/);
  expect(page).toContain("texto de uma fonte");
  const events = readFileSync(join(p.runDir, "events.jsonl"), "utf8");
  expect(events).toContain('"kind":"worker_wiki_ingest"');
  expect(events).not.toContain("texto de uma fonte"); // o conteúdo nunca vai para o evento
});

test("Q44.17 wiki_ingest recusa: segredo, fora dos read_paths, destino fora dos write_paths, binário, url com quebra de linha, imutabilidade", async () => {
  const p = wikiProject(CURATOR());
  const out: Record<string, string> = {};
  await viaWorker(p, async (reg) => {
    out.env = await reg.call("wiki_ingest", { path: "docs/.env" });
    out.rootEnv = await reg.call("wiki_ingest", { path: ".env" });
    out.outside = await reg.call("wiki_ingest", { path: "README.md" });
    out.bin = await reg.call("wiki_ingest", { path: "docs/bin.dat" });
    out.dir = await reg.call("wiki_ingest", { path: "docs" });
    out.url = await reg.call("wiki_ingest", {
      path: "docs/notas.txt",
      url: "https://x.com/\nsha256: forjado",
    });
    out.name = await reg.call("wiki_ingest", { path: "docs/notas.txt", name: "///" });
    out.first = await reg.call("wiki_ingest", { path: "docs/notas.txt" });
    out.again = await reg.call("wiki_ingest", { path: "docs/notas.txt" });
  });
  expect(out.env).toMatch(/secret/);
  expect(out.rootEnv).toMatch(/^ERROR:/);
  expect(out.outside).toMatch(/not granted for read/);
  expect(out.bin).toMatch(/não é um arquivo de texto/);
  expect(out.dir).toMatch(/^ERROR:/);
  expect(out.url).toMatch(/^ERROR: url must be a single-line http/);
  expect(out.name).toMatch(/^ERROR: invalid name/);
  expect(out.first).toBe("ok: docs/raw/notas.md ingested");
  expect(out.again).toMatch(/já existe/);
  expect(readFileSync(join(p.root, "docs", "raw", "notas.md"), "utf8")).not.toContain("forjado");
});

test("Q44.17 wiki_ingest com destino fora dos write_paths do worker é recusado (a tool não amplia a escrita)", async () => {
  const p = wikiProject(`
[workers.cur]
base = "curator"
read_paths = ["docs/**"]
write_paths = ["docs/spec/**"]
tools = ["read_file", "wiki_ingest"]
`);
  const out: Record<string, string> = {};
  await viaWorker(p, async (reg) => {
    out.denied = await reg.call("wiki_ingest", { path: "docs/notas.txt" });
  });
  expect(out.denied).toMatch(/not granted for write/);
  expect(existsSync(join(p.root, "docs", "raw", "notas.md"))).toBe(false);
});

test("Q44.17 sem `wiki_ingest` na capacidade efetiva a ferramenta nem existe para o worker", async () => {
  const p = wikiProject(`
[workers.cur]
base = "curator"
read_paths = ["docs/**"]
write_paths = ["docs/**"]
tools = ["read_file", "write_file"]
`);
  let names = "";
  let result = "";
  await viaWorker(p, async (reg) => {
    names = reg.names().join(",");
    result = await reg.call("wiki_ingest", { path: "docs/notas.txt" });
  });
  expect(names).not.toContain("wiki_ingest");
  expect(result).toMatch(/^ERROR: unknown tool 'wiki_ingest'/);
  expect(existsSync(join(p.root, "docs", "raw", "notas.md"))).toBe(false);
});

test("Q44.17 `wiki_ingest` só é concedível a perfis que o declaram (code-writer/reader não)", async () => {
  const p = project(`
[workers.cw]
base = "code-writer"
read_paths = ["docs/**"]
tools = ["read_file", "wiki_ingest"]
`);
  await expect(loadWorkerPolicies(p.root)).rejects.toThrow(/wiki_ingest/);
});

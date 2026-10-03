// SPEC-0013 Q44: o curador da wiki como worker sob jail (write_paths = docs/**).
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../../src/kernel/events.ts";
import type { JailOperations } from "../../src/operations/jail.ts";
import { LocalOperations } from "../../src/operations/local.ts";
import type { Skill } from "../../src/skills/loader.ts";
import { loadProfiles } from "../../src/subagents/profiles.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import type { ToolRegistry } from "../../src/tools/registry.ts";
import { resolveWorkerCapabilities } from "../../src/workers/capabilities.ts";
import { loadWorkerPolicies, workerDeclared } from "../../src/workers/config.ts";
import { runWorker, workerOperations } from "../../src/workers/runner.ts";

const REPO = join(import.meta.dir, "..", "..");

const baseProfile: AgentProfile = {
  name: "main",
  description: "",
  model: null,
  tools: [],
  systemPrompt: "prompt base",
  maxIterations: 5,
  runtime: "model",
  eagerSkills: [],
};

function project(workers: string) {
  const root = mkdtempSync(join(tmpdir(), "hx-q44-"));
  mkdirSync(join(root, ".ai"));
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "docs"));
  writeFileSync(join(root, ".ai", "workers.toml"), workers);
  const runDir = join(root, ".hx", "runs", "q44");
  return { root, log: new EventLog(runDir, { echo: false }) };
}

const CURATOR_POLICY = `
[workers.wiki-curator]
base = "code-writer"
agent = "curator"
read_paths = ["docs/**", "src/**"]
write_paths = ["docs/**"]
tools = ["read_file", "write_file", "edit_file", "skill_open"]
skills = ["wiki"]
`;

test("Q44.1 catálogo do repo: wiki-curator escreve só em docs/, sem rede, sem comando, com a skill wiki", async () => {
  const policies = await loadWorkerPolicies(REPO);
  const policy = policies["wiki-curator"];
  expect(policy).toBeDefined();
  if (!policy) return;
  const cap = resolveWorkerCapabilities(policy);
  expect(cap.profile).toBe("code-writer");
  expect(cap.writePaths).toEqual(["docs/**"]);
  expect(cap.network).toEqual([]);
  expect(cap.mounts).toEqual([]);
  expect(cap.envAllowlist).toEqual([]);
  expect(cap.skills).toEqual(["wiki"]);
  expect(cap.tools).not.toContain("run_command");
  expect(cap.allowCommands).toEqual([]);
  expect(cap.readPaths).toContain("src/**");
  expect(cap.readPaths).toContain("docs/**");
  // nenhum caminho de escrita fora de docs/
  expect(cap.writePaths.every((p) => p.startsWith("docs/"))).toBe(true);
  // o jail do worker deriva dessa capacidade
  expect(workerOperations(new LocalOperations(REPO), cap)).toBeDefined();
});

test("Q44.2 o worker usa o perfil de agente declarado em `agent` (o prompt do curador)", async () => {
  const profiles = loadProfiles(join(REPO, ".ai", "agents"));
  expect(profiles.curator?.runtime).toBe("model");
  const policies = await loadWorkerPolicies(REPO);
  expect(policies["wiki-curator"]?.agent).toBe("curator");

  const { root, log } = project(CURATOR_POLICY);
  let seen = "";
  await runWorker(
    "wiki-curator",
    { task: "x" },
    {
      root,
      ops: new LocalOperations(root),
      log,
      profiles: {
        main: baseProfile,
        curator: { ...baseProfile, systemPrompt: "prompt do curador" },
      },
      skills: {},
      skillsTools: [],
      sandboxFor: (ops) => ops,
      extraContext: "",
      runnerFor: () => ({
        run: async (profile: AgentProfile) => {
          seen = profile.systemPrompt;
          return { ok: true, output: "", iterations: 1, reason: "completed" };
        },
      }),
    },
  );
  expect(seen).toBe("prompt do curador");
});

test("Q44.3 escrita fora de write_paths é negada pelas ferramentas do worker (leitura segue valendo)", async () => {
  const { root, log } = project(CURATOR_POLICY);
  writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
  const out: Record<string, string> = {};
  await runWorker(
    "wiki-curator",
    { task: "x" },
    {
      root,
      ops: new LocalOperations(root),
      log,
      profiles: { main: baseProfile },
      skills: {},
      skillsTools: [],
      sandboxFor: (ops) => ops,
      extraContext: "",
      runnerFor: () => ({
        run: async (_p: AgentProfile, registry: ToolRegistry) => {
          out.names = registry.names().join(",");
          out.docs = await registry.call("write_file", { path: "docs/x.md", content: "ok\n" });
          out.src = await registry.call("write_file", { path: "src/oops.ts", content: "x\n" });
          out.edit = await registry.call("edit_file", {
            path: "src/a.ts",
            old: "1",
            new: "2",
          });
          out.read = await registry.call("read_file", { path: "src/a.ts" });
          return { ok: true, output: "", iterations: 1, reason: "completed" };
        },
      }),
    },
  );
  expect(out.names).not.toContain("run_command");
  expect(existsSync(join(root, "docs", "x.md"))).toBe(true);
  expect(existsSync(join(root, "src", "oops.ts"))).toBe(false);
  expect(out.src).toMatch(/não concedido para write/);
  expect(out.edit).toMatch(/não concedido para write/);
  expect(readFileSync(join(root, "src", "a.ts"), "utf8")).toContain("a = 1");
  expect(out.read).toContain("a = 1");
});

test("Q44.4 eager_skills do perfil entram no prompt do worker, limitadas às skills concedidas", async () => {
  const { root, log } = project(CURATOR_POLICY);
  const skills: Record<string, Skill> = {
    wiki: { name: "wiki", description: "d", body: "PROCEDIMENTO-WIKI" } as Skill,
    tdd: { name: "tdd", description: "d", body: "PROCEDIMENTO-TDD" } as Skill,
  };
  let seen = "";
  await runWorker(
    "wiki-curator",
    { task: "x" },
    {
      root,
      ops: new LocalOperations(root),
      log,
      profiles: {
        curator: { ...baseProfile, systemPrompt: "base", eagerSkills: ["wiki", "tdd"] },
      },
      skills,
      skillsTools: [],
      sandboxFor: (ops) => ops,
      extraContext: "",
      runnerFor: () => ({
        run: async (profile: AgentProfile) => {
          seen = profile.systemPrompt;
          return { ok: true, output: "", iterations: 1, reason: "completed" };
        },
      }),
    },
  );
  expect(seen).toContain("PROCEDIMENTO-WIKI");
  expect(seen).not.toContain("PROCEDIMENTO-TDD"); // `tdd` não foi concedida ao worker
});

test("Q44.5 workerDeclared: só há worker quando a política o declara e o habilita", async () => {
  const none = mkdtempSync(join(tmpdir(), "hx-q44-none-"));
  expect(await workerDeclared(none, "wiki-curator")).toBe(false); // sem workers.toml
  expect(await workerDeclared(project(CURATOR_POLICY).root, "wiki-curator")).toBe(true);
  expect(await workerDeclared(project(CURATOR_POLICY).root, "outro")).toBe(false);
  const off = project(`${CURATOR_POLICY}\nenabled = false\n`);
  expect(await workerDeclared(off.root, "wiki-curator")).toBe(false);
});

// ---------- ai-jail real ----------
const aiJail =
  Bun.which("ai-jail") ?? Bun.which(join(process.env.HOME ?? "", ".local/bin/ai-jail"));

// O ai-jail 1.21 em `--lockdown` monta o projeto inteiro só-leitura e ignora `--rw-map`
// (verificado com `--dry-run`); enquanto for assim, nenhum worker consegue escrever, nem em
// docs/. A sonda diz se o jail desta máquina já honra o `--rw-map` do worker.
function jailHonorsRwMap(): boolean {
  if (!aiJail) return false;
  const root = mkdtempSync(join(tmpdir(), "hx-q44-probe-"));
  mkdirSync(join(root, "docs"));
  const caps = {
    readPaths: [],
    writePaths: ["docs/**"],
    mounts: [],
    envAllowlist: [],
    network: [],
  };
  const ops = workerOperations(new LocalOperations(root), caps);
  const PATH = `${process.env.PATH ?? ""}:${join(process.env.HOME ?? "", ".local/bin")}`;
  const p = Bun.spawnSync((ops as JailOperations).jailArgv("echo ok > docs/probe.txt"), {
    cwd: root,
    env: { ...process.env, PATH },
    stdout: "ignore",
    stderr: "ignore",
  });
  return p.exitCode === 0 && existsSync(join(root, "docs", "probe.txt"));
}

test.skipIf(!aiJail)(
  "Q44.6 ai-jail real: o jail nega escrita em src/ e na raiz (não só as ferramentas)",
  () => {
    const root = mkdtempSync(join(tmpdir(), "hx-q44-jail-"));
    mkdirSync(join(root, "docs"));
    mkdirSync(join(root, "src"));
    const caps = {
      readPaths: ["src/**", "docs/**"],
      writePaths: ["docs/**"],
      mounts: [],
      envAllowlist: [],
      network: [],
    };
    const ops = workerOperations(new LocalOperations(root), caps) as JailOperations;
    const PATH = `${process.env.PATH ?? ""}:${join(process.env.HOME ?? "", ".local/bin")}`;
    const sh = (cmd: string) =>
      Bun.spawnSync(ops.jailArgv(cmd), {
        cwd: root,
        env: { ...process.env, PATH },
        stdout: "pipe",
        stderr: "pipe",
      }).exitCode;
    writeFileSync(join(root, "src", "a.ts"), "export {};\n");
    expect(sh("cat src/a.ts")).toBe(0); // controle: o jail sobe e lê; a negação abaixo é dele
    expect(sh("echo x > src/oops.ts")).not.toBe(0);
    expect(existsSync(join(root, "src", "oops.ts"))).toBe(false);
    expect(sh("echo x > oops-na-raiz.txt")).not.toBe(0);
    expect(existsSync(join(root, "oops-na-raiz.txt"))).toBe(false);
  },
  30_000,
);

test.skipIf(!aiJail || !jailHonorsRwMap())(
  "Q44.7 ai-jail real: o curador escreve em docs/ e NÃO escreve em src/",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "hx-q44-jail-rw-"));
    mkdirSync(join(root, "docs"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, ".placeholder"), "");
    const caps = {
      readPaths: ["src/**", "docs/**"],
      writePaths: ["docs/**"],
      mounts: [],
      envAllowlist: [],
      network: [],
    };
    const ops = workerOperations(new LocalOperations(root), caps);
    ops.writeText(join(root, "docs", "nova.md"), "# nova\n");
    expect(readFileSync(join(root, "docs", "nova.md"), "utf8")).toBe("# nova\n");
    expect(() => ops.writeText(join(root, "src", "oops.ts"), "x\n")).toThrow();
    expect(existsSync(join(root, "src", "oops.ts"))).toBe(false);
  },
  30_000,
);

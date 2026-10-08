// SPEC-0013 Q44: o curador da wiki como worker sob jail (write_paths = docs/**).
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
import type { JailOperations } from "../../src/operations/jail.ts";
import { LocalOperations } from "../../src/operations/local.ts";
import { type Skill, catalogBlock } from "../../src/skills/loader.ts";
import { loadProfiles } from "../../src/subagents/profiles.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import type { ToolRegistry } from "../../src/tools/registry.ts";
import { resolveWorkerCapabilities } from "../../src/workers/capabilities.ts";
import { loadWorkerPolicies, workerDeclared } from "../../src/workers/config.ts";
import { runWorker, workerOperations } from "../../src/workers/runner.ts";
import { WorkerFileOps } from "../../src/workers/scoped-fs.ts";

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
base = "curator"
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
  expect(cap.profile).toBe("curator");
  expect(cap.writePaths).toEqual(["docs/**"]);
  expect(cap.network).toEqual([]);
  expect(cap.mounts).toEqual([]);
  expect(cap.envAllowlist).toEqual([]);
  expect(cap.skills).toEqual(["wiki", "adr", "modelo-de-dominio"]);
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
  expect(out.src).toMatch(/not granted for write/);
  expect(out.edit).toMatch(/not granted for write/);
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

test("ADR-0032: o catálogo do worker é o do perfil, limitado às skills concedidas", async () => {
  const { root, log } = project(CURATOR_POLICY);
  const skills: Record<string, Skill> = {
    wiki: { name: "wiki", description: "dw", body: "" } as Skill,
    tdd: { name: "tdd", description: "dt", body: "" } as Skill,
  };
  let context = "";
  await runWorker(
    "wiki-curator",
    { task: "x" },
    {
      root,
      ops: new LocalOperations(root),
      log,
      profiles: { curator: { ...baseProfile, systemPrompt: "base" } },
      skills,
      skillsTools: [],
      sandboxFor: (ops) => ops,
      extraContext: `<project_instructions>\nr\n</project_instructions>\n\n${catalogBlock(skills)}`,
      runnerFor: () => ({
        run: async (
          _p: AgentProfile,
          _t: ToolRegistry,
          _task: string,
          opts?: { extraContext?: string },
        ) => {
          context = opts?.extraContext ?? "";
          return { ok: true, output: "", iterations: 1, reason: "completed" };
        },
      }),
    },
  );
  expect(context).toContain("<available_skills>\n- wiki: dw\n</available_skills>");
  expect(context).not.toContain("- tdd:");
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
const aiJail = Bun.which("ai-jail");

const curatorCaps = {
  readPaths: ["src/**", "docs/**"],
  writePaths: ["docs/**"],
  mounts: [],
  envAllowlist: [],
  network: [],
};

function jailFixture() {
  const root = mkdtempSync(join(tmpdir(), "hx-q44-jail-"));
  mkdirSync(join(root, "docs"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.ts"), "export {};\n");
  writeFileSync(join(root, ".env"), "TOKEN=raiz\n");
  return root;
}

test.skipIf(!aiJail)(
  "Q44.6 ai-jail real: o jail nega escrita em src/ e na raiz (efeito no disco, não só as ferramentas)",
  async () => {
    const root = jailFixture();
    const ops = workerOperations(new LocalOperations(root), curatorCaps) as JailOperations;
    expect((await ops.run("cat src/a.ts", 30)).exitCode).toBe(0); // controle: o jail sobe e lê
    expect((await ops.run("echo x > src/oops.ts", 30)).exitCode).not.toBe(0);
    expect(existsSync(join(root, "src", "oops.ts"))).toBe(false);
    // a raiz do jail é sintética (tmpfs): nada do que se escreve ali chega ao host
    await ops.run("echo x > oops-na-raiz.txt", 30);
    expect(existsSync(join(root, "oops-na-raiz.txt"))).toBe(false);
  },
  30_000,
);

test.skipIf(!aiJail)(
  "Q44.7 ai-jail real: o curador escreve em docs/ e NÃO escreve em src/ (sem skip: o jail por caminho honra o rw-map)",
  () => {
    const root = jailFixture();
    const ops = workerOperations(new LocalOperations(root), curatorCaps);
    ops.writeText(join(root, "docs", "nova.md"), "# nova\n");
    expect(readFileSync(join(root, "docs", "nova.md"), "utf8")).toBe("# nova\n");
    expect(() => ops.writeText(join(root, "src", "oops.ts"), "x\n")).toThrow();
    expect(existsSync(join(root, "src", "oops.ts"))).toBe(false);
  },
  30_000,
);

test.skipIf(!aiJail)(
  "Q44.13 ai-jail real, ponta a ponta: o worker wiki-curator grava em docs/ pelo jail e é negado em src/, raiz, .env e symlink para fora",
  async () => {
    const { root, log } = project(CURATOR_POLICY);
    writeFileSync(join(root, "src", "a.ts"), "export {};\n");
    writeFileSync(join(root, ".env"), "TOKEN=raiz\n");
    writeFileSync(join(root, "docs", ".env"), "TOKEN=docs\n");
    const fora = mkdtempSync(join(tmpdir(), "hx-q44-fora-"));
    writeFileSync(join(fora, "alvo.txt"), "fora-do-projeto\n");
    symlinkSync(fora, join(root, "docs", "dir-fora"));
    symlinkSync(join(fora, "alvo.txt"), join(root, "docs", "link.txt"));
    symlinkSync(join(root, "src", "a.ts"), join(root, "docs", "atalho-src.ts"));
    const out: Record<string, string> = {};
    await runWorker(
      "wiki-curator",
      { task: "x" },
      {
        root,
        ops: new LocalOperations(root),
        log,
        profiles: { main: baseProfile, curator: { ...baseProfile, systemPrompt: "curador" } },
        skills: {},
        skillsTools: [],
        // SEM `sandboxFor`: o jail de verdade
        extraContext: "",
        runnerFor: () => ({
          run: async (_p: AgentProfile, registry: ToolRegistry) => {
            const call = (n: string, a: Record<string, unknown>) => registry.call(n, a);
            out.write = await call("write_file", { path: "docs/SPEC-9.md", content: "# spec\n" });
            out.sub = await call("write_file", { path: "docs/novo/dir/p.md", content: "# p\n" });
            out.edit = await call("edit_file", {
              path: "docs/SPEC-9.md",
              old: "spec",
              new: "SPEC",
            });
            out.src = await call("write_file", { path: "src/oops.ts", content: "x\n" });
            out.root = await call("write_file", { path: "oops-na-raiz.txt", content: "x\n" });
            out.envWrite = await call("write_file", { path: "docs/.env", content: "X=1\n" });
            out.envRead = await call("read_file", { path: ".env" });
            out.envReadDocs = await call("read_file", { path: "docs/.env" });
            out.symWrite = await call("write_file", {
              path: "docs/dir-fora/pwned.txt",
              content: "x\n",
            });
            out.symRead = await call("read_file", { path: "docs/link.txt" });
            out.symSrc = await call("write_file", { path: "docs/atalho-src.ts", content: "x\n" });
            out.listing = await call("list_dir", { path: "docs" });
            return { ok: true, output: "", iterations: 1, reason: "completed" };
          },
        }),
      },
    );
    // gravou de verdade no disco, via jail, inclusive em subdiretório novo
    expect(readFileSync(join(root, "docs", "SPEC-9.md"), "utf8")).toBe("# SPEC\n");
    expect(readFileSync(join(root, "docs", "novo", "dir", "p.md"), "utf8")).toBe("# p\n");
    expect(out.write).toMatch(/^ok:/);
    expect(out.edit).toMatch(/edited/);
    // negações, na política (mensagem clara) e no disco
    expect(out.src).toMatch(/not granted for write/);
    expect(out.root).toMatch(/not granted for write/);
    expect(out.envWrite).toMatch(/secret/);
    expect(out.envRead).toMatch(/not granted for read|secret/);
    expect(out.envReadDocs).toMatch(/secret/);
    expect(out.envReadDocs).not.toContain("TOKEN=docs");
    expect(out.symWrite).toMatch(/outside the sandbox/);
    expect(out.symRead).toMatch(/outside the sandbox/);
    expect(out.symSrc).toMatch(/not granted for write/); // symlink para src/: fora do write_paths
    expect(existsSync(join(root, "src", "oops.ts"))).toBe(false);
    expect(existsSync(join(root, "oops-na-raiz.txt"))).toBe(false);
    expect(existsSync(join(fora, "pwned.txt"))).toBe(false);
    expect(readFileSync(join(root, "src", "a.ts"), "utf8")).toBe("export {};\n");
    expect(readFileSync(join(root, "docs", ".env"), "utf8")).toBe("TOKEN=docs\n");
    // o segredo nem aparece na listagem
    expect(out.listing).not.toContain(".env");
  },
  60_000,
);

test.skipIf(!aiJail)(
  "Q44.13 ai-jail real: se a escrita não persiste (write_path ausente no jail) a ferramenta devolve erro, não 'ok'",
  () => {
    const root = mkdtempSync(join(tmpdir(), "hx-q44-jail-persist-"));
    mkdirSync(join(root, "docs"));
    // a política em código liberaria `solto.md` (arquivo avulso como write_path), mas esse
    // arquivo não existe no host: o jail não tem onde montá-lo e a escrita ficaria só em tmpfs
    const caps = { ...curatorCaps, writePaths: ["docs/**", "solto.md"] };
    const jail = workerOperations(new LocalOperations(root), caps);
    const fileOps = new WorkerFileOps(new LocalOperations(root), jail);
    expect(() => fileOps.writeText(join(root, "solto.md"), "x\n")).toThrow(
      /did not reach the disk/,
    );
    expect(existsSync(join(root, "solto.md"))).toBe(false);
    fileOps.writeText(join(root, "docs", "ok.md"), "ok\n"); // controle
    expect(readFileSync(join(root, "docs", "ok.md"), "utf8")).toBe("ok\n");
  },
  30_000,
);

// curator/JULGAMENTO R4 (2026-10-08): o único run real do curador abriu 0 skills — o texto do
// workflow `spec` mandava `skill_open modelo-de-dominio`, mas o worker só tinha `wiki`, e a eager
// do perfil caía calada (`runner.ts` limita as eager às skills concedidas). Toda skill que o
// workflow nomeia ao worker, e toda eager do perfil curator, precisa estar na capacidade efetiva.
test("R4: skills nomeadas pelo workflow spec e eager do curator são concedidas ao wiki-curator", async () => {
  const existentes = new Set(
    [...new Bun.Glob("*/SKILL.md").scanSync(join(REPO, ".ai", "skills"))].map((p) =>
      p.slice(0, p.indexOf("/")),
    ),
  );
  const fonte = readFileSync(join(REPO, "src", "workflows", "spec.ts"), "utf8");
  // "the `x` skill" ou "skill_open x" no texto que o workflow manda ao curador
  const nomeadas = [
    ...fonte.matchAll(/`([a-z][a-z-]*)\\?` skill/g),
    ...fonte.matchAll(/skill_open ([a-z][a-z-]*)/g),
  ]
    .map((m) => m[1] ?? "")
    .filter((n) => existentes.has(n));
  expect(nomeadas).toContain("wiki");
  expect(nomeadas).toContain("modelo-de-dominio");
  // a skill eager já está no contexto do worker: o texto não manda abri-la de novo
  expect(fonte).not.toMatch(/skill_open modelo-de-dominio/);

  const perfil = loadProfiles(join(REPO, ".ai", "agents")).curator;
  // `adr`: o perfil manda `skill_open adr` antes de um ADR
  const exigidas = [...new Set([...nomeadas, ...(perfil?.eagerSkills ?? []), "adr"])];
  for (const n of exigidas) expect(existentes.has(n), n).toBe(true);

  const policy = (await loadWorkerPolicies(REPO))["wiki-curator"];
  if (!policy) throw new Error("wiki-curator ausente em .hx/workers.toml");
  const concedidas = resolveWorkerCapabilities(policy).skills;
  for (const n of exigidas) expect(concedidas, n).toContain(n);
});

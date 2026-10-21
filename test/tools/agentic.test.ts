// paridade: reference/tests/test_agentic_tools.py

import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../../src/kernel/events.ts";
import {
  FALLBACK_GIT_IDENTITY,
  agenticTools,
  gitIdentityEnv,
  resolveGitIdentity,
} from "../../src/tools/agentic.ts";
import { fakeOps } from "../fake-ops.ts";

const hasGit = !!Bun.which("git");
function gitRepo(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-agentic-"));
  for (const args of [
    ["init", "-q"],
    ["config", "user.email", "t@t"],
    ["config", "user.name", "t"],
  ]) {
    Bun.spawnSync(["git", ...args], { cwd: d });
  }
  Bun.spawnSync(["git", "commit", "-q", "--allow-empty", "-m", "root"], { cwd: d });
  return d;
}
const cfgFor = (
  dir: string,
  gates: { name: string; cmd: string; enabled?: boolean }[],
  extra: { allowNoGates?: boolean } = {},
) =>
  ({ gates, projectRoot: dir, ...extra }) as unknown as import("../../src/config/index.ts").Config;

test.skipIf(!hasGit)("commit: portão vermelho RECUSA o commit e devolve o feedback", async () => {
  const dir = gitRepo();
  const [, commit] = agenticTools(
    cfgFor(dir, [{ name: "t", cmd: "false" }]),
    new EventLog(dir, { echo: false }),
  );
  const out = await commit!.fn({ message: "x" });
  expect(out).toMatch(/^BLOCKED: validation failed, commit refused/);
  const log = Buffer.from(
    Bun.spawnSync(["git", "log", "--oneline"], { cwd: dir }).stdout,
  ).toString();
  expect(log.trim().split("\n").length).toBe(1); // só o root
});

test.skipIf(!hasGit)("commit: erro no git commit vira texto (exit != 0)", async () => {
  // paridade test_agentic_tools.py::test_commit_erro_no_git_vira_texto
  // portão verde, mas nada para commitar → `git commit` sai != 0 ("nothing to commit")
  const dir = gitRepo();
  // EventLog num dir SEPARADO → o projectRoot fica limpo → `git add -A` não
  // stageia nada → `git commit` sai != 0 ("nothing to commit").
  const [, commit] = agenticTools(
    cfgFor(dir, [{ name: "t", cmd: "true" }]),
    new EventLog(mkdtempSync(join(tmpdir(), "hx-agentic-log-")), { echo: false }),
  );
  const out = await commit!.fn({ message: "sem nada" });
  expect(out).toMatch(/^ERROR: git commit failed \(exit=/);
});

test.skipIf(!hasGit)("commit: portão verde → git add -A && git commit", async () => {
  const dir = gitRepo();
  Bun.write(join(dir, "novo.txt"), "oi");
  const [validate, commit] = agenticTools(
    cfgFor(dir, [{ name: "t", cmd: "true" }]),
    new EventLog(dir, { echo: false }),
  );
  expect(await validate!.fn({})).toMatch(/^ok:/);
  expect(await commit!.fn({ message: "feat: novo" })).toMatch(/^ok: committed/);
  const log = Buffer.from(
    Bun.spawnSync(["git", "log", "--oneline"], { cwd: dir }).stdout,
  ).toString();
  expect(log).toContain("feat: novo");
});

test("D11: commit e portões passam pelo Operations configurado", async () => {
  const ops = fakeOps();
  const dir = mkdtempSync(join(tmpdir(), "hx-agentic-ops-"));
  const [validate, commit] = agenticTools(
    cfgFor(dir, [{ name: "t", cmd: "bun test" }]),
    new EventLog(dir, { echo: false }),
    { ops, identity: { name: "Ana", email: "a@x" } },
  );
  expect(await validate!.fn({})).toMatch(/^ok/);
  const out = await commit!.fn({ message: "it's ok" });
  expect(out).toMatch(/^ok: committed/);
  expect(ops.cmds).toEqual([
    "bun test",
    "bun test",
    "git add -A",
    "GIT_AUTHOR_NAME='Ana' GIT_AUTHOR_EMAIL='a@x' GIT_COMMITTER_NAME='Ana' GIT_COMMITTER_EMAIL='a@x' git commit -m 'it'\\''s ok'",
    "git rev-parse HEAD",
  ]);
});

test("D11: falha do git pelo Operations vira texto de erro", async () => {
  const ops = fakeOps((c) => (c.includes("git commit") ? { exitCode: 1, stderr: "nada" } : {}));
  const dir = mkdtempSync(join(tmpdir(), "hx-agentic-ops-"));
  const [, commit] = agenticTools(
    cfgFor(dir, [], { allowNoGates: true }),
    new EventLog(dir, { echo: false }),
    { ops },
  );
  const out = await commit!.fn({ message: "m" });
  expect(out).toStartWith("ERROR: git commit failed (exit=1):\nnada\n");
  expect(out).toContain("the run will not end as completed");
});

test("run_validation: portão vermelho devolve 'gates failed:' (não é erro da ferramenta)", async () => {
  const ops = fakeOps((c) => (c === "false" ? { exitCode: 1, stderr: "quebrou" } : {}));
  const dir = mkdtempSync(join(tmpdir(), "hx-agentic-val-"));
  const log = new EventLog(dir, { echo: false });
  const [red] = agenticTools(cfgFor(dir, [{ name: "t", cmd: "false" }]), log, { ops });
  expect(await red!.fn({})).toMatch(/^gates failed: /);
  const [green] = agenticTools(cfgFor(dir, [{ name: "t", cmd: "true" }]), log, { ops });
  expect(await green!.fn({})).toMatch(/^ok: /);
});

test("commit: portão vermelho via Operations devolve BLOCKED: e não chama o git", async () => {
  const ops = fakeOps((c) => (c === "false" ? { exitCode: 1 } : {}));
  const dir = mkdtempSync(join(tmpdir(), "hx-agentic-blk-"));
  const [, commit] = agenticTools(
    cfgFor(dir, [{ name: "t", cmd: "false" }]),
    new EventLog(dir, { echo: false }),
    { ops },
  );
  expect(await commit!.fn({ message: "m" })).toMatch(/^BLOCKED: validation failed, commit refused/);
  expect(ops.cmds.some((c) => c.startsWith("git"))).toBe(false);
});

// ---- SPEC-0014 R1: zero portões não é "tudo verde" ------------------------

test("SPEC-0014 R1: commit sem portões recusa com BLOCKED: e não chama o git", async () => {
  const ops = fakeOps();
  const dir = mkdtempSync(join(tmpdir(), "hx-agentic-nogates-"));
  const { log, events } = captureEvents(dir);
  for (const gates of [[], [{ name: "t", cmd: "bun test", enabled: false }]]) {
    const [validate, commit] = agenticTools(cfgFor(dir, gates), log, { ops });
    expect(await commit!.fn({ message: "m" })).toMatch(/^BLOCKED: no validation gates/);
    expect(await validate!.fn({})).toContain("nothing was validated");
  }
  expect(ops.cmds).toEqual([]);
  expect(events.filter((e) => e.kind === "commit_attempt")).toEqual([
    expect.objectContaining({ passed: false, reason: "gates_empty" }),
    expect.objectContaining({ passed: false, reason: "gates_empty" }),
  ]);
});

test("SPEC-0014 R1: commit sem portões com allow_no_gates = true entrega", async () => {
  const ops = fakeOps();
  const dir = mkdtempSync(join(tmpdir(), "hx-agentic-nogates-ok-"));
  const [, commit] = agenticTools(
    cfgFor(dir, [], { allowNoGates: true }),
    new EventLog(dir, { echo: false }),
    { ops, identity: FALLBACK_GIT_IDENTITY },
  );
  expect(await commit!.fn({ message: "m" })).toMatch(/^ok: committed/);
  expect(ops.cmds).toContain("git add -A");
});

// ---- S1b: commit_done grava o sha do commit (Keep Rate casa por sha) --------

const SHA = "0123456789abcdef0123456789abcdef01234567";

function captureEvents(dir: string): { log: EventLog; events: Record<string, unknown>[] } {
  const events: Record<string, unknown>[] = [];
  return { log: new EventLog(dir, { echo: false, subscribers: [(r) => events.push(r)] }), events };
}

test.skipIf(!hasGit)("S1b.1: commit_done grava o sha real do HEAD (git de verdade)", async () => {
  const dir = gitRepo();
  Bun.write(join(dir, "novo.txt"), "oi");
  await Bun.sleep(20);
  const { log, events } = captureEvents(mkdtempSync(join(tmpdir(), "hx-agentic-log-")));
  const [, commit] = agenticTools(cfgFor(dir, [{ name: "t", cmd: "true" }]), log);
  expect(await commit!.fn({ message: "feat: sha" })).toMatch(/^ok: committed/);
  const head = Buffer.from(Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: dir }).stdout)
    .toString()
    .trim();
  const done = events.find((e) => e.kind === "commit_done");
  expect(done?.sha).toBe(head);
  expect(done?.message).toBe("feat: sha");
});

test("S1b.2: o sha vem do Operations configurado (rev-parse HEAD no backend)", async () => {
  const ops = fakeOps((c) => (c === "git rev-parse HEAD" ? { stdout: `${SHA}\n` } : {}));
  const dir = mkdtempSync(join(tmpdir(), "hx-agentic-ops-"));
  const { log, events } = captureEvents(dir);
  const [, commit] = agenticTools(cfgFor(dir, [], { allowNoGates: true }), log, { ops });
  await commit!.fn({ message: "m" });
  expect(ops.cmds.at(-1)).toBe("git rev-parse HEAD");
  expect(events.find((e) => e.kind === "commit_done")?.sha).toBe(SHA);
});

test("S1b.3: rev-parse falho ou com lixo não derruba o commit; o evento sai sem sha", async () => {
  for (const reply of [{ exitCode: 128, stderr: "fatal" }, { stdout: "não é sha\n" }]) {
    const ops = fakeOps((c) => (c === "git rev-parse HEAD" ? reply : {}));
    const dir = mkdtempSync(join(tmpdir(), "hx-agentic-ops-"));
    const { log, events } = captureEvents(dir);
    const [, commit] = agenticTools(cfgFor(dir, [], { allowNoGates: true }), log, { ops });
    expect(await commit!.fn({ message: "m" })).toMatch(/^ok: committed/);
    const done = events.find((e) => e.kind === "commit_done");
    expect(done).toBeDefined();
    expect(done && "sha" in done).toBe(false);
  }
});

test.skipIf(!hasGit)("C4: commit devolve o sha que criou", async () => {
  const dir = gitRepo();
  Bun.write(join(dir, "novo2.txt"), "oi");
  await Bun.sleep(20);
  const { log } = captureEvents(mkdtempSync(join(tmpdir(), "hx-agentic-log-")));
  const [, commit] = agenticTools(cfgFor(dir, [{ name: "t", cmd: "true" }]), log);
  const out = await commit!.fn({ message: "feat: sha no resultado" });
  const head = Buffer.from(Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: dir }).stdout)
    .toString()
    .trim();
  expect(out).toMatch(/^ok: committed /);
  expect(out).toContain(`sha ${head}`);
});

test("C4: sem sha legível o resultado diz que o sha não pôde ser lido", async () => {
  const ops = fakeOps((c) => (c === "git rev-parse HEAD" ? { exitCode: 128, stderr: "x" } : {}));
  const dir = mkdtempSync(join(tmpdir(), "hx-agentic-ops-"));
  const { log } = captureEvents(dir);
  const [, commit] = agenticTools(cfgFor(dir, [], { allowNoGates: true }), log, { ops });
  expect(await commit!.fn({ message: "m" })).toContain("sha unknown");
});

// ---- Q52 (AG.2): identidade do git no commit -----------------------------------------

test("AG.2 resolveGitIdentity: host → [git] do config → hx <hx@localhost>", () => {
  const host = (v: Record<string, string>) => (_root: string, key: string) => v[key];
  expect(
    resolveGitIdentity("/p", { name: "Cfg" }, host({ "user.name": "Host", "user.email": "h@x" })),
  ).toEqual({ name: "Host", email: "h@x" });
  expect(resolveGitIdentity("/p", { name: "Cfg", email: "c@x" }, host({}))).toEqual({
    name: "Cfg",
    email: "c@x",
  });
  expect(resolveGitIdentity("/p", {}, host({}))).toEqual(FALLBACK_GIT_IDENTITY);
});

test("AG.2 gitIdentityEnv: autor e committer, com aspas POSIX", () => {
  expect(gitIdentityEnv({ name: "O'Neil", email: "o@x" })).toBe(
    "GIT_AUTHOR_NAME='O'\\''Neil' GIT_AUTHOR_EMAIL='o@x' GIT_COMMITTER_NAME='O'\\''Neil' GIT_COMMITTER_EMAIL='o@x'",
  );
});

test("AG.2 commit sem identidade injetada usa a do projeto no host", async () => {
  const ops = fakeOps();
  const dir = gitRepo(); // user.name = t, user.email = t@t
  const [, commit] = agenticTools(
    cfgFor(dir, [], { allowNoGates: true }),
    new EventLog(dir, { echo: false }),
    { ops },
  );
  await commit!.fn({ message: "m" });
  const cmd = ops.cmds.find((c) => c.includes("git commit"));
  expect(cmd).toStartWith("GIT_AUTHOR_NAME='t' GIT_AUTHOR_EMAIL='t@t' GIT_COMMITTER_NAME='t'");
});

test("AG.3 falha do git emite commit_failed; portão vermelho não", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-agentic-cf-"));
  const { log, events } = captureEvents(dir);
  const ops = fakeOps((c) =>
    c.includes("git commit") ? { exitCode: 128, stderr: "Author identity unknown" } : {},
  );
  const [, commit] = agenticTools(cfgFor(dir, [], { allowNoGates: true }), log, {
    ops,
    identity: FALLBACK_GIT_IDENTITY,
  });
  await commit!.fn({ message: "m" });
  expect(events.find((e) => e.kind === "commit_failed")?.error).toContain(
    "Author identity unknown",
  );
  const red = fakeOps((c) => (c === "false" ? { exitCode: 1 } : {}));
  const blocked = captureEvents(dir);
  const [, c2] = agenticTools(cfgFor(dir, [{ name: "t", cmd: "false" }]), blocked.log, {
    ops: red,
  });
  await c2!.fn({ message: "m" });
  expect(blocked.events.some((e) => e.kind === "commit_failed")).toBe(false);
});

// D3 (auditoria de desfechos, run `92e294`): o juiz deu INCOMPLETE só porque nenhum agente podia
// rodar `hx wiki lint`. Com wiki no projeto, o `commit` roda o portão da wiki em código.
function wikiRepo(): string {
  const dir = gitRepo();
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, "docs", "index.md"), "# Index\n");
  return dir;
}
const wikiCfg = (dir: string) =>
  ({
    gates: [{ name: "t", cmd: "true" }],
    projectRoot: dir,
    wiki: { enabled: true },
    operations: { backend: "local" },
  }) as unknown as import("../../src/config/index.ts").Config;

test.skipIf(!hasGit)("D3: commit com wiki roda o portão da wiki e emite wiki_gate", async () => {
  const dir = wikiRepo();
  const seen: Record<string, unknown>[] = [];
  const log = new EventLog(mkdtempSync(join(tmpdir(), "hx-agentic-log-")), {
    echo: false,
    subscribers: [(e) => seen.push(e)],
  });
  const [, commit] = agenticTools(wikiCfg(dir), log);
  writeFileSync(join(dir, "novo.txt"), "oi");
  expect(await commit!.fn({ message: "feat: novo" })).toMatch(/^ok: committed/);
  expect(seen.find((e) => e.kind === "wiki_gate")).toMatchObject({
    passed: true,
    source: "commit",
  });
});

test.skipIf(!hasGit)("D3: regressão da wiki introduzida no run recusa o commit", async () => {
  const dir = wikiRepo();
  const [validate, commit] = agenticTools(
    wikiCfg(dir),
    new EventLog(mkdtempSync(join(tmpdir(), "hx-agentic-log-")), { echo: false }),
  );
  writeFileSync(join(dir, "docs", "x.md"), "# X\n\n[a](nao-existe.md)\n");
  expect(await validate!.fn({})).toContain("wiki-regressao");
  const out = String(await commit!.fn({ message: "docs: x" }));
  expect(out).toMatch(/^BLOCKED: validation failed, commit refused/);
  expect(out).toContain("link-quebrado");
});

test.skipIf(!hasGit)("D3: [wiki] enabled = false → o commit não roda o portão", async () => {
  const dir = wikiRepo();
  const seen: Record<string, unknown>[] = [];
  const log = new EventLog(mkdtempSync(join(tmpdir(), "hx-agentic-log-")), {
    echo: false,
    subscribers: [(e) => seen.push(e)],
  });
  const cfg = { ...wikiCfg(dir), wiki: { enabled: false } } as ReturnType<typeof wikiCfg>;
  const [, commit] = agenticTools(cfg, log);
  writeFileSync(join(dir, "docs", "x.md"), "# X\n\n[a](nao-existe.md)\n");
  expect(await commit!.fn({ message: "docs: x" })).toMatch(/^ok: committed/);
  expect(seen.some((e) => e.kind === "wiki_gate")).toBe(false);
});

// paridade: reference/tests/test_agentic_tools.py

import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../../src/kernel/events.ts";
import { agenticTools } from "../../src/tools/agentic.ts";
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
const cfgFor = (dir: string, gates: { name: string; cmd: string }[]) =>
  ({ gates, projectRoot: dir }) as unknown as import("../../src/config.ts").Config;

test.skipIf(!hasGit)("commit: portão vermelho RECUSA o commit e devolve o feedback", async () => {
  const dir = gitRepo();
  const [, commit] = agenticTools(
    cfgFor(dir, [{ name: "t", cmd: "false" }]),
    new EventLog(dir, { echo: false }),
  );
  const out = await commit!.fn({ message: "x" });
  expect(out).toMatch(/^RECUSADO/);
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
  expect(out).toMatch(/^ERRO no git commit \(exit=/);
});

test.skipIf(!hasGit)("commit: portão verde → git add -A && git commit", async () => {
  const dir = gitRepo();
  Bun.write(join(dir, "novo.txt"), "oi");
  const [validate, commit] = agenticTools(
    cfgFor(dir, [{ name: "t", cmd: "true" }]),
    new EventLog(dir, { echo: false }),
  );
  expect(await validate!.fn({})).toMatch(/^ok:/);
  expect(await commit!.fn({ message: "feat: novo" })).toMatch(/^ok: commit realizado/);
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
    { ops },
  );
  expect(await validate!.fn({})).toMatch(/^ok/);
  const out = await commit!.fn({ message: "it's ok" });
  expect(out).toMatch(/^ok: commit realizado/);
  expect(ops.cmds).toEqual(["bun test", "bun test", "git add -A", "git commit -m 'it'\\''s ok'"]);
});

test("D11: falha do git pelo Operations vira texto de erro", async () => {
  const ops = fakeOps((c) => (c.startsWith("git commit") ? { exitCode: 1, stderr: "nada" } : {}));
  const dir = mkdtempSync(join(tmpdir(), "hx-agentic-ops-"));
  const [, commit] = agenticTools(cfgFor(dir, []), new EventLog(dir, { echo: false }), { ops });
  expect(await commit!.fn({ message: "m" })).toBe("ERRO no git commit (exit=1):\nnada");
});

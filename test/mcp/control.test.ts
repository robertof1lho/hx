// SPEC-0013 Q56: controle assíncrono do hx pelo MCP. O run é um processo destacado (setsid) que
// sobrevive ao servidor MCP; status, relatório, espera e interrupção leem o disco do run.
// O "run" aqui é test/fixtures/mcp/fake-run.ts (processo real, sem LLM).
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type LaunchSpec, RunControl } from "../../src/mcp/control.ts";

const FAKE = join(import.meta.dir, "..", "fixtures", "mcp", "fake-run.ts");
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-mcp-ctl-"));
  dirs.push(d);
  Bun.spawnSync(["git", "init", "-q"], { cwd: d });
  writeFileSync(join(d, "README.md"), "x\n");
  Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", "add", "."], { cwd: d });
  Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "base"], {
    cwd: d,
  });
  return d;
}

function control(env: Record<string, string> = {}): RunControl {
  return new RunControl({
    command: (s: LaunchSpec) => ["setsid", process.execPath, FAKE, "--run-id", s.runId, s.task],
    env: { ...process.env, ...env } as Record<string, string>,
  });
}

test("Q56.2: hx_start devolve o runId na hora; o run segue destacado e o status mostra o parcial sem payload", async () => {
  const dir = projeto();
  const t0 = Date.now();
  const r = await control({ FAKE_RUN_MS: "1500" }).start({ project_dir: dir, task: "tarefa A" });
  expect(Date.now() - t0).toBeLessThan(2000);
  if (!r.ok) throw new Error(r.error);
  expect(r.runId).toMatch(/^\d{8}T\d{6}-[0-9a-f]{6}$/);
  expect(r.runDir).toBe(join(dir, ".ai", "runs", r.runId));

  const s = control().status({ run_id: r.runId, project_dir: dir });
  expect(s.state).toBe("running");
  expect(s.usd).toBeCloseTo(0.01, 6);
  expect(s.tokens).toBe(110);
  expect(s.task).toBe("tarefa A");
  const texto = JSON.stringify(s);
  expect(texto).not.toContain("PAYLOAD");
  expect(texto).toContain("ERROR: falhou o teste x");
});

test("Q56.2: o run sobrevive à morte do processo que o lançou; outra instância lê o fim", async () => {
  const dir = projeto();
  const driver = Bun.spawn(
    [process.execPath, join(import.meta.dir, "..", "fixtures", "mcp", "start-and-exit.ts"), dir],
    { stdout: "pipe", env: { ...process.env, FAKE_RUN_MS: "1500" } },
  );
  expect(await driver.exited).toBe(0);
  const r = JSON.parse(await new Response(driver.stdout).text()) as { ok: boolean; runId: string };
  expect(r.ok).toBe(true);
  // o lançador já morreu; o run continua e termina sozinho
  const novo = control();
  expect(novo.status({ run_id: r.runId, project_dir: dir }).state).toBe("running");
  await Bun.sleep(2500);
  const fim = novo.status({ run_id: r.runId, project_dir: dir });
  expect(fim.state).toBe("finished");
  expect(fim.outcome).toBe("completed");
  expect(fim.alive).toBe(false);
}, 15_000);

test("Q56.4: hx_wait volta no timeout com o run rodando e no fim com o desfecho; hx_report só depois do fim", async () => {
  const dir = projeto();
  const ctl = control({ FAKE_RUN_MS: "1800" });
  const r = await ctl.start({ project_dir: dir, task: "espera" });
  if (!r.ok) throw new Error(r.error);
  const ref = { run_id: r.runId, project_dir: dir };

  expect(ctl.report(ref)).toEqual({ finished: false, state: "running" });
  const curto = await ctl.wait(ref, 0.3);
  expect(curto.state).toBe("running");
  const longo = await ctl.wait(ref, 10);
  expect(longo.state).toBe("finished");
  expect(longo.outcome).toBe("completed");
  const rep = ctl.report(ref);
  expect(rep.finished).toBe(true);
  expect((rep.report as { outcome: string }).outcome).toBe("completed");
}, 15_000);

test("Q56.4: hx_interrupt encerra como halted_user; repetir não faz nada", async () => {
  const dir = projeto();
  const ctl = control({ FAKE_RUN_MS: "20000" });
  const r = await ctl.start({ project_dir: dir, task: "longa" });
  if (!r.ok) throw new Error(r.error);
  const ref = { run_id: r.runId, project_dir: dir };

  expect(ctl.interrupt(ref)).toEqual({ signalled: true, state: "running" });
  const fim = await ctl.wait(ref, 5);
  expect(fim.state).toBe("finished");
  expect(fim.outcome).toBe("halted_user");
  expect(ctl.interrupt(ref)).toEqual({ signalled: false, state: "finished" });
}, 15_000);

test("Q56.6: pasta inválida, run que morre antes de começar e tarefa com metacaracteres", async () => {
  const relativa = await control().start({ project_dir: "observatorio", task: "x" });
  expect(relativa).toMatchObject({ ok: false, error: expect.stringContaining("absoluto") });
  const semGit = mkdtempSync(join(tmpdir(), "hx-mcp-semgit-"));
  dirs.push(semGit);
  expect(await control().start({ project_dir: semGit, task: "x" })).toMatchObject({
    ok: false,
    error: expect.stringContaining("repositório git"),
  });

  const dir = projeto();
  const recusado = await control({ FAKE_RUN_EXIT: "3" }).start({ project_dir: dir, task: "x" });
  expect(recusado).toMatchObject({ ok: false, error: expect.stringContaining("exit=3") });
  expect(recusado.ok ? "" : (recusado.log ?? "")).toContain("admissão recusada");
  expect(existsSync(join(dir, ".ai", "runs")) ? readdirSync(join(dir, ".ai", "runs")) : []).toEqual(
    [],
  );

  const perigosa = 'tarefa $(touch pwned) `id` ; rm -rf / && echo "x"';
  const r = await control({ FAKE_RUN_MS: "300" }).start({ project_dir: dir, task: perigosa });
  if (!r.ok) throw new Error(r.error);
  const fim = await control().wait({ run_id: r.runId, project_dir: dir }, 5);
  expect(fim.task).toBe(perigosa);
  expect(existsSync(join(dir, "pwned"))).toBe(false);
}, 15_000);

test("Q56.5: hx_runs acha os runs do projeto e dos worktrees dele, mais novo primeiro", async () => {
  const dir = projeto();
  const wt = `${dir}-feat`;
  dirs.push(wt);
  Bun.spawnSync(["git", "worktree", "add", "-q", wt, "-b", "feat/x"], { cwd: dir });
  const ctl = control({ FAKE_RUN_MS: "200" });
  const a = await ctl.start({ project_dir: dir, task: "no principal" });
  await Bun.sleep(1100); // runId tem resolução de segundo
  const b = await ctl.start({ project_dir: wt, task: "no worktree" });
  if (!a.ok || !b.ok) throw new Error("start falhou");
  await ctl.wait({ run_id: b.runId, project_dir: wt }, 5);

  const lista = ctl.runs({ project_dir: dir });
  expect(lista.map((r) => r.runId)).toEqual([b.runId, a.runId]);
  expect(lista[0]).toMatchObject({ worktree: basename(wt), branch: "feat/x", task: "no worktree" });
  expect(lista[1]).toMatchObject({ worktree: basename(dir), task: "no principal" });
  expect(ctl.runs({ project_dir: dir, include_worktrees: false }).map((r) => r.runId)).toEqual([
    a.runId,
  ]);
}, 15_000);

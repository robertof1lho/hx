// SPEC-0013 Q56: controle assíncrono do hx pelo MCP. O run é um processo destacado (`detached`) que
// sobrevive ao servidor MCP; status, relatório, espera e interrupção leem o disco do run.
// O "run" aqui é test/fixtures/mcp/fake-run.ts (processo real, sem LLM).
import { afterAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { callControlTool } from "../../src/mcp/control-tools.ts";
import { type LaunchSpec, RunControl, defaultCommand, pidOwnsRun } from "../../src/mcp/control.ts";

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
    command: (s: LaunchSpec) => [process.execPath, FAKE, "--run-id", s.runId, s.task],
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

test.skipIf(!existsSync("/proc/self/stat"))(
  "hx_pause / hx_continue / hx_delete_run: congela, mostra paused, retoma e apaga só com force",
  async () => {
    const dir = projeto();
    const home = mkdtempSync(join(tmpdir(), "hx-mcp-home-"));
    dirs.push(home);
    const ctl = new RunControl({
      command: (s: LaunchSpec) => [process.execPath, FAKE, "--run-id", s.runId, s.task],
      env: { ...process.env, FAKE_RUN_MS: "20000" } as Record<string, string>,
      admin: { home, stopWaitMs: 5000 },
    });
    const r = await ctl.start({ project_dir: dir, task: "pausável" });
    if (!r.ok) throw new Error(r.error);
    const args = { run_id: r.runId, project_dir: dir };

    const p = await callControlTool(ctl, "hx_pause", args);
    expect(p).toMatchObject({ ok: true, state: "paused" });
    expect(typeof p.message).toBe("string");
    expect(ctl.status(args)).toMatchObject({ state: "paused", paused: true, alive: true });
    expect(ctl.inspect(args).paused).toBe(true);
    expect(ctl.report(args)).toEqual({ finished: false, state: "paused" });

    const recusa = await callControlTool(ctl, "hx_delete_run", args);
    expect(recusa).toMatchObject({ ok: false });
    expect(String(recusa.message)).toContain("--force");

    expect(await callControlTool(ctl, "hx_continue", args)).toMatchObject({ ok: true });
    expect(ctl.status(args).state).toBe("running");
    const kinds = readFileSync(join(r.runDir, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as { kind: string }).kind);
    expect(kinds).toContain("run_paused");
    expect(kinds).toContain("run_continued");

    const apagado = await callControlTool(ctl, "hx_delete_run", { ...args, force: true });
    expect(apagado).toMatchObject({ ok: true });
    expect(existsSync(r.runDir)).toBe(false);
    expect(ctl.status(args).state).toBe("not_found");
  },
  30_000,
);

test("hx_pause / hx_continue / hx_delete_run nunca lançam: argumento ruim vira mensagem", async () => {
  const ctl = control();
  for (const name of ["hx_pause", "hx_continue", "hx_delete_run"]) {
    const semArgs = await callControlTool(ctl, name, {});
    expect(semArgs.ok).toBe(false);
    expect(String(semArgs.message)).toContain("run_id");
    const invalido = await callControlTool(ctl, name, { run_id: "../x", project_dir: "/tmp" });
    expect(invalido.ok).toBe(false);
  }
});

test("hx_forget_project nunca lança: esquece, apaga só os runs com delete_runs e recusa caminho ruim", async () => {
  const home = mkdtempSync(join(tmpdir(), "hx-mcp-forget-home-"));
  dirs.push(home);
  const ctl = new RunControl({ admin: { home } });
  const semArgs = await callControlTool(ctl, "hx_forget_project", {});
  expect(semArgs.ok).toBe(false);
  expect(String(semArgs.message)).toContain("project_dir");
  const relativo = await callControlTool(ctl, "hx_forget_project", { project_dir: "x" });
  expect(relativo).toMatchObject({ ok: false });
  expect(String(relativo.message)).toContain("absoluto");
  const sumiu = await callControlTool(ctl, "hx_forget_project", {
    project_dir: join(home, "nao-existe"),
    delete_runs: true,
  });
  expect(sumiu.ok).toBe(false);

  const dir = projeto();
  const run = join(dir, ".ai", "runs", "20261008T000000-abcdef");
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "report.json"), "{}");
  const esquecido = await callControlTool(ctl, "hx_forget_project", { project_dir: dir });
  expect(esquecido).toMatchObject({ ok: true });
  expect(Object.keys(esquecido).sort()).toEqual(["message", "ok"]);
  expect(existsSync(run)).toBe(true);
  const apagado = await callControlTool(ctl, "hx_forget_project", {
    project_dir: dir,
    delete_runs: true,
  });
  expect(apagado).toMatchObject({ ok: true });
  expect(existsSync(run)).toBe(false);
  expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("x\n");
});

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
  // Sem `run_named` (o run falso não grava): o nome derivado da tarefa (N3).
  expect(lista[0]).toMatchObject({
    worktree: basename(wt),
    branch: "feat/x",
    name: "no worktree",
    task: "no worktree",
  });
  expect(lista[1]).toMatchObject({ worktree: basename(dir), name: "no principal" });
  expect(ctl.runs({ project_dir: dir, include_worktrees: false }).map((r) => r.runId)).toEqual([
    a.runId,
  ]);
}, 15_000);

test("N3: hx_status e hx_runs trazem o nome do último run_named", () => {
  const dir = projeto();
  const id = "20261014T131652-88b498";
  const runDir = join(dir, ".ai", "runs", id);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    join(runDir, "events.jsonl"),
    [
      { ts: 1, seq: 1, kind: "run_start", task: "Implement the task in .ai/tasks/t73-x.md" },
      { ts: 2, seq: 2, kind: "run_named", name: "t73 x", source: "task-file" },
      { ts: 3, seq: 3, kind: "run_named", name: "Testes visuais", source: "llm" },
      { ts: 4, seq: 4, kind: "run_end", outcome: "completed" },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n"),
  );
  const ctl = control();
  expect(ctl.status({ run_id: id, project_dir: dir }).name).toBe("Testes visuais");
  expect(ctl.runs({ project_dir: dir })[0]).toMatchObject({ runId: id, name: "Testes visuais" });
});

// SPEC-0014 P3 / ADR-0027: hx_start relança o próprio binário; o `.ts` só entra do fonte.
const spec: LaunchSpec = {
  runId: "20261006T000000-abcdef",
  task: "t",
  projectDir: "/p",
  mode: "agentic",
};

test("P3: do binário compilado (Windows), relança process.execPath sem src/cli.ts nem setsid", () => {
  const argv = defaultCommand(spec, {
    execPath: "C:\\Users\\dev\\hx\\hx-windows-x64.exe",
    argv1: "B:\\~BUN\\root\\hx-windows-x64.exe",
    hxRoot: "B:\\~BUN",
    exists: () => true,
  });
  expect(argv).toEqual([
    "C:\\Users\\dev\\hx\\hx-windows-x64.exe",
    "run",
    "--run-id",
    spec.runId,
    "--agentic",
    "t",
  ]);
});

test("P3: do fonte (argv[1] termina em .ts), soma o .env do hx e o src/cli.ts", () => {
  const argv = defaultCommand(spec, {
    execPath: "/usr/bin/bun",
    argv1: "/repo/src/cli.ts",
    hxRoot: "/repo",
    exists: (p) => p === join("/repo", ".env"),
  });
  expect(argv.slice(0, 4)).toEqual([
    "/usr/bin/bun",
    `--env-file=${join("/repo", ".env")}`,
    join("/repo", "src", "cli.ts"),
    "run",
  ]);
  expect(defaultCommand(spec)[0]).toBe(process.execPath);
  expect(defaultCommand(spec)).not.toContain("setsid");
});

test("P3: sem /proc vale o pid do process.json; com /proc, a linha de comando tem de citar o run", () => {
  const semProc = mkdtempSync(join(tmpdir(), "hx-noproc-"));
  dirs.push(semProc);
  expect(pidOwnsRun(4242, spec.runId, semProc)).toBe(true);

  const proc = mkdtempSync(join(tmpdir(), "hx-proc-"));
  dirs.push(proc);
  mkdirSync(join(proc, "self"));
  mkdirSync(join(proc, "4242"));
  writeFileSync(join(proc, "4242", "cmdline"), `bun\0run\0--run-id\0${spec.runId}\0`);
  expect(pidOwnsRun(4242, spec.runId, proc)).toBe(true);
  expect(pidOwnsRun(4242, "20261006T000000-ffffff", proc)).toBe(false);
  expect(pidOwnsRun(9999, spec.runId, proc)).toBe(false);
});

// /proc/<pid>/stat só existe no Linux; no Windows o `detached` é verificado pela CI.
test.skipIf(!existsSync("/proc/self/stat"))(
  "P3: o run sobe destacado pelo próprio spawn (líder da sessão, sem setsid)",
  async () => {
    const dir = projeto();
    const ctl = control({ FAKE_RUN_MS: "1500" });
    const r = await ctl.start({ project_dir: dir, task: "sessão" });
    if (!r.ok) throw new Error(r.error);
    const stat = readFileSync(`/proc/${r.pid}/stat`, "utf8");
    const campos = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    expect(Number(campos[3])).toBe(r.pid); // sid (campo 6 do stat)
    await ctl.wait({ run_id: r.runId, project_dir: dir }, 5);
  },
  15_000,
);

// SPEC-0015 I2: `images` do hx_start (relativas a project_dir) chegam ao run destacado como `--image`.
test("I2: hx_start com images lança o run com --image <caminho absoluto> por imagem", async () => {
  const dir = projeto();
  mkdirSync(join(dir, "shots"));
  writeFileSync(join(dir, "shots", "a.png"), "x");
  writeFileSync(join(dir, "b.png"), "y");
  let argv: string[] = [];
  const ctl = new RunControl({
    command: (s: LaunchSpec) => {
      argv = defaultCommand(s, {
        execPath: "/bin/hx",
        argv1: "/bin/hx",
        hxRoot: "/x",
        exists: () => false,
      });
      return [process.execPath, FAKE, "--run-id", s.runId, s.task];
    },
    env: { ...process.env } as Record<string, string>,
  });
  const r = await callControlTool(ctl, "hx_start", {
    project_dir: dir,
    task: "com imagem",
    images: ["shots/a.png", "b.png"],
  });
  expect(r.ok).toBe(true);
  const at = argv.indexOf("--image");
  expect(argv.slice(at, at + 4)).toEqual([
    "--image",
    join(dir, "shots", "a.png"),
    "--image",
    join(dir, "b.png"),
  ]);
  expect(argv.at(-1)).toBe("com imagem");

  // imagem ausente: recusa sem lançar; tipo errado no argumento: erro de argumento
  expect(await ctl.start({ project_dir: dir, task: "x", images: ["sumiu.png"] })).toMatchObject({
    ok: false,
    error: expect.stringContaining("imagem não encontrada"),
  });
  await expect(
    callControlTool(ctl, "hx_start", { project_dir: dir, task: "x", images: "a.png" }),
  ).rejects.toThrow("images");
}, 15_000);

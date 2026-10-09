// `hx pause` / `hx continue` / `hx runs rm` sobre processos reais: um "run" de shell que escreve um
// contador (ele e um filho) a cada 30 ms. Congelado, nenhum contador anda; continuado, andam de novo.
import { afterAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend } from "../../src/kernel/budget.ts";
import {
  cgroupOf,
  descendantsOf,
  pauseClock,
  procStartOf,
  readPause,
} from "../../src/kernel/pause.ts";
import { scopeArgv } from "../../src/kernel/resources.ts";
import {
  continueRun,
  deleteRun,
  pauseRun,
  runLiveness,
  safeRunDir,
} from "../../src/observability/run-admin.ts";
import { readRunIndex, runIndexPath } from "../../src/observability/run-index.ts";
import { esperar } from "../proc-util.ts";

const LINUX = existsSync("/proc/self/stat");
const tmp = (p: string): string => mkdtempSync(join(tmpdir(), p));
const cleanups: (() => void)[] = [];
afterAll(() => {
  for (const c of cleanups) {
    try {
      c();
    } catch {
      // já terminou
    }
  }
});

interface Fake {
  pid: number;
  runDir: string;
  work: string;
  home: string;
  go(): void;
  count(): { p: number; c: number };
}

/** Projeto com um run "vivo": `process.json` aponta para um processo real que conta. */
function fakeRun(opts: { detached?: boolean; withProcStart?: boolean } = {}): Fake {
  const project = tmp("hx-admin-proj-");
  const home = tmp("hx-admin-home-");
  const runId = `20261008T120000-${Math.random().toString(16).slice(2, 8)}`;
  const runDir = join(project, ".ai", "runs", runId);
  const work = join(project, "work");
  mkdirSync(runDir, { recursive: true });
  mkdirSync(work);
  const script = `while [ ! -f "${work}/go" ]; do sleep 0.02; done; (i=0; while :; do i=$((i+1)); echo $i > "${work}/c"; sleep 0.03; done) & i=0; while :; do i=$((i+1)); echo $i > "${work}/p"; sleep 0.03; done`;
  const proc = Bun.spawn(["sh", "-c", script, runId], {
    detached: opts.detached ?? false,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  const pid = proc.pid;
  cleanups.push(() => {
    for (const p of [...descendantsOf(pid), pid]) {
      try {
        process.kill(p, "SIGCONT");
        process.kill(p, "SIGKILL");
      } catch {
        // já saiu
      }
    }
  });
  writeFileSync(
    join(runDir, "events.jsonl"),
    `${JSON.stringify({ ts: Date.now() / 1000, runId, seq: 1, kind: "agentic_run_start", task: "t" })}\n`,
  );
  const procStart = opts.withProcStart === false ? undefined : procStartOf(pid);
  writeFileSync(
    join(runDir, "process.json"),
    JSON.stringify({ pid, ...(procStart ? { procStart } : {}) }),
  );
  return {
    pid,
    runDir,
    work,
    home,
    go: () => writeFileSync(join(work, "go"), ""),
    count: () => {
      const n = (f: string) => Number(readFileSync(join(work, f), "utf8").trim() || 0);
      return { p: n("p"), c: n("c") };
    },
  };
}

async function started(f: Fake): Promise<void> {
  f.go();
  expect(await esperar(() => existsSync(join(f.work, "p")) && existsSync(join(f.work, "c")))).toBe(
    true,
  );
}

async function assertFrozen(f: Fake): Promise<void> {
  await Bun.sleep(150); // o que estava em voo assenta
  const a = f.count();
  await Bun.sleep(400);
  expect(f.count()).toEqual(a);
}

async function assertMoving(f: Fake): Promise<void> {
  const a = f.count();
  expect(
    await esperar(() => {
      const b = f.count();
      return b.p > a.p && b.c > a.c;
    }, 3000),
  ).toBe(true);
}

function kinds(runDir: string): string[] {
  return readFileSync(join(runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => (JSON.parse(l) as { kind: string }).kind);
}

test.skipIf(!LINUX)(
  "sinais, run líder do próprio grupo: pausa congela a árvore, continua retoma, eventos e tempo pausado",
  async () => {
    const f = fakeRun({ detached: true });
    await started(f);
    const spend = new Spend();
    spend.setPauseClock(pauseClock(f.runDir));
    const t0 = Date.now();

    const p = pauseRun(f.runDir, { home: f.home });
    expect(p.ok).toBe(true);
    expect(p.method).toBe("signals");
    expect(runLiveness(f.runDir).state).toBe("paused");
    expect(readPause(f.runDir).target).toStartWith(`pgid:${f.pid};`);
    await assertFrozen(f);
    expect(pauseRun(f.runDir, { home: f.home }).message).toContain("já está pausado");

    const c = continueRun(f.runDir, { home: f.home });
    expect(c.ok).toBe(true);
    await assertMoving(f);
    expect(runLiveness(f.runDir).state).toBe("running");
    expect(kinds(f.runDir)).toEqual(["agentic_run_start", "run_paused", "run_continued"]);
    const seqs = readFileSync(join(f.runDir, "events.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as { seq: number }).seq);
    expect(seqs).toEqual([1, 2, 3]);
    // o tempo pausado (~550 ms) saiu do tempo de parede do run
    const wall = (Date.now() - t0) / 1000;
    expect(spend.pausedMs()).toBeGreaterThan(450);
    expect(spend.elapsedSeconds).toBeLessThan(wall - 0.45);
    expect(continueRun(f.runDir, { home: f.home }).message).toContain("não está pausado");
  },
  15_000,
);

test.skipIf(!LINUX)(
  "sinais, run no grupo do terminal: para só a árvore do run, nunca o grupo alheio",
  async () => {
    const f = fakeRun({ detached: false });
    await started(f);
    const p = pauseRun(f.runDir, { home: f.home });
    expect(p.ok).toBe(true);
    const target = readPause(f.runDir).target ?? "";
    expect(target).toStartWith("pids:");
    expect(target).not.toContain("pgid");
    await assertFrozen(f);
    expect(continueRun(f.runDir, { home: f.home }).ok).toBe(true);
    await assertMoving(f);
  },
  15_000,
);

/** Por que o caminho do systemd não roda aqui (null = roda). */
function systemdSkip(): string | null {
  if (!LINUX) return "sem Linux";
  if (Bun.which("busctl") === null || Bun.which("systemctl") === null)
    return "busctl/systemctl ausente";
  const r = Bun.spawnSync(["systemctl", "--user", "is-system-running"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const state = r.stdout.toString().trim();
  if (state !== "running" && state !== "degraded")
    return `systemd --user indisponível (${state || "sem resposta"})`;
  return null;
}
const SYSTEMD_SKIP = systemdSkip();
if (SYSTEMD_SKIP) console.warn(`[run-admin.test] freezer do cgroup não testado: ${SYSTEMD_SKIP}`);

test.skipIf(SYSTEMD_SKIP !== null)(
  "freezer: run no próprio scope hx-run-<pid>-*.scope é congelado pelo systemd e descongelado",
  async () => {
    const f = fakeRun({ detached: true });
    const unit = `hx-run-${f.pid}-${Math.random().toString(16).slice(2, 10)}.scope`;
    const r = Bun.spawnSync(
      scopeArgv(unit, f.pid, { memoryMaxBytes: 0, cpuQuotaPerSecUsec: 0, tasksMax: 0 }, "hx test"),
      {
        stdout: "ignore",
        stderr: "pipe",
      },
    );
    expect(r.exitCode).toBe(0);
    cleanups.push(() => {
      Bun.spawnSync(["systemctl", "--user", "thaw", unit]);
      Bun.spawnSync(["systemctl", "--user", "stop", unit]);
    });
    expect(await esperar(() => cgroupOf(f.pid)?.endsWith(`/${unit}`) === true)).toBe(true);
    writeFileSync(
      join(f.runDir, "process.json"),
      JSON.stringify({ pid: f.pid, procStart: procStartOf(f.pid), unit }),
    );
    await started(f); // o filho nasce depois, já dentro do scope

    const p = pauseRun(f.runDir, { home: f.home });
    expect(p.ok).toBe(true);
    expect(p.method).toBe("freezer");
    expect(readPause(f.runDir).target).toBe(unit);
    await assertFrozen(f);
    expect(continueRun(f.runDir, { home: f.home }).ok).toBe(true);
    await assertMoving(f);
  },
  15_000,
);

test.skipIf(!LINUX)(
  "pid reciclado (starttime diferente) não é o run: não pausa ninguém",
  async () => {
    const f = fakeRun({ detached: true });
    writeFileSync(join(f.runDir, "process.json"), JSON.stringify({ pid: f.pid, procStart: "1" }));
    const p = pauseRun(f.runDir, { home: f.home });
    expect(p.ok).toBe(false);
    expect(runLiveness(f.runDir).state).toBe("stopped");
  },
);

test.skipIf(!LINUX)(
  "apagar: recusa run vivo e pausado sem --force; com --force interrompe e apaga só a pasta do run",
  async () => {
    const f = fakeRun({ detached: true });
    await started(f);
    const vizinho = join(f.runDir, "..", "outro-run");
    mkdirSync(vizinho);
    writeFileSync(join(vizinho, "events.jsonl"), "");
    // registro central com o início do run
    mkdirSync(join(f.home, "runs"), { recursive: true });
    const runId = f.runDir.split("/").pop() as string;
    writeFileSync(
      runIndexPath(f.home),
      `${JSON.stringify({ v: 1, event: "start", runId, projectRoot: "/p", runDir: f.runDir, mode: "agentic", task: "t", startedAt: "2026-10-08T12:00:00Z" })}\n`,
    );
    expect(readRunIndex(f.home).map((r) => r.runId)).toEqual([runId]);

    const vivo = await deleteRun(f.runDir, {}, { home: f.home });
    expect(vivo.ok).toBe(false);
    expect(vivo.message).toContain("--force");
    expect(pauseRun(f.runDir, { home: f.home }).ok).toBe(true);
    const pausado = await deleteRun(f.runDir, {}, { home: f.home });
    expect(pausado.ok).toBe(false);
    expect(pausado.state).toBe("paused");
    expect(existsSync(f.runDir)).toBe(true);

    const forcado = await deleteRun(f.runDir, { force: true }, { home: f.home, stopWaitMs: 3000 });
    expect(forcado.ok).toBe(true);
    expect(existsSync(f.runDir)).toBe(false);
    expect(existsSync(vizinho)).toBe(true);
    expect(existsSync(join(f.runDir, ".."))).toBe(true);
    const linhas = readFileSync(runIndexPath(f.home), "utf8").trim().split("\n");
    expect(JSON.parse(linhas.at(-1) as string)).toMatchObject({ event: "deleted", runId });
    expect(readRunIndex(f.home)).toEqual([]);
  },
  20_000,
);

test("apagar: run terminado sai sem --force; caminho que não é .ai/runs/<id> é recusado", async () => {
  const project = tmp("hx-admin-del-");
  const home = tmp("hx-admin-del-home-");
  const runDir = join(project, ".ai", "runs", "20261008T000000-aaaaaa");
  mkdirSync(join(runDir, "snapshot"), { recursive: true });
  writeFileSync(join(runDir, "report.json"), JSON.stringify({ outcome: "completed" }));
  writeFileSync(join(runDir, "snapshot", "HEAD"), "x");
  const r = await deleteRun(runDir, {}, { home });
  expect(r.ok).toBe(true);
  expect(existsSync(runDir)).toBe(false);
  expect(readdirSync(join(project, ".ai", "runs"))).toEqual([]);

  const fora = join(project, "src");
  mkdirSync(fora);
  expect((await deleteRun(fora, { force: true }, { home })).ok).toBe(false);
  expect(existsSync(fora)).toBe(true);
  // link simbólico com cara de run aponta para fora: recusado, o alvo fica
  const alvo = tmp("hx-admin-alvo-");
  writeFileSync(join(alvo, "precioso"), "x");
  const link = join(project, ".ai", "runs", "20261008T000000-bbbbbb");
  symlinkSync(alvo, link);
  expect(safeRunDir(link)).toBeNull();
  expect((await deleteRun(link, { force: true }, { home })).ok).toBe(false);
  expect(existsSync(join(alvo, "precioso"))).toBe(true);
});

test("run sem process.json com atividade recente: recusa sem --force (pode estar vivo)", async () => {
  const project = tmp("hx-admin-old-");
  const runDir = join(project, ".ai", "runs", "20261008T000000-cccccc");
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    join(runDir, "events.jsonl"),
    `${JSON.stringify({ ts: Date.now() / 1000, seq: 1, kind: "run_start" })}\n`,
  );
  const r = await deleteRun(runDir, {}, { home: tmp("hx-admin-old-home-") });
  expect(r.ok).toBe(false);
  expect(existsSync(runDir)).toBe(true);
  expect(pauseRun(runDir, { home: project }).ok).toBe(false);
});

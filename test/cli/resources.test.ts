// SPEC-0013 Q48 pela CLI: admissão (Q48.1), trava de um run por máquina (Q48.2) e doctor (Q48.5).
import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");
const BUN = process.execPath;

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-q48-cli-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(join(d, ".ai", "agents", "main.md"), "---\nname: main\ndescription: d\n---\np\n");
  writeFileSync(
    join(d, "config.toml"),
    '[models]\nmain = "m"\n[operations]\nbackend = "local"\n[validation]\n[[validation.gates]]\nname = "ok"\ncmd = "true"\n',
  );
  return d;
}

/** /proc falso só com meminfo/loadavg (`HX_PROC_ROOT`). */
function procFalso(availKb: number): string {
  const d = mkdtempSync(join(tmpdir(), "hx-q48-proc-"));
  writeFileSync(join(d, "meminfo"), `MemTotal: 16000000 kB\nMemAvailable:   ${availKb} kB\n`);
  writeFileSync(join(d, "loadavg"), "0.10 0.10 0.10 1/1 1\n");
  return d;
}

// Fora da trava da suíte (preload) e de um run governado que esteja rodando esta suíte.
function env(extra: Record<string, string>): Record<string, string | undefined> {
  const e: Record<string, string | undefined> = { ...process.env, ...extra };
  e.HX_ALLOW_PARALLEL = extra.HX_ALLOW_PARALLEL;
  e.HX_RUN_TOKEN = undefined;
  return e;
}

async function hx(args: string[], extra: Record<string, string>) {
  const proc = Bun.spawn([BUN, "run", CLI, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: env(extra),
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, code };
}

test("Q48.1: pouca memória recusa o check (75); doctor, wiki e version seguem", async () => {
  const dir = projeto();
  const xdg = mkdtempSync(join(tmpdir(), "hx-q48-xdg-"));
  const low = { HX_PROC_ROOT: procFalso(10_240), XDG_RUNTIME_DIR: xdg };
  const check = await hx(["check", "--root", dir], low);
  expect(check.code).toBe(75);
  expect(check.stderr).toContain("só 10 MB de memória disponível");
  expect(check.stdout).not.toContain("ok=ok"); // nenhum portão rodou

  expect((await hx(["version", "--root", dir], low)).code).toBe(0);
  const doctor = await hx(["doctor", "--json", "--root", dir], low);
  // SPEC-0014 R2: o doctor pode reprovar a prontidão (proxy, modelo); a admissão não o recusa.
  expect(doctor.code).not.toBe(75);
  expect(JSON.parse(doctor.stdout).recursos.availableMb).toBe(10);
  const wikiLow = await hx(["wiki", "lint", "--root", dir], low);
  const wikiNormal = await hx(["wiki", "lint", "--root", dir], { XDG_RUNTIME_DIR: xdg });
  expect(wikiLow.code).toBe(wikiNormal.code);
  expect(wikiLow.stderr).not.toContain("memória disponível");
}, 30_000);

test("Q48.1/Q48.5: hx run recusado antes do LLM grava report.json com halted_resources e o teto", async () => {
  const dir = projeto();
  const xdg = mkdtempSync(join(tmpdir(), "hx-q48-xdg-"));
  const run = await hx(["run", "faça x", "--root", dir, "--no-review"], {
    HX_PROC_ROOT: procFalso(10_240),
    XDG_RUNTIME_DIR: xdg,
  });
  expect(run.code).toBe(75);
  const runs = join(dir, ".ai", "runs");
  const [id] = readdirSync(runs);
  const report = JSON.parse(readFileSync(join(runs, String(id), "report.json"), "utf8"));
  expect(report.outcome).toBe("halted_resources");
  expect(report.failureClass).toBe("env");
  expect(report.spend.llmCalls).toBe(0);
  expect(typeof report.resources.cgroup).toBe("boolean");
  const events = readFileSync(join(runs, String(id), "events.jsonl"), "utf8");
  expect(events).toContain('"kind":"resources_refused"');
  expect(events).not.toContain('"kind":"llm_call"');
}, 30_000);

test("Q48.2: com outro run vivo o check sai 75; HX_ALLOW_PARALLEL=1 permite; a trava é liberada", async () => {
  const dir = projeto();
  const xdg = mkdtempSync(join(tmpdir(), "hx-q48-xdg-"));
  const lock = join(xdg, "hx-run.lock");
  // O próprio processo do teste faz o papel do run em andamento (pid vivo).
  writeFileSync(
    lock,
    JSON.stringify({
      pid: process.pid,
      token: "outro",
      command: "run",
      root: "/x",
      startedAt: "t",
    }),
  );
  const refused = await hx(["check", "--root", dir], { XDG_RUNTIME_DIR: xdg });
  expect(refused.code).toBe(75);
  expect(refused.stderr).toContain(`já há um run pesado nesta máquina (pid ${process.pid}`);

  const parallel = await hx(["check", "--root", dir], {
    XDG_RUNTIME_DIR: xdg,
    HX_ALLOW_PARALLEL: "1",
  });
  expect(parallel.code).toBe(0);
  expect(parallel.stdout).toContain("ok=ok");

  // Sem disputa: toma a trava e a devolve ao sair.
  const xdg2 = mkdtempSync(join(tmpdir(), "hx-q48-xdg-"));
  const alone = await hx(["check", "--root", dir], { XDG_RUNTIME_DIR: xdg2 });
  expect(alone.code).toBe(0);
  expect(existsSync(join(xdg2, "hx-run.lock"))).toBe(false);
}, 30_000);

test("Q48.5: doctor mostra o teto efetivo e o cgroup (texto e --json)", async () => {
  const dir = projeto();
  writeFileSync(
    join(dir, "config.toml"),
    `${'[models]\nmain = "m"\n[operations]\nbackend = "local"\n'}[resources]\nmax_memory_mb = 3000\ncpu_quota_pct = 200\nmax_tasks = 512\n`,
  );
  const json = await hx(["doctor", "--json", "--root", dir], {});
  const r = JSON.parse(json.stdout).recursos;
  expect(r).toMatchObject({ maxMemoryMb: 3000, cpuQuotaPct: 200, maxTasks: 512, swapMaxMb: 0 });
  expect(typeof r.cgroup).toBe("boolean");
  expect(r.cgroup ? r.reason : typeof r.reason).toBe(r.cgroup ? null : "string");
  const text = await hx(["doctor", "--root", dir], {});
  expect(text.stdout).toContain("recursos:  teto 3000 MB (sem swap) · CPU 200% · tarefas 512");
  expect(text.stdout).toMatch(/cgroup: (disponível \(systemd --user\)|indisponível — )/);
}, 30_000);

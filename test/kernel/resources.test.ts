// SPEC-0013 Q48: admissão, trava de um run por máquina e teto por cgroup.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CHILD_OOM_SCORE_ADJ,
  EXIT_RESOURCES,
  type OomAdjFile,
  RUN_TOKEN_ENV,
  type ResourcesConfig,
  acquireRunLock,
  admit,
  cgroupProbe,
  defaultResources,
  enterScope,
  govern,
  readPressure,
  resourcesFromToml,
  scopeArgv,
  scopeCaps,
  selfOomAdj,
  spawnAsOomVictim,
} from "../../src/kernel/resources.ts";
import { LocalOperations } from "../../src/operations/local.ts";

const MACHINE = { totalMb: 16_000, cpus: 12 };
const CFG: ResourcesConfig = { ...defaultResources(MACHINE) };

const fakeProc =
  (files: Record<string, string>) =>
  (name: string): string | null =>
    files[name] ?? null;

const meminfo = (availKb: number) =>
  `MemTotal:       16000000 kB\nMemFree:          100000 kB\nMemAvailable:   ${availKb} kB\n`;

describe("Q48 config", () => {
  test("padrões derivados da máquina: 40% RAM, metade das CPUs, 10% livre, load desligado (A24)", () => {
    expect(defaultResources(MACHINE)).toEqual({
      maxMemoryMb: 6400,
      cpuQuotaPct: 600,
      maxTasks: 4096,
      minAvailableMb: 1600,
      maxLoad: 0,
      allowParallel: false,
    });
  });

  test("[resources] do TOML sobrepõe; valor inválido falha com a chave", () => {
    const cfg = resourcesFromToml({ max_memory_mb: 2048, allow_parallel: true }, MACHINE);
    expect(cfg.maxMemoryMb).toBe(2048);
    expect(cfg.allowParallel).toBe(true);
    expect(cfg.cpuQuotaPct).toBe(600);
    expect(() => resourcesFromToml({ max_load: -1 }, MACHINE)).toThrow("max_load");
    expect(() => resourcesFromToml({ allow_parallel: "sim" }, MACHINE)).toThrow("allow_parallel");
  });
});

describe("Q48.1 admissão", () => {
  test("lê MemAvailable e o load de /proc", () => {
    const p = readPressure(
      fakeProc({ meminfo: meminfo(2_048_000), loadavg: "3.50 1.0 0.5 1/1 1\n" }),
    );
    expect(p).toEqual({ availableMb: 2000, load1: 3.5 });
  });

  test("memória abaixo do mínimo recusa com mensagem acionável", () => {
    const a = admit(CFG, { availableMb: 300, load1: 1 });
    expect(a.ok).toBe(false);
    if (!a.ok) {
      expect(a.reason).toBe("memory");
      expect(a.message).toContain("300 MB");
      expect(a.message).toContain("min_available_mb");
    }
  });

  test("load acima do máximo recusa; dentro dos limites admite", () => {
    const withLoad = { ...CFG, maxLoad: 24 };
    const a = admit(withLoad, { availableMb: 8000, load1: 30 });
    expect(a.ok ? null : a.reason).toBe("load");
    expect(admit(withLoad, { availableMb: 8000, load1: 2 }).ok).toBe(true);
    expect(admit(CFG, { availableMb: 8000, load1: 30 }).ok).toBe(true); // padrão: load desligado
  });

  test("sem /proc/meminfo (macOS) a admissão por memória não se aplica; 0 desliga", () => {
    expect(admit(CFG, { availableMb: null, load1: 1 }).ok).toBe(true);
    expect(admit({ ...CFG, minAvailableMb: 0, maxLoad: 0 }, { availableMb: 1, load1: 99 }).ok).toBe(
      true,
    );
  });
});

describe("Q48.2 um run pesado por máquina", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "hx-q48-lock-"));
  const info = { command: "run", root: "/proj" };

  test("o 2º é recusado enquanto o 1º vive; liberar devolve a trava", () => {
    const path = join(dir(), "hx-run.lock");
    const first = acquireRunLock(path, info, { pid: 111, alive: () => true });
    expect(first.ok).toBe(true);
    const second = acquireRunLock(path, info, { pid: 222, alive: () => true });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.message).toContain("pid 111");
      expect(second.message).toContain("HX_ALLOW_PARALLEL=1");
    }
    if (first.ok) first.lock.release();
    expect(existsSync(path)).toBe(false);
    expect(acquireRunLock(path, info, { pid: 222, alive: () => true }).ok).toBe(true);
  });

  test("trava de dono morto (OOM, SIGKILL) é tomada", () => {
    const path = join(dir(), "hx-run.lock");
    writeFileSync(path, JSON.stringify({ pid: 999_999, token: "velho" }));
    const got = acquireRunLock(path, info, { pid: 333, alive: () => false });
    expect(got.ok).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8")).pid).toBe(333);
  });

  const noScope = { platform: "darwin" as const, pid: 1 };

  test("govern: o 2º sai com 75; HX_ALLOW_PARALLEL=1 permite; filho (token herdado) não disputa", () => {
    const lockPath = join(dir(), "hx-run.lock");
    const envA: Record<string, string | undefined> = {};
    const a = govern(CFG, "run", "/proj", { ...noScope, env: envA, lockPath, alive: () => true });
    expect(a.ok).toBe(true);
    expect(envA[RUN_TOKEN_ENV]).toBeTruthy();

    const b = govern(CFG, "run", "/proj", {
      ...noScope,
      pid: 2,
      env: {},
      lockPath,
      alive: () => true,
    });
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.exitCode).toBe(EXIT_RESOURCES);
    expect(EXIT_RESOURCES).toBe(75);

    const parallel = govern(CFG, "check", "/proj", {
      ...noScope,
      pid: 3,
      env: { HX_ALLOW_PARALLEL: "1" },
      lockPath,
      alive: () => true,
    });
    expect(parallel.ok).toBe(true);
    const byConfig = govern({ ...CFG, allowParallel: true }, "check", "/proj", {
      ...noScope,
      pid: 4,
      env: {},
      lockPath,
      alive: () => true,
    });
    expect(byConfig.ok).toBe(true);

    const child = govern(CFG, "check", "/proj", {
      ...noScope,
      pid: 5,
      env: { [RUN_TOKEN_ENV]: envA[RUN_TOKEN_ENV] },
      lockPath,
      alive: () => true,
    });
    expect(child.ok).toBe(true);
    if (child.ok) expect(child.guard.report.nested).toBe(true);
    if (a.ok) a.release();
  });
});

describe("Q48.3 scope do systemd --user", () => {
  test("argv do busctl: move o pid e aplica os tetos, com swap zerado e sem MemoryHigh (A20)", () => {
    const argv = scopeArgv(
      "hx-run-1-ab.scope",
      42,
      scopeCaps({ ...CFG, maxMemoryMb: 1000 }),
      "hx run",
    );
    expect(argv.slice(0, 8)).toEqual([
      "busctl",
      "--user",
      "call",
      "org.freedesktop.systemd1",
      "/org/freedesktop/systemd1",
      "org.freedesktop.systemd1.Manager",
      "StartTransientUnit",
      "ssa(sv)a(sa(sv))",
    ]);
    expect(argv.slice(8)).toEqual([
      "hx-run-1-ab.scope",
      "fail",
      "7",
      ...["PIDs", "au", "1", "42"],
      ...["MemoryMax", "t", String(1000 * 1024 * 1024)],
      ...["MemorySwapMax", "t", "0"],
      ...["OOMPolicy", "s", "continue"],
      ...["CPUQuotaPerSecUSec", "t", "6000000"],
      ...["TasksMax", "t", "4096"],
      ...["Description", "s", "hx run"],
      "0",
    ]);
  });

  test("teto desligado sai do argv", () => {
    const argv = scopeArgv("u.scope", 1, scopeCaps({ ...CFG, maxMemoryMb: 0, maxTasks: 0 }), "d");
    expect(argv).not.toContain("MemoryMax");
    expect(argv).not.toContain("TasksMax");
    expect(argv).toContain("CPUQuotaPerSecUSec");
  });

  test("sem cgroup o motivo é explícito: macOS, sem busctl, barramento fora, tetos desligados", () => {
    expect(enterScope(CFG, "d", { platform: "darwin" })).toEqual({
      cgroup: false,
      reason: "sem cgroup em darwin",
    });
    expect(enterScope(CFG, "d", { platform: "linux", which: () => null })).toEqual({
      cgroup: false,
      reason: "busctl (systemd) ausente",
    });
    const down = enterScope(CFG, "d", {
      platform: "linux",
      which: () => "/usr/bin/busctl",
      spawnSync: () => ({ exitCode: 1, stderr: "Failed to connect to bus: No medium found\n" }),
    });
    expect(down).toEqual({
      cgroup: false,
      reason: "systemd --user indisponível: Failed to connect to bus: No medium found",
    });
    const off = { ...CFG, maxMemoryMb: 0, cpuQuotaPct: 0, maxTasks: 0 };
    expect(enterScope(off, "d", { platform: "linux" })).toEqual({
      cgroup: false,
      reason: "tetos desligados em [resources]",
    });
  });

  // Simula o systemd: o scope aparece no /proc/self/cgroup na 3ª leitura, com os arquivos
  // dos controladores pedidos (ou sem os que `drop` lista).
  function simulated(drop: string[] = []) {
    const sysRoot = mkdtempSync(join(tmpdir(), "hx-q48-cg-"));
    let unit = "";
    let calls = 0;
    const s = enterScope(CFG, "d", {
      platform: "linux",
      pid: 77,
      sysRoot,
      which: () => "/usr/bin/busctl",
      spawnSync: (argv) => {
        unit = argv[8] ?? "";
        const dir = join(sysRoot, "app.slice", unit);
        mkdirSync(dir, { recursive: true });
        for (const f of ["memory.max", "cpu.max", "pids.max"]) {
          if (!drop.includes(f)) writeFileSync(join(dir, f), "max\n");
        }
        return { exitCode: 0, stderr: "" };
      },
      read: (name) => {
        if (name !== "self/cgroup") return null;
        calls += 1;
        return calls < 3 ? "0::/app.slice/x.scope\n" : `0::/app.slice/${unit}\n`;
      },
      waitMs: 1000,
    });
    return { s, unit };
  }

  test("scope criado: espera o processo entrar e devolve o caminho", () => {
    const { s, unit } = simulated();
    expect(unit).toMatch(/^hx-run-77-[0-9a-f]{8}\.scope$/);
    expect(s).toEqual({ cgroup: true, unit, path: `/app.slice/${unit}` });
  });

  test("scope sem controlador delegado não conta como teto", () => {
    expect(simulated(["memory.max", "pids.max"]).s).toEqual({
      cgroup: false,
      reason: "controladores não delegados ao systemd --user: memory, pids",
    });
  });
});

// Integração real (padrão Q05.3): pulada sem systemd --user funcional (macOS, CI sem sessão).
const probe = cgroupProbe();
const FIXTURE = join(import.meta.dir, "fixtures", "resources-scope.ts");

async function fixture(args: string[]): Promise<Record<string, unknown>> {
  const proc = Bun.spawn([process.execPath, FIXTURE, ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  await proc.exited;
  const last = out.trim().split("\n").pop() ?? "";
  try {
    return JSON.parse(last) as Record<string, unknown>;
  } catch {
    throw new Error(`fixture sem JSON: ${out}\n${err}`);
  }
}

describe.skipIf(probe !== null)("Q48.3/Q48.4 integração com systemd --user", () => {
  test("Q48.3: ferramenta roda dentro do scope com os 4 tetos", async () => {
    const r = await fixture(["caps"]);
    expect(r.cgroup).toBe(true);
    expect(String(r.toolCgroup)).toMatch(/\/hx-run-[^/]+\.scope$/);
    expect(r.memoryMax).toBe(String(512 * 1024 * 1024));
    expect(r.memoryHigh).toBe("max");
    expect(r.swapMax).toBe("0");
    expect(r.cpuMax).toBe("100000 100000");
    expect(r.pidsMax).toBe("256");
  });

  test("Q48.4: estouro de memória no scope é visto como OOM do cgroup", async () => {
    const r = await fixture(["oom"]);
    expect(r.cgroup).toBe(true);
    expect(r.exitCode).not.toBe(0);
    expect(r.oomKilled).toBe(true);
    // O hx sobreviveu e não é a vítima preferida: a ferramenta nasce com 1000, o hx fica abaixo.
    expect(r.childAdj).toBe(CHILD_OOM_SCORE_ADJ);
    expect(Number(r.hxAdj)).toBeLessThan(CHILD_OOM_SCORE_ADJ);
  }, 30_000);
});

// Q48 (emenda OOM): o hx é má vítima do OOM do scope; as ferramentas, boas.
describe("spawnAsOomVictim", () => {
  const fakeAdj = (start: number | null, writable = true) => {
    const writes: number[] = [];
    let cur = start;
    const file: OomAdjFile = {
      read: () => cur,
      write: (v) => {
        if (!writable) return false;
        writes.push(v);
        cur = v;
        return true;
      },
    };
    return { file, writes, now: () => cur };
  };

  test("sobe para 1000 durante o spawn e volta à base", () => {
    const f = fakeAdj(200);
    const seen = spawnAsOomVictim(() => f.now(), f.file);
    expect(seen).toBe(CHILD_OOM_SCORE_ADJ);
    expect(f.now()).toBe(200);
    expect(f.writes).toEqual([1000, 200]);
  });

  test("volta à base mesmo quando o spawn lança", () => {
    const f = fakeAdj(0);
    expect(() =>
      spawnAsOomVictim(() => {
        throw new Error("spawn falhou");
      }, f.file),
    ).toThrow("spawn falhou");
    expect(f.now()).toBe(0);
  });

  test("sem /proc ou sem escrita: spawn sem preferência", () => {
    const none = fakeAdj(null);
    expect(spawnAsOomVictim(() => "ok", none.file)).toBe("ok");
    expect(none.writes).toEqual([]);
    const ro = fakeAdj(200, false);
    expect(spawnAsOomVictim(() => ro.now(), ro.file)).toBe(200);
  });

  test.skipIf(process.platform !== "linux")(
    "Linux real: a ferramenta do LocalOperations nasce com 1000 e o hx não muda",
    async () => {
      const before = selfOomAdj.read();
      const r = await new LocalOperations(tmpdir()).run("cat /proc/self/oom_score_adj", 10);
      expect(r.exitCode).toBe(0);
      expect(Number(r.stdout.trim())).toBe(CHILD_OOM_SCORE_ADJ);
      expect(selfOomAdj.read()).toBe(before);
    },
  );
});

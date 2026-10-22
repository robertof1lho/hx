// SPEC-0013 Q48: governança de memória e CPU dos comandos pesados (run, resume, check, eval).
// Três camadas determinísticas, sem LLM:
//  1. Admissão: `MemAvailable` (/proc/meminfo) e load de 1 min abaixo/acima do limite recusam
//     o run antes de qualquer chamada de modelo (`halted_resources`, classe `env`).
//  2. Um run pesado por máquina: arquivo de trava com pid e token; o 2º sai com 75.
//  3. Teto duro por cgroup: o próprio processo do hx entra num scope transitório do
//     `systemd --user` (MemoryMax/MemorySwapMax/CPUQuota/TasksMax); ferramentas,
//     jail, portões e `bun test` são filhos e herdam o mesmo teto, somado por run.
// Sem cgroup (macOS, sem barramento do usuário) o run segue com `resources_unbounded`, nunca
// em silêncio. O ai-jail 1.21 só limita NPROC/NOFILE/CORE (medido, A19): não é teto de memória.
import {
  existsSync,
  linkSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, loadavg, tmpdir, totalmem } from "node:os";
import { join } from "node:path";

/** Saída de um comando pesado recusado por recurso (EX_TEMPFAIL: tente de novo depois). */
export const EXIT_RESOURCES = 75;

/** `[resources]` efetivo. 0 desliga o limite correspondente. */
export interface ResourcesConfig {
  maxMemoryMb: number;
  cpuQuotaPct: number;
  maxTasks: number;
  minAvailableMb: number;
  maxLoad: number;
  allowParallel: boolean;
}

export interface MachineInfo {
  totalMb: number;
  cpus: number;
}

export function machineInfo(): MachineInfo {
  return { totalMb: Math.floor(totalmem() / 1024 / 1024), cpus: availableParallelism() };
}

/**
 * Padrões derivados da máquina: 40% da RAM, metade das CPUs, admissão com 10% livre. O load
 * fica desligado por padrão (A24): no runner macOS do CI o load de 1 min era 19,7 em 5 CPUs com
 * a máquina saudável, e a CPU do run já tem teto no `CPUQuota`.
 */
export function defaultResources(m: MachineInfo = machineInfo()): ResourcesConfig {
  return {
    maxMemoryMb: Math.floor(m.totalMb * 0.4),
    cpuQuotaPct: Math.max(100, m.cpus * 50),
    maxTasks: 4096,
    minAvailableMb: Math.floor(m.totalMb * 0.1),
    maxLoad: 0,
    allowParallel: false,
  };
}

function nonNegative(v: unknown, fallback: number, key: string): number {
  if (v === undefined) return fallback;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
    throw new Error(`[resources].${key} deve ser um número ≥ 0 (0 desliga), recebido ${String(v)}`);
  }
  return v;
}

export function resourcesFromToml(
  raw: Record<string, unknown>,
  m: MachineInfo = machineInfo(),
): ResourcesConfig {
  const d = defaultResources(m);
  const allow = raw.allow_parallel;
  if (allow !== undefined && typeof allow !== "boolean") {
    throw new Error("[resources].allow_parallel deve ser booleano");
  }
  return {
    maxMemoryMb: nonNegative(raw.max_memory_mb, d.maxMemoryMb, "max_memory_mb"),
    cpuQuotaPct: nonNegative(raw.cpu_quota_pct, d.cpuQuotaPct, "cpu_quota_pct"),
    maxTasks: nonNegative(raw.max_tasks, d.maxTasks, "max_tasks"),
    minAvailableMb: nonNegative(raw.min_available_mb, d.minAvailableMb, "min_available_mb"),
    maxLoad: nonNegative(raw.max_load, d.maxLoad, "max_load"),
    allowParallel: allow ?? d.allowParallel,
  };
}

// ---------- 1. admissão ----------

/** Lê um arquivo de /proc (ou de `HX_PROC_ROOT`, costura de teste); `null` se não existe. */
export type ProcReader = (name: string) => string | null;

export function procReader(root = process.env.HX_PROC_ROOT || "/proc"): ProcReader {
  return (name) => {
    try {
      return readFileSync(join(root, name), "utf8");
    } catch {
      return null;
    }
  };
}

export interface Pressure {
  /** `MemAvailable` em MB; `null` sem /proc/meminfo (macOS): a admissão por memória não se aplica. */
  availableMb: number | null;
  load1: number | null;
}

export function readPressure(read: ProcReader = procReader()): Pressure {
  const meminfo = read("meminfo");
  const kb = meminfo?.match(/^MemAvailable:\s+(\d+)\s*kB/m)?.[1];
  const loadText = read("loadavg");
  const fromProc = loadText ? Number(loadText.trim().split(/\s+/)[0]) : Number.NaN;
  // macOS não tem /proc; `os.loadavg()` funciona lá (no Windows devolve 0).
  const load1 = Number.isFinite(fromProc)
    ? fromProc
    : meminfo === null
      ? (loadavg()[0] ?? null)
      : null;
  return { availableMb: kb ? Math.floor(Number(kb) / 1024) : null, load1 };
}

export type Admission =
  | ({ ok: true } & Pressure)
  | ({ ok: false; reason: "memory" | "load"; message: string } & Pressure);

export function admit(cfg: ResourcesConfig, p: Pressure): Admission {
  if (cfg.minAvailableMb > 0 && p.availableMb !== null && p.availableMb < cfg.minAvailableMb) {
    return {
      ok: false,
      reason: "memory",
      message: `só ${p.availableMb} MB de memória disponível (mínimo ${cfg.minAvailableMb} MB, [resources].min_available_mb): run recusado para não esgotar a máquina; libere memória e tente de novo`,
      ...p,
    };
  }
  if (cfg.maxLoad > 0 && p.load1 !== null && p.load1 > cfg.maxLoad) {
    return {
      ok: false,
      reason: "load",
      message: `load de 1 min ${p.load1} acima do máximo ${cfg.maxLoad} ([resources].max_load): run recusado; espere a máquina aliviar e tente de novo`,
      ...p,
    };
  }
  return { ok: true, ...p };
}

// ---------- 2. um run pesado por máquina ----------

/** Variável que marca os processos de um run governado: filhos não disputam a trava. */
export const RUN_TOKEN_ENV = "HX_RUN_TOKEN";

export function runLockPath(env: Record<string, string | undefined> = process.env): string {
  const runtime = env.XDG_RUNTIME_DIR;
  if (runtime && existsSync(runtime)) return join(runtime, "hx-run.lock");
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  return join(tmpdir(), `hx-run-${uid}.lock`);
}

interface LockHolder {
  pid: number;
  token: string;
  command: string;
  root: string;
  startedAt: string;
}

export interface RunLock {
  readonly path: string;
  readonly token: string;
  release(): void;
}

export type LockResult = { ok: true; lock: RunLock } | { ok: false; message: string };

/** O processo `pid` existe? `EPERM` (de outro usuário) conta como vivo. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === "EPERM";
  }
}

function readHolder(path: string): LockHolder | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<LockHolder>;
    return typeof parsed.pid === "number" ? (parsed as LockHolder) : null;
  } catch {
    return null;
  }
}

/**
 * Cria `path` com `content` só se ele não existir, sem nunca expor o arquivo pela metade:
 * grava um temporário e o publica com `link` (atômico, falha com EEXIST). Um leitor que visse
 * o arquivo vazio de um `wx` em curso o tomaria por trava velha (SPEC-0014 R8). Sistema de
 * arquivos sem hard link cai no `wx`. Devolve `false` em EEXIST; outros erros lançam.
 */
function createExclusive(path: string, content: string): boolean {
  const tmp = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  writeFileSync(tmp, content, { flag: "wx", mode: 0o600 });
  try {
    linkSync(tmp, path);
    return true;
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "EEXIST") return false;
    if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EOPNOTSUPP" && code !== "ENOSYS")
      throw e;
  } finally {
    rmSync(tmp, { force: true });
  }
  try {
    writeFileSync(path, content, { flag: "wx", mode: 0o600 });
    return true;
  } catch (e) {
    if ((e as { code?: string }).code === "EEXIST") return false;
    throw e;
  }
}

/** Idade (ms) de um arquivo, ou `null` se sumiu. */
function ageMs(path: string): number | null {
  try {
    return Date.now() - statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

/** Uma tomada de trava velha leva poucas syscalls; acima disto o dono morreu no meio dela. */
const TAKEOVER_STALE_MS = 10_000;

type Takeover = "taken" | "retry";

/**
 * SPEC-0014 R8: troca uma trava velha pela nossa sem a janela do "apaga e recria". Quem
 * decide que a trava está velha passa antes por um mutex (`<trava>.takeover`, criação
 * exclusiva): dentro dele relê a trava e só a substitui se ela ainda for a MESMA que viu velha
 * (mesmo token), com `rename` atômico de um temporário — o caminho nunca fica ausente, então
 * ninguém cria por fora uma trava nova que depois seria apagada. Fora do mutex a trava só é
 * criada quando não existe, e só seu dono vivo a remove; logo, nenhuma trava nova é apagada
 * por outro processo, e de dois disputantes exatamente um vence.
 */
function takeOverStale(
  path: string,
  seen: LockHolder | null,
  holder: LockHolder,
  alive: (pid: number) => boolean,
): Takeover {
  const mutex = `${path}.takeover`;
  if (!createExclusive(mutex, JSON.stringify({ pid: holder.pid, token: holder.token }))) {
    // Mutex de outro disputante. Só um dono morto e antigo o deixa para trás.
    const other = readHolder(mutex);
    const age = ageMs(mutex);
    if (age !== null && age > TAKEOVER_STALE_MS && (!other || !alive(other.pid))) {
      rmSync(mutex, { force: true });
    }
    return "retry";
  }
  try {
    if (!existsSync(path)) return "retry"; // o dono liberou: a criação exclusiva decide
    const now = readHolder(path);
    if ((now?.token ?? null) !== (seen?.token ?? null)) return "retry"; // trocou de dono
    if (now === null && (ageMs(path) ?? 0) < TAKEOVER_STALE_MS) return "retry"; // ilegível e recente
    const tmp = `${path}.${holder.token}.tmp`;
    writeFileSync(tmp, JSON.stringify(holder), { flag: "wx", mode: 0o600 });
    renameSync(tmp, path);
    return readHolder(path)?.token === holder.token ? "taken" : "retry";
  } finally {
    // Só o próprio mutex: se outro o tomou por velho, o dele fica.
    if (readHolder(mutex)?.token === holder.token) rmSync(mutex, { force: true });
  }
}

/**
 * Trava por arquivo de criação exclusiva (`createExclusive`). O dono que morreu (OOM,
 * SIGKILL) deixa o arquivo: pid inexistente conta como trava velha e é tomada por
 * `takeOverStale`, sem corrida (SPEC-0014 R8). `flock` não existe no Bun sem FFI.
 */
export function acquireRunLock(
  path: string,
  info: { command: string; root: string },
  deps: { pid?: number; alive?: (pid: number) => boolean; token?: string } = {},
): LockResult {
  const pid = deps.pid ?? process.pid;
  const alive = deps.alive ?? pidAlive;
  const token = deps.token ?? crypto.randomUUID();
  const holder: LockHolder = { pid, token, ...info, startedAt: new Date().toISOString() };
  const acquired = (): LockResult => ({
    ok: true,
    lock: {
      path,
      token,
      release: () => {
        if (readHolder(path)?.token === token) unlinkSync(path);
      },
    },
  });
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      if (createExclusive(path, JSON.stringify(holder))) return acquired();
    } catch (e) {
      return { ok: false, message: `não consegui criar a trava ${path}: ${String(e)}` };
    }
    const current = readHolder(path);
    if (current && current.pid !== pid && alive(current.pid)) {
      return {
        ok: false,
        message: `já há um run pesado nesta máquina (pid ${current.pid}, hx ${current.command}, desde ${current.startedAt}, em ${current.root}). Espere terminar, ou permita em paralelo com HX_ALLOW_PARALLEL=1 ou [resources].allow_parallel = true (trava: ${path})`,
      };
    }
    // Trava velha (dono morto ou arquivo ilegível): troca atômica sob o mutex de tomada.
    try {
      if (takeOverStale(path, current, holder, alive) === "taken") return acquired();
    } catch (e) {
      return { ok: false, message: `não consegui tomar a trava ${path}: ${String(e)}` };
    }
  }
  return { ok: false, message: `não consegui tomar a trava ${path} (disputa)` };
}

// ---------- 3. teto duro por cgroup ----------

export interface ScopeCaps {
  memoryMaxBytes: number;
  cpuQuotaPerSecUsec: number;
  tasksMax: number;
}

const MB = 1024 * 1024;

export function scopeCaps(cfg: ResourcesConfig): ScopeCaps {
  return {
    memoryMaxBytes: cfg.maxMemoryMb * MB,
    cpuQuotaPerSecUsec: cfg.cpuQuotaPct * 10_000,
    tasksMax: cfg.maxTasks,
  };
}

/**
 * argv do `busctl` que cria o scope e move `pid` para ele (`StartTransientUnit` com `PIDs`).
 * O `systemd-run --scope` só lança processo novo; mover o próprio hx evita re-executar o
 * binário e põe o heap do hx sob o mesmo teto dos filhos. `MemorySwapMax=0` acompanha o
 * MemoryMax: sem ele o excedente vai para o swap (32 GB nesta máquina) e nada é limitado (A19).
 * Sem `MemoryHigh`: sem swap, memória anônima acima dele não é recuperável e o processo fica
 * estrangulado até o timeout em vez de morrer no OOM (medido, A20).
 */
export function scopeArgv(
  unit: string,
  pid: number,
  caps: ScopeCaps,
  description: string,
): string[] {
  const props: string[][] = [["PIDs", "au", "1", String(pid)]];
  if (caps.memoryMaxBytes > 0) {
    props.push(["MemoryMax", "t", String(caps.memoryMaxBytes)]);
    props.push(["MemorySwapMax", "t", "0"]);
    // O padrão do systemd (`OOMPolicy=stop`) derruba o scope inteiro, hx incluído, no 1º OOM
    // de um filho; com `continue` o hx sobrevive para fechar o run em `halted_resources`.
    props.push(["OOMPolicy", "s", "continue"]);
  }
  if (caps.cpuQuotaPerSecUsec > 0) {
    props.push(["CPUQuotaPerSecUSec", "t", String(caps.cpuQuotaPerSecUsec)]);
  }
  if (caps.tasksMax > 0) props.push(["TasksMax", "t", String(caps.tasksMax)]);
  props.push(["Description", "s", description]);
  return [
    "busctl",
    "--user",
    "call",
    "org.freedesktop.systemd1",
    "/org/freedesktop/systemd1",
    "org.freedesktop.systemd1.Manager",
    "StartTransientUnit",
    "ssa(sv)a(sa(sv))",
    unit,
    "fail",
    String(props.length),
    ...props.flat(),
    "0",
  ];
}

/** Caminho do cgroup v2 do processo (`0::/...`), ou `null`. */
export function ownCgroup(read: ProcReader = procReader()): string | null {
  const line = read("self/cgroup")
    ?.split("\n")
    .find((l) => l.startsWith("0::"));
  return line ? line.slice(3).trim() : null;
}

/** Contador `oom_kill` do `memory.events` do cgroup; 0 se ilegível. */
export function oomKills(cgroup: string, sysRoot = "/sys/fs/cgroup"): number {
  try {
    const text = readFileSync(join(sysRoot, cgroup, "memory.events"), "utf8");
    return Number(text.match(/^oom_kill\s+(\d+)/m)?.[1] ?? 0);
  } catch {
    return 0;
  }
}

export type SpawnSync = (argv: string[]) => { exitCode: number; stderr: string };

export interface ScopeDeps {
  platform?: NodeJS.Platform;
  which?: (bin: string) => string | null;
  spawnSync?: SpawnSync;
  read?: ProcReader;
  pid?: number;
  waitMs?: number;
  /** Raiz do cgroup v2 (teste); padrão `/sys/fs/cgroup`. */
  sysRoot?: string;
}

/** Controladores que cada teto pedido exige no cgroup; os que faltam (não delegados ao usuário). */
export function missingControllers(caps: ScopeCaps, dir: string): string[] {
  const need: [boolean, string, string][] = [
    [caps.memoryMaxBytes > 0, "memory", "memory.max"],
    [caps.cpuQuotaPerSecUsec > 0, "cpu", "cpu.max"],
    [caps.tasksMax > 0, "pids", "pids.max"],
  ];
  return need.filter(([want, , file]) => want && !existsSync(join(dir, file))).map(([, c]) => c);
}

export type ScopeStatus =
  | { cgroup: true; unit: string; path: string }
  | { cgroup: false; reason: string };

function defaultSpawnSync(argv: string[]): { exitCode: number; stderr: string } {
  const p = Bun.spawnSync(argv, { stdout: "ignore", stderr: "pipe", windowsHide: true });
  return { exitCode: p.exitCode ?? -1, stderr: p.stderr.toString() };
}

/** Move o processo para um scope `hx-run-*.scope` com os tetos; sem cgroup, diz por quê. */
export function enterScope(
  cfg: ResourcesConfig,
  description: string,
  deps: ScopeDeps = {},
): ScopeStatus {
  const platform = deps.platform ?? process.platform;
  if (platform !== "linux") return { cgroup: false, reason: `sem cgroup em ${platform}` };
  const caps = scopeCaps(cfg);
  if (caps.memoryMaxBytes === 0 && caps.cpuQuotaPerSecUsec === 0 && caps.tasksMax === 0) {
    return { cgroup: false, reason: "tetos desligados em [resources]" };
  }
  const which = deps.which ?? Bun.which;
  if (which("busctl") === null) return { cgroup: false, reason: "busctl (systemd) ausente" };
  const pid = deps.pid ?? process.pid;
  const unit = `hx-run-${pid}-${crypto.randomUUID().slice(0, 8)}.scope`;
  const r = (deps.spawnSync ?? defaultSpawnSync)(scopeArgv(unit, pid, caps, description));
  if (r.exitCode !== 0) {
    const why = r.stderr.trim().split("\n")[0] || `exit ${r.exitCode}`;
    return { cgroup: false, reason: `systemd --user indisponível: ${why}` };
  }
  // O job do systemd é assíncrono: espera o processo aparecer no scope.
  const read = deps.read ?? procReader();
  const deadline = Date.now() + (deps.waitMs ?? 2000);
  for (;;) {
    const path = ownCgroup(read);
    if (path?.endsWith(`/${unit}`)) {
      // Scope sem o controlador (systemd sem delegação) aceita o teto e não o aplica.
      const missing = missingControllers(caps, join(deps.sysRoot ?? "/sys/fs/cgroup", path));
      if (missing.length) {
        return {
          cgroup: false,
          reason: `controladores não delegados ao systemd --user: ${missing.join(", ")}`,
        };
      }
      return { cgroup: true, unit, path };
    }
    if (Date.now() >= deadline) {
      return { cgroup: false, reason: `scope ${unit} criado, mas o processo não entrou nele` };
    }
    Bun.sleepSync(10);
  }
}

/** Prova barata (doctor, testes): um scope real com os 4 tetos aceita rodar `true`. */
export function cgroupProbe(spawnSync: SpawnSync = defaultSpawnSync): string | null {
  if (process.platform !== "linux") return `sem cgroup em ${process.platform}`;
  if (Bun.which("systemd-run") === null || Bun.which("busctl") === null) {
    return "systemd-run/busctl ausente";
  }
  const r = spawnSync([
    "systemd-run",
    "--user",
    "--scope",
    "--quiet",
    "-p",
    "MemoryMax=64M",
    "-p",
    "MemorySwapMax=0",
    "-p",
    "CPUQuota=50%",
    "-p",
    "TasksMax=16",
    "-p",
    "OOMPolicy=continue",
    "--",
    "sh",
    "-c",
    // Os tetos só valem com os controladores delegados: os arquivos precisam existir no scope.
    'd="/sys/fs/cgroup$(sed -n "s/^0:://p" /proc/self/cgroup)"; test -f "$d/memory.max" && test -f "$d/cpu.max" && test -f "$d/pids.max" || { echo "controladores memory/cpu/pids não delegados ao systemd --user" >&2; exit 1; }',
  ]);
  return r.exitCode === 0 ? null : r.stderr.trim().split("\n")[0] || `exit ${r.exitCode}`;
}

// ---------- governança de um comando pesado ----------

/** O que o report.json e o doctor mostram do governo de recursos. */
export interface ResourcesReport {
  maxMemoryMb: number;
  /** Sempre 0 com teto de memória: o excedente não vai para o swap. */
  swapMaxMb: number;
  cpuQuotaPct: number;
  maxTasks: number;
  minAvailableMb: number;
  maxLoad: number;
  allowParallel: boolean;
  /** `true` quando o teto está num cgroup de fato (o scope deste run ou o do run pai). */
  cgroup: boolean;
  unit: string | null;
  /** Por que não há cgroup; `null` com cgroup. */
  reason: string | null;
  /** Processo filho de um run governado: herda o scope e a trava do pai. */
  nested: boolean;
}

/** O que o run consulta: admissão antes do 1º LLM e OOM do cgroup a cada fase. */
export interface ResourceGuard {
  readonly report: ResourcesReport;
  admission(): Admission;
  oomKilled(): boolean;
}

export function resourcesReport(
  cfg: ResourcesConfig,
  scope: ScopeStatus,
  nested = false,
): ResourcesReport {
  return {
    maxMemoryMb: cfg.maxMemoryMb,
    swapMaxMb: 0,
    cpuQuotaPct: cfg.cpuQuotaPct,
    maxTasks: cfg.maxTasks,
    minAvailableMb: cfg.minAvailableMb,
    maxLoad: cfg.maxLoad,
    allowParallel: cfg.allowParallel,
    cgroup: scope.cgroup,
    unit: scope.cgroup ? scope.unit : null,
    reason: scope.cgroup ? null : scope.reason,
    nested,
  };
}

export interface GovernDeps extends ScopeDeps {
  env?: Record<string, string | undefined>;
  /** meminfo/loadavg da admissão (padrão: /proc ou `HX_PROC_ROOT`); `read` fica com o cgroup. */
  pressure?: ProcReader;
  lockPath?: string;
  alive?: (pid: number) => boolean;
}

export type Governed =
  | { ok: true; guard: ResourceGuard; release(): void }
  | { ok: false; exitCode: number; message: string };

/**
 * Governa um comando pesado: trava (salvo paralelo permitido) e scope com os tetos. O hx fica
 * com o `oom_score_adj` que herdou; as ferramentas nascem com 1000 (`spawnAsOomVictim`).
 * Filho de um run governado (`HX_RUN_TOKEN` herdado) não trava nem cria scope: já está no do pai.
 * A admissão fica para quem tem onde registrá-la (`guard.admission()`).
 */
export function govern(
  cfg: ResourcesConfig,
  command: string,
  root: string,
  deps: GovernDeps = {},
): Governed {
  const env = deps.env ?? process.env;
  const read = deps.read ?? procReader("/proc");
  const pressure = deps.pressure ?? procReader();
  const sysRoot = deps.sysRoot ?? "/sys/fs/cgroup";
  const watch = (path: string | null): (() => boolean) => {
    if (!path) return () => false;
    const base = oomKills(path, sysRoot);
    return () => oomKills(path, sysRoot) > base;
  };
  if (env[RUN_TOKEN_ENV]) {
    const path = ownCgroup(read);
    const inherited = path !== null && /\/hx-run-[^/]+\.scope$/.test(path);
    const report = resourcesReport(
      cfg,
      inherited
        ? { cgroup: true, unit: path.split("/").pop() ?? path, path }
        : { cgroup: false, reason: "run pai sem cgroup" },
      true,
    );
    const oom = watch(inherited ? path : null);
    return {
      ok: true,
      // O run pai já foi admitido; o filho é parte dele.
      guard: { report, admission: () => ({ ok: true, ...readPressure(pressure) }), oomKilled: oom },
      release: () => undefined,
    };
  }
  let lock: RunLock | null = null;
  if (!cfg.allowParallel && env.HX_ALLOW_PARALLEL !== "1") {
    const got = acquireRunLock(
      deps.lockPath ?? runLockPath(env),
      { command, root },
      {
        ...(deps.pid !== undefined ? { pid: deps.pid } : {}),
        ...(deps.alive ? { alive: deps.alive } : {}),
      },
    );
    if (!got.ok) return { ok: false, exitCode: EXIT_RESOURCES, message: got.message };
    lock = got.lock;
  }
  const token = lock?.token ?? crypto.randomUUID();
  env[RUN_TOKEN_ENV] = token;
  const scope = enterScope(cfg, `hx ${command} (${root})`, { ...deps, read });
  // Fixa a base antes do 1º filho: é o valor a que `spawnAsOomVictim` volta.
  if (deps.pid === undefined) oomBase();
  const report = resourcesReport(cfg, scope);
  const oom = watch(scope.cgroup ? scope.path : null);
  return {
    ok: true,
    guard: { report, admission: () => admit(cfg, readPressure(pressure)), oomKilled: oom },
    release: () => lock?.release(),
  };
}

/**
 * Admissão de um run com registro: `resources_refused` (devolve `false`) ou `resources_admitted`,
 * mais `resources_unbounded` quando não há cgroup (Q19/Q40: sem teto o run segue, nunca em silêncio).
 */
export function admitRun(
  guard: ResourceGuard,
  emit: (kind: string, fields: Record<string, unknown>) => void,
): boolean {
  const { ok, ...pressure } = guard.admission();
  emit(ok ? "resources_admitted" : "resources_refused", { ...pressure, ...guard.report });
  if (ok && !guard.report.cgroup) emit("resources_unbounded", { reason: guard.report.reason });
  return ok;
}

// ---------- 4. o hx como má vítima do OOM ----------
// O hx está no MESMO scope dos filhos (MemoryMax), e o OOM do cgroup mata o processo de maior
// `oom_badness` = RSS + oom_score_adj × teto / 1000. Com o hx e as ferramentas no mesmo adj, um
// heap grande do hx (run agêntico longo) o fazia vítima no lugar da ferramenta que estourou
// (run 84d5d2, exit 137). Sem CAP_SYS_RESOURCE o processo só desce o próprio adj até o mínimo
// herdado (`oom_score_adj_min`, ex. 200 numa sessão do systemd --user; abaixo dá EACCES) e
// pode subi-lo até 1000. Então o hx fica na base herdada e cada filho nasce com 1000: o adj é
// herdado no fork, e o `Bun.spawn` é síncrono — o hx sobe para 1000, faz o spawn e volta à base
// no mesmo tique, sem corrida com o filho e sem embrulhar o argv. Com 1000 a badness do filho
// passa do teto inteiro; a do hx, com a base ≤ 1000, só a alcança se o hx for o próprio
// estouro. Fora do Linux (sem /proc) é no-op.

/** `oom_score_adj` das ferramentas, jail e portões: o máximo, vítima preferida do OOM. */
export const CHILD_OOM_SCORE_ADJ = 1000;

/** Leitura/escrita do `oom_score_adj` deste processo (costura de teste). */
export interface OomAdjFile {
  read(): number | null;
  write(value: number): boolean;
}

export const selfOomAdj: OomAdjFile = {
  read() {
    try {
      const v = Number(readFileSync("/proc/self/oom_score_adj", "utf8").trim());
      return Number.isInteger(v) ? v : null;
    } catch {
      return null;
    }
  },
  write(value) {
    try {
      writeFileSync("/proc/self/oom_score_adj", String(value));
      return true;
    } catch {
      return false;
    }
  },
};

let base: number | null | undefined;

/** Adj de base do hx, lido uma vez (antes de qualquer spawn); `null` sem /proc. */
export function oomBase(file: OomAdjFile = selfOomAdj): number | null {
  if (base === undefined) base = file.read();
  return base;
}

/**
 * Roda `spawn` (síncrono: `Bun.spawn`/`Bun.spawnSync`) com o processo em `CHILD_OOM_SCORE_ADJ`,
 * para o filho herdar o valor no fork, e volta o hx à base logo depois — também se `spawn`
 * lançar. Sem /proc gravável roda o spawn sem preferência.
 */
export function spawnAsOomVictim<T>(spawn: () => T, file: OomAdjFile = selfOomAdj): T {
  const restore = file === selfOomAdj ? oomBase(file) : file.read();
  if (restore === null || restore >= CHILD_OOM_SCORE_ADJ) return spawn();
  if (!file.write(CHILD_OOM_SCORE_ADJ)) return spawn();
  try {
    return spawn();
  } finally {
    file.write(restore);
  }
}

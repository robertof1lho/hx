// Tipos das VMs observadas por ssh (só leitura).

export interface VmProjectConfig {
  name: string;
  service: string;
  dir?: string;
  // URL consultada de dentro da VM.
  health?: string;
}

export interface VmConfig {
  name: string;
  ssh: string;
  projects: VmProjectConfig[];
}

export interface VmService {
  // `Id` do systemd, ex.: `cliproxy.service`.
  name: string;
  loadState: string | null;
  active: string;
  sub: string;
  // ISO 8601 quando o systemd informa `ActiveEnterTimestamp`.
  since: string | null;
  restarts: number | null;
  memoryBytes: number | null;
  cpuNs: number | null;
  cpuSeconds: number | null;
  dir: string | null;
  mainPid: number | null;
}

export interface VmPort {
  address: string;
  port: number;
  process: string | null;
  pid: number | null;
}

export interface VmCommit {
  hash: string;
  date: string;
  subject: string;
}

export type ProjectEstado = "ok" | "degradada";

export interface VmProject {
  name: string;
  service: string;
  unit: VmService | null;
  pid: number | null;
  ports: VmPort[];
  log: string[];
  commit: VmCommit | null;
  // Código HTTP da sonda (0 = falha de conexão); null = sem sonda.
  health: number | null;
  estado: ProjectEstado;
  motivo: string;
}

export type ContainerHealth = "healthy" | "unhealthy" | "starting" | "none";

export interface VmContainer {
  name: string;
  image: string;
  state: string;
  health: ContainerHealth;
  status: string;
  cpuPct: number | null;
  memBytes: number | null;
  memPct: number | null;
  rxBytes: number | null;
  txBytes: number | null;
  project: string | null;
}

export interface CpuCounters {
  total: number;
  idle: number;
  iowait: number;
}

export interface VmSnapshot {
  host: string | null;
  arch: string | null;
  cores: number | null;
  load: { l1: number; l5: number; l15: number } | null;
  mem: { total: number; available: number } | null;
  swap: { total: number; free: number } | null;
  uptimeS: number | null;
  disk: { total: number; used: number; pct: number } | null;
  runningUnits: string[];
  services: VmService[];
  ports: VmPort[];
  projects: VmProject[];
  containers: VmContainer[];
  cpu: CpuCounters | null;
  net: Record<string, { rx: number; tx: number }>;
}

export type VmEstado = "ok" | "degradada" | "inacessível" | "erro de autenticação";

export interface SshResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export type SshRunner = (host: string, script: string) => Promise<SshResult>;

export interface VmResult {
  name: string;
  estado: VmEstado;
  motivo: string;
  // Instante (ms) do início da coleta e o mesmo em ISO.
  t: number;
  coletadoEm: string;
  snapshot: VmSnapshot | null;
}

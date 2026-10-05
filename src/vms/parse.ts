// Parser puro da saída do script de leitura (seções `### nome`). Nunca lança: o que não
// puder ser lido vira `null`/lista vazia.
import type {
  ContainerHealth,
  CpuCounters,
  VmCommit,
  VmContainer,
  VmPort,
  VmProject,
  VmProjectConfig,
  VmService,
  VmSnapshot,
} from "./types.ts";

export function splitSections(text: string): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "");
    const m = /^### (.+?)\s*$/.exec(line);
    if (m !== null && m[1] !== undefined) {
      current = [];
      sections.set(m[1], current);
    } else if (current !== null) {
      current.push(line);
    }
  }
  return sections;
}

function num(s: string | undefined): number | null {
  if (s === undefined || s.trim() === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function nonEmpty(lines: string[] | undefined): string[] {
  return (lines ?? []).filter((l) => l.trim() !== "");
}

// `Mon 2026-10-05 19:24:09 UTC` → ISO 8601; outros fusos pelo `Date.parse`, senão null.
export function systemdTimeToIso(s: string): string | null {
  const m = /(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s+UTC/.exec(s);
  if (m !== null) return `${m[1]}T${m[2]}Z`;
  const t = Date.parse(s.replace(/^[A-Za-z]{3}\s+/, ""));
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

// Tamanhos de `docker stats`: `161.4MiB`, `114kB`, `126B`, `15.3GiB`.
export function parseSize(s: string | undefined): number | null {
  if (s === undefined) return null;
  const m = /^\s*([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]*)\s*$/.exec(s);
  if (m === null || m[1] === undefined) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? "").toLowerCase();
  const table: Record<string, number> = {
    "": 1,
    b: 1,
    kb: 1000,
    mb: 1000 ** 2,
    gb: 1000 ** 3,
    tb: 1000 ** 4,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    tib: 1024 ** 4,
  };
  const mult = table[unit];
  return mult === undefined ? null : Math.round(n * mult);
}

function parsePct(s: string | undefined): number | null {
  if (s === undefined) return null;
  const n = Number.parseFloat(s.replace("%", ""));
  return Number.isFinite(n) ? n : null;
}

function pair(s: string | undefined): [string | undefined, string | undefined] {
  if (s === undefined) return [undefined, undefined];
  const [a, b] = s.split("/");
  return [a?.trim(), b?.trim()];
}

function parseMeminfo(lines: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lines) {
    const m = /^(\w+):\s+(\d+)\s*kB/.exec(l);
    if (m !== null && m[1] !== undefined && m[2] !== undefined) out[m[1]] = Number(m[2]) * 1024;
  }
  return out;
}

export function parsePorts(lines: string[]): VmPort[] {
  const ports: VmPort[] = [];
  for (const l of nonEmpty(lines)) {
    const f = l.trim().split(/\s+/);
    if (f[0] !== "LISTEN" && f[0] !== "UNCONN") continue;
    const local = f[3];
    if (local === undefined) continue;
    const i = local.lastIndexOf(":");
    if (i < 0) continue;
    const port = Number(local.slice(i + 1));
    if (!Number.isInteger(port)) continue;
    const address = local.slice(0, i).replace(/^\[|\]$/g, "");
    const u = /\(\("([^"]*)",pid=(\d+)/.exec(l);
    ports.push({ address, port, process: u?.[1] ?? null, pid: u?.[2] !== undefined ? Number(u[2]) : null });
  }
  return ports;
}

export function parseShow(lines: string[]): VmService[] {
  const services: VmService[] = [];
  let block: Record<string, string> = {};
  const flush = (): void => {
    const id = block.Id;
    if (id !== undefined) {
      const cpuNs = num(block.CPUUsageNSec);
      const mainPid = num(block.MainPID);
      const mem = num(block.MemoryCurrent);
      const since = block.ActiveEnterTimestamp;
      services.push({
        name: id,
        loadState: block.LoadState ?? null,
        active: block.ActiveState ?? "unknown",
        sub: block.SubState ?? "",
        since: since !== undefined && since !== "" ? systemdTimeToIso(since) : null,
        restarts: num(block.NRestarts),
        // systemd usa 2^64-1 para "não disponível".
        memoryBytes: mem !== null && mem < 2 ** 62 ? mem : null,
        cpuNs: cpuNs !== null && cpuNs < 2 ** 62 ? cpuNs : null,
        cpuSeconds: cpuNs !== null && cpuNs < 2 ** 62 ? cpuNs / 1e9 : null,
        dir: block.WorkingDirectory !== undefined && block.WorkingDirectory !== "" ? block.WorkingDirectory : null,
        mainPid: mainPid !== null && mainPid > 0 ? mainPid : null,
      });
    }
    block = {};
  };
  for (const l of lines) {
    if (l.trim() === "") {
      flush();
      continue;
    }
    const i = l.indexOf("=");
    if (i > 0) block[l.slice(0, i)] = l.slice(i + 1);
  }
  flush();
  return services;
}

function lastJson(line: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(line);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function jsonLines(lines: string[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const l of lines) {
    const t = l.trim();
    if (t === "") continue;
    // `podman ps --format json` pode devolver um array numa linha só.
    if (t.startsWith("[")) {
      try {
        const v: unknown = JSON.parse(t);
        if (Array.isArray(v)) {
          for (const item of v) if (typeof item === "object" && item !== null) out.push(item as Record<string, unknown>);
        }
      } catch {
        // linha ilegível: ignorada
      }
      continue;
    }
    const o = lastJson(t);
    if (o !== null) out.push(o);
  }
  return out;
}

function pick(o: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "string") return v;
    if (typeof v === "number") return String(v);
    if (Array.isArray(v) && typeof v[0] === "string") return v[0];
  }
  return undefined;
}

const COMPOSE_RE = /(?:^|,)com\.docker\.compose\.project=([^,]*)/;

function composeProject(labels: unknown): string | null {
  if (typeof labels === "string") {
    const m = COMPOSE_RE.exec(labels);
    return m?.[1] !== undefined && m[1] !== "" ? m[1] : null;
  }
  if (typeof labels === "object" && labels !== null) {
    const v = (labels as Record<string, unknown>)["com.docker.compose.project"];
    return typeof v === "string" && v !== "" ? v : null;
  }
  return null;
}

function containerHealth(o: Record<string, unknown>, status: string): ContainerHealth {
  const raw = (pick(o, "HealthStatus", "Health") ?? "").toLowerCase();
  if (raw === "healthy" || raw === "unhealthy" || raw === "starting") return raw;
  if (raw === "") {
    const s = status.toLowerCase();
    if (s.includes("unhealthy")) return "unhealthy";
    if (s.includes("health: starting")) return "starting";
    if (s.includes("(healthy)")) return "healthy";
  }
  return "none";
}

export function parseContainers(psLines: string[], statLines: string[]): VmContainer[] {
  const stats = jsonLines(statLines);
  return jsonLines(psLines).map((o) => {
    const name = (pick(o, "Names", "Name", "names") ?? "").replace(/^\//, "");
    const id = pick(o, "ID", "Id") ?? "";
    const status = pick(o, "Status") ?? "";
    const st = stats.find((s) => {
      const sn = pick(s, "Name", "name");
      const sid = pick(s, "ID", "Id", "id", "Container") ?? "";
      return (sn !== undefined && sn === name) || (id !== "" && sid !== "" && (sid.startsWith(id) || id.startsWith(sid)));
    });
    const [mem] = pair(st !== undefined ? pick(st, "MemUsage", "mem_usage") : undefined);
    const [rx, tx] = pair(st !== undefined ? pick(st, "NetIO", "net_io") : undefined);
    return {
      name,
      image: pick(o, "Image") ?? "",
      state: (pick(o, "State") ?? "").toLowerCase(),
      health: containerHealth(o, status),
      status,
      cpuPct: st !== undefined ? parsePct(pick(st, "CPUPerc", "cpu_percent", "CPU")) : null,
      memBytes: parseSize(mem),
      memPct: st !== undefined ? parsePct(pick(st, "MemPerc", "mem_percent")) : null,
      rxBytes: parseSize(rx),
      txBytes: parseSize(tx),
      project: composeProject(o.Labels),
    };
  });
}

function parseCpu(lines: string[]): CpuCounters | null {
  const l = lines.find((x) => x.startsWith("cpu "));
  if (l === undefined) return null;
  const f = l.trim().split(/\s+/).slice(1).map(Number);
  if (f.length < 5 || f.some((n) => !Number.isFinite(n))) return null;
  // user nice system idle iowait irq softirq steal (guest já está em user/nice).
  const total = f.slice(0, 8).reduce((a, b) => a + b, 0);
  return { total, idle: f[3] ?? 0, iowait: f[4] ?? 0 };
}

function parseNet(lines: string[]): Record<string, { rx: number; tx: number }> {
  const out: Record<string, { rx: number; tx: number }> = {};
  for (const l of lines) {
    const i = l.indexOf(":");
    if (i < 0 || l.includes("|")) continue;
    const iface = l.slice(0, i).trim();
    const f = l
      .slice(i + 1)
      .trim()
      .split(/\s+/)
      .map(Number);
    const rx = f[0];
    const tx = f[8];
    if (iface !== "" && rx !== undefined && tx !== undefined && Number.isFinite(rx) && Number.isFinite(tx)) {
      out[iface] = { rx, tx };
    }
  }
  return out;
}

function lastPidInJournal(lines: string[]): number | null {
  let pid: number | null = null;
  for (const l of lines) {
    const m = /^\S+\s+\S+\s+([^\s[]+)\[(\d+)\]:/.exec(l);
    if (m !== null && m[1] !== "systemd" && m[2] !== undefined) pid = Number(m[2]);
  }
  return pid;
}

function parseCommit(lines: string[]): VmCommit | null {
  const l = nonEmpty(lines)[0];
  if (l === undefined) return null;
  const [hash, date, ...rest] = l.split("\t");
  if (hash === undefined || hash === "" || date === undefined) return null;
  return { hash, date, subject: rest.join("\t") };
}

// Sem lista de projetos, cada `### journal X` vira um projeto `X`.
export function parseProbe(text: string, projectConfigs?: VmProjectConfig[]): VmSnapshot {
  const sec = splitSections(text);
  const host = nonEmpty(sec.get("host"));
  const load = nonEmpty(sec.get("loadavg"))[0]?.trim().split(/\s+/).map(Number);
  const mi = parseMeminfo(sec.get("meminfo") ?? []);
  const uptime = num(nonEmpty(sec.get("uptime"))[0]?.trim().split(/\s+/)[0]);
  const df = nonEmpty(sec.get("df")).at(-1)?.trim().split(/\s+/);
  const services = parseShow(sec.get("show") ?? []);
  const ports = parsePorts(sec.get("ports") ?? []);

  const configs: VmProjectConfig[] =
    projectConfigs ??
    [...sec.keys()].filter((k) => k.startsWith("journal ")).map((k) => ({ name: k.slice(8), service: k.slice(8) }));

  const projects: VmProject[] = configs.map((cfg) => {
    const unit = services.find((s) => s.name === `${cfg.service}.service` || s.name === cfg.service) ?? null;
    const log = (sec.get(`journal ${cfg.service}`) ?? []).filter((l) => l.trim() !== "");
    const pid = unit?.mainPid ?? lastPidInJournal(log);
    const hb = nonEmpty(sec.get(`health ${cfg.name}`))[0];
    // Seção ausente = sem dado (null); seção presente e ilegível = falha de conexão (0).
    const health = sec.has(`health ${cfg.name}`) ? (num(hb?.trim()) ?? 0) : null;
    const reasons: string[] = [];
    if (unit === null || unit.loadState === "not-found") reasons.push("serviço ausente");
    else if (unit.active !== "active") reasons.push(`serviço ${unit.active}`);
    if (health !== null && (health < 200 || health >= 400)) {
      reasons.push(health === 0 ? "saúde HTTP sem resposta" : `saúde HTTP ${health}`);
    }
    return {
      name: cfg.name,
      service: cfg.service,
      unit,
      pid,
      ports: pid === null ? [] : ports.filter((p) => p.pid === pid),
      log,
      commit: parseCommit(sec.get(`git ${cfg.name}`) ?? []),
      health,
      estado: reasons.length === 0 ? "ok" : "degradada",
      motivo: reasons.length === 0 ? "ativo" : reasons.join("; "),
    };
  });

  const total = mi.MemTotal;
  const avail = mi.MemAvailable;
  return {
    host: host[0]?.trim() ?? null,
    arch: host[1]?.trim() ?? null,
    cores: num(host[2]?.trim()),
    load:
      load !== undefined && load.length >= 3 && load.slice(0, 3).every(Number.isFinite)
        ? { l1: load[0] ?? 0, l5: load[1] ?? 0, l15: load[2] ?? 0 }
        : null,
    mem: total !== undefined && avail !== undefined ? { total, available: avail } : null,
    swap:
      mi.SwapTotal !== undefined && mi.SwapFree !== undefined ? { total: mi.SwapTotal, free: mi.SwapFree } : null,
    uptimeS: uptime,
    disk:
      df !== undefined && df.length >= 5 && num(df[1]) !== null && num(df[2]) !== null
        ? { total: num(df[1]) ?? 0, used: num(df[2]) ?? 0, pct: num(df[4]?.replace("%", "")) ?? 0 }
        : null,
    runningUnits: nonEmpty(sec.get("services")).map((l) => l.trim()),
    services,
    ports,
    projects,
    containers: parseContainers(sec.get("containers") ?? [], sec.get("container-stats") ?? []),
    cpu: parseCpu(sec.get("stat") ?? []),
    net: parseNet(sec.get("netdev") ?? []),
  };
}

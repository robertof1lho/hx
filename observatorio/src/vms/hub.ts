// Cache (10 s por VM), histórico em memória e visões da API de VMs.
import { collectVm } from "./collect.ts";
import { redact } from "./redact.ts";
import type { CpuCounters, SshRunner, VmConfig, VmResult, VmSnapshot } from "./types.ts";

export const CACHE_MS = 10_000;
export const HISTORY_MAX = 360;
export const LOG_LIMIT = 20;

interface Sample {
  t: number;
  cpu: number | null;
  mem: number | null;
  load1: number | null;
  rx: number | null;
  tx: number | null;
  containers: Record<string, { cpu: number | null; mem: number | null }>;
}

export interface VmSeries {
  t: number[];
  cpu: (number | null)[];
  mem: (number | null)[];
  load1: (number | null)[];
  rx: (number | null)[];
  tx: (number | null)[];
  containers: Record<string, { cpu: (number | null)[]; mem: (number | null)[] }>;
}

function sumNet(net: VmSnapshot["net"]): { rx: number; tx: number } {
  let rx = 0;
  let tx = 0;
  for (const [iface, v] of Object.entries(net)) {
    if (iface === "lo") continue;
    rx += v.rx;
    tx += v.tx;
  }
  return { rx, tx };
}

export function cpuPct(prev: CpuCounters, cur: CpuCounters): number | null {
  const dTotal = cur.total - prev.total;
  if (dTotal <= 0) return null;
  const busy = dTotal - (cur.idle - prev.idle) - (cur.iowait - prev.iowait);
  return Math.min(100, Math.max(0, (busy / dTotal) * 100));
}

export interface VmHub {
  names(): string[];
  has(name: string): boolean;
  list(): Promise<unknown[]>;
  detail(name: string): Promise<unknown>;
  series(name: string): Promise<VmSeries>;
}

export function createVmHub(vms: VmConfig[], ssh: SshRunner, now: () => number): VmHub {
  const byName = new Map(vms.map((v) => [v.name, v]));
  const cache = new Map<string, { at: number; promise: Promise<VmResult> }>();
  const history = new Map<string, Sample[]>();
  const last = new Map<string, { t: number; cpu: CpuCounters | null; rx: number; tx: number; hasNet: boolean }>();

  function record(vm: VmConfig, r: VmResult): void {
    const snap = r.snapshot;
    if (snap === null) return;
    const prev = last.get(vm.name);
    const net = sumNet(snap.net);
    const hasNet = Object.keys(snap.net).length > 0;
    let cpu: number | null = null;
    let rx: number | null = null;
    let tx: number | null = null;
    if (prev !== undefined) {
      if (prev.cpu !== null && snap.cpu !== null) cpu = cpuPct(prev.cpu, snap.cpu);
      const dt = (r.t - prev.t) / 1000;
      if (dt > 0 && prev.hasNet && hasNet) {
        rx = Math.max(0, (net.rx - prev.rx) / dt);
        tx = Math.max(0, (net.tx - prev.tx) / dt);
      }
    }
    last.set(vm.name, { t: r.t, cpu: snap.cpu, rx: net.rx, tx: net.tx, hasNet });
    const containers: Sample["containers"] = {};
    for (const c of snap.containers) containers[c.name] = { cpu: c.cpuPct, mem: c.memBytes };
    const sample: Sample = {
      t: r.t,
      cpu,
      mem: snap.mem !== null ? snap.mem.total - snap.mem.available : null,
      load1: snap.load?.l1 ?? null,
      rx,
      tx,
      containers,
    };
    const h = history.get(vm.name) ?? [];
    h.push(sample);
    if (h.length > HISTORY_MAX) h.splice(0, h.length - HISTORY_MAX);
    history.set(vm.name, h);
  }

  // Cache de 10 s; requisições concorrentes compartilham a mesma promessa.
  function get(vm: VmConfig): Promise<VmResult> {
    const hit = cache.get(vm.name);
    const t = now();
    if (hit !== undefined && t - hit.at < CACHE_MS) return hit.promise;
    const promise = collectVm(vm, ssh, now).then((r) => {
      const out = { ...r, motivo: redact(r.motivo) };
      try {
        record(vm, out);
      } catch {
        // histórico é auxiliar: nunca derruba a coleta
      }
      return out;
    });
    cache.set(vm.name, { at: t, promise });
    return promise;
  }

  function counts(items: string[]): { total: number; porEstado: Record<string, number> } {
    const porEstado: Record<string, number> = {};
    for (const s of items) porEstado[s] = (porEstado[s] ?? 0) + 1;
    return { total: items.length, porEstado };
  }

  function summary(r: VmResult): unknown {
    const s = r.snapshot;
    const h = history.get(r.name);
    const lastCpu = h?.at(-1)?.t === r.t ? (h.at(-1)?.cpu ?? null) : null;
    return {
      name: r.name,
      estado: r.estado,
      motivo: r.motivo,
      recursos: {
        cpuPct: lastCpu,
        memTotal: s?.mem?.total ?? null,
        memDisponivel: s?.mem?.available ?? null,
        load1: s?.load?.l1 ?? null,
        discoPct: s?.disk?.pct ?? null,
        uptime: s?.uptimeS ?? null,
      },
      projetos: counts((s?.projects ?? []).map((p) => p.estado)),
      conteineres: counts((s?.containers ?? []).map((c) => c.state || "desconhecido")),
      coletadoEm: r.coletadoEm,
    };
  }

  function detail(r: VmResult): unknown {
    const s = r.snapshot;
    const snapshot =
      s === null
        ? null
        : { ...s, projects: s.projects.map((p) => ({ ...p, log: p.log.slice(-LOG_LIMIT) })) };
    return { ...summary(r) as object, snapshot };
  }

  return {
    names: () => vms.map((v) => v.name),
    has: (name) => byName.has(name),
    list: async () => (await Promise.all(vms.map((v) => get(v)))).map(summary),
    detail: async (name) => {
      const vm = byName.get(name);
      return vm === undefined ? null : detail(await get(vm));
    },
    series: async (name) => {
      const vm = byName.get(name);
      const out: VmSeries = { t: [], cpu: [], mem: [], load1: [], rx: [], tx: [], containers: {} };
      if (vm === undefined) return out;
      await get(vm);
      const h = history.get(name) ?? [];
      const names = new Set(h.flatMap((s) => Object.keys(s.containers)));
      for (const c of names) out.containers[c] = { cpu: [], mem: [] };
      for (const s of h) {
        out.t.push(s.t);
        out.cpu.push(s.cpu);
        out.mem.push(s.mem);
        out.load1.push(s.load1);
        out.rx.push(s.rx);
        out.tx.push(s.tx);
        for (const c of names) {
          const v = s.containers[c];
          out.containers[c]?.cpu.push(v?.cpu ?? null);
          out.containers[c]?.mem.push(v?.mem ?? null);
        }
      }
      return out;
    },
  };
}

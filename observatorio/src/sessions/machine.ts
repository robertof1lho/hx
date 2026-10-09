// Recursos da máquina: /proc/stat (CPU por diferença), /proc/meminfo, /proc/loadavg.
import { MB, type Maquina, type SessionFs } from "./types.ts";

interface CpuTimes {
  total: number;
  idle: number;
}

function parseCpu(stat: string): { times: CpuTimes | null; cores: number } {
  let times: CpuTimes | null = null;
  let cores = 0;
  for (const line of stat.split("\n")) {
    if (/^cpu[0-9]+\s/.test(line)) {
      cores++;
    } else if (/^cpu\s/.test(line)) {
      const f = line.trim().split(/\s+/).slice(1).map(Number);
      // user nice system idle iowait irq softirq steal (guest já está dentro de user/nice)
      const parts = f.slice(0, 8);
      if (parts.length >= 4 && parts.every((n) => Number.isFinite(n))) {
        times = { total: parts.reduce((a, b) => a + b, 0), idle: (parts[3] ?? 0) + (parts[4] ?? 0) };
      }
    }
  }
  return { times, cores };
}

function meminfoKb(text: string, key: string): number | null {
  const m = new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(text);
  return m === null ? null : Number(m[1]);
}

export interface MachineReader {
  read(): Maquina;
}

export function createMachineReader(fs: SessionFs): MachineReader {
  let prev: CpuTimes | null = null;
  return {
    read() {
      const out: Maquina = { nucleos: null, cpuPct: null, memTotalMb: null, memUsadaMb: null, load1: null };
      try {
        const stat = fs.readText("/proc/stat");
        if (stat !== null) {
          const { times, cores } = parseCpu(stat);
          out.nucleos = cores > 0 ? cores : null;
          if (times !== null) {
            if (prev !== null && times.total > prev.total) {
              const dTotal = times.total - prev.total;
              const busy = dTotal - (times.idle - prev.idle);
              out.cpuPct = Math.min(100, Math.max(0, (busy / dTotal) * 100));
            }
            prev = times;
          }
        }
        const mem = fs.readText("/proc/meminfo");
        if (mem !== null) {
          const total = meminfoKb(mem, "MemTotal");
          const avail = meminfoKb(mem, "MemAvailable");
          if (total !== null) out.memTotalMb = (total * 1024) / MB;
          if (total !== null && avail !== null) out.memUsadaMb = ((total - avail) * 1024) / MB;
        }
        const load = fs.readText("/proc/loadavg");
        const l1 = load === null ? Number.NaN : Number.parseFloat(load.trim().split(/\s+/)[0] ?? "");
        if (Number.isFinite(l1)) out.load1 = l1;
      } catch {
        // coleta da máquina é auxiliar: campos ficam null
      }
      return out;
    },
  };
}

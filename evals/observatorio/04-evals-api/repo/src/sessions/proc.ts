// Recursos de sessões do Claude Code via /proc (injetado): RSS e CPU do processo `claude` + descendentes.
// Processos de infraestrutura (`bg-pty-host`, `bg-spare`, cwd em /tmp/cc-daemon-*) nunca são sessão.
import { basename } from "node:path";
import { MB, type SessionFs } from "./types.ts";
import type { RecursosResult } from "./cgroup.ts";

const CLK_TCK = 100;

export interface ClaudeProc {
  pid: number;
  cwd: string;
}

export interface ProcReader {
  /** Processos `claude` de sessão (infraestrutura excluída), lidos uma vez por coleta. */
  scan(): ClaudeProc[];
  resources(procs: ClaudeProc[], key: string, cwd: string | null, nowMs: number): RecursosResult;
}

function isInfra(cmdline: string[], cwd: string): boolean {
  return cmdline.includes("bg-pty-host") || cmdline.includes("bg-spare") || cwd.startsWith("/tmp/cc-daemon-");
}

function ticksOf(stat: string): number | null {
  // O `comm` fica entre parênteses e pode ter espaços/parênteses: corta no ÚLTIMO `)`.
  const end = stat.lastIndexOf(")");
  if (end < 0) return null;
  const f = stat.slice(end + 1).trim().split(/\s+/);
  // f[0] = estado (campo 3); utime = campo 14 → f[11]; stime = campo 15 → f[12].
  const u = Number(f[11]);
  const s = Number(f[12]);
  return Number.isFinite(u) && Number.isFinite(s) ? u + s : null;
}

function kbOf(status: string, key: string): number | null {
  const m = new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, "m").exec(status);
  return m === null ? null : Number(m[1]);
}

export function createProcReader(fs: SessionFs): ProcReader {
  const prev = new Map<string, { ticks: number; t: number }>();

  function children(pid: number): number[] {
    const out: number[] = [];
    const tasks = fs.listDir(`/proc/${pid}/task`) ?? [];
    for (const tid of tasks) {
      const text = fs.readText(`/proc/${pid}/task/${tid}/children`);
      if (text === null) continue;
      for (const c of text.trim().split(/\s+/)) {
        const n = Number(c);
        if (c !== "" && Number.isInteger(n)) out.push(n);
      }
    }
    return out;
  }

  function descendants(root: number): Set<number> {
    const seen = new Set<number>([root]);
    const queue = [root];
    while (queue.length > 0) {
      const pid = queue.shift() as number;
      for (const c of children(pid)) {
        if (!seen.has(c)) {
          seen.add(c);
          queue.push(c);
        }
      }
    }
    return seen;
  }

  return {
    scan() {
      const found: ClaudeProc[] = [];
      try {
        for (const name of fs.listDir("/proc") ?? []) {
          if (!/^[0-9]+$/.test(name)) continue;
          const comm = fs.readText(`/proc/${name}/comm`)?.trim() ?? "";
          const raw = fs.readText(`/proc/${name}/cmdline`);
          const cmdline = raw === null ? [] : raw.split("\0").filter((s) => s !== "");
          const isClaude = comm === "claude" || (cmdline[0] !== undefined && basename(cmdline[0]) === "claude");
          if (!isClaude) continue;
          const cwd = fs.readLink(`/proc/${name}/cwd`);
          if (cwd === null || isInfra(cmdline, cwd)) continue;
          found.push({ pid: Number(name), cwd });
        }
      } catch {
        // sem /proc: nenhuma sessão com recursos
      }
      return found;
    },
    resources(procs, key, cwd, nowMs) {
      try {
        if (cwd === null) return { recursos: null, motivo: "cwd da sessão desconhecido" };
        const mine = procs.filter((p) => p.cwd === cwd);
        if (mine.length === 0) return { recursos: null, motivo: "processo claude não encontrado para o cwd da sessão" };
        const pids = new Set<number>();
        for (const p of mine) for (const d of descendants(p.pid)) pids.add(d);
        let rssKb = 0;
        let hwmKb = 0;
        let ticks = 0;
        let count = 0;
        for (const pid of pids) {
          const status = fs.readText(`/proc/${pid}/status`);
          const stat = fs.readText(`/proc/${pid}/stat`);
          if (status === null && stat === null) continue;
          count++;
          if (status !== null) {
            rssKb += kbOf(status, "VmRSS") ?? 0;
            hwmKb += kbOf(status, "VmHWM") ?? 0;
          }
          if (stat !== null) ticks += ticksOf(stat) ?? 0;
        }
        let cpuPct: number | null = null;
        const before = prev.get(key);
        if (before !== undefined && nowMs > before.t && ticks >= before.ticks) {
          cpuPct = ((ticks - before.ticks) / CLK_TCK / ((nowMs - before.t) / 1000)) * 100;
        }
        prev.set(key, { ticks, t: nowMs });
        return {
          recursos: {
            cpuPct,
            memMb: (rssKb * 1024) / MB,
            memPicoMb: hwmKb > 0 ? (hwmKb * 1024) / MB : null,
            memMaxMb: null,
            processos: count,
            fonte: "proc",
          },
        };
      } catch {
        return { recursos: null, motivo: "falha ao ler /proc" };
      }
    },
  };
}

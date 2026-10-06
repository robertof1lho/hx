// Recursos de um run do hx a partir do cgroup do scope systemd (`hx-run-*.scope`).
// Leitor de arquivos e executor de `systemctl` são injetados; nunca lança.
import { MB, type CommandRunner, type Recursos, type SessionFs } from "./types.ts";

export interface RecursosResult {
  recursos: Recursos | null;
  motivo?: string;
}

export interface CgroupReader {
  /** `unit` = nome do scope; `cgroup` = flag do evento `resources_admitted` (null = sem evento). */
  read(unit: string | null, cgroup: boolean | null, nowMs: number): RecursosResult;
}

const ROOT = "/sys/fs/cgroup";

function intOf(text: string | null): number | null {
  if (text === null) return null;
  const n = Number.parseInt(text.trim(), 10);
  return Number.isFinite(n) ? n : null;
}

function usageUsec(cpuStat: string | null): number | null {
  if (cpuStat === null) return null;
  for (const line of cpuStat.split("\n")) {
    const m = /^usage_usec\s+(\d+)/.exec(line.trim());
    if (m !== null) return Number(m[1]);
  }
  return null;
}

export function createCgroupReader(fs: SessionFs, exec: CommandRunner): CgroupReader {
  const paths = new Map<string, string>();
  const prev = new Map<string, { usec: number; t: number }>();

  function controlGroup(unit: string): string | null {
    const known = paths.get(unit);
    if (known !== undefined) return known;
    let out: string | null = null;
    try {
      out = exec(["systemctl", "--user", "show", unit, "-p", "ControlGroup", "--value"]);
    } catch {
      out = null;
    }
    const path = out?.trim() ?? "";
    if (path === "" || !path.startsWith("/")) return null;
    paths.set(unit, path);
    return path;
  }

  function sem(motivo: string): RecursosResult {
    return { recursos: null, motivo };
  }

  return {
    read(unit, cgroup, nowMs) {
      try {
        if (unit === null) return sem("run sem scope: evento resources_admitted ausente");
        if (cgroup === false) return sem("run sem scope: cgroup indisponível (cgroup: false)");
        const cg = controlGroup(unit);
        if (cg === null) {
          prev.delete(unit);
          return sem(`scope ${unit} indisponível: systemctl não devolveu ControlGroup (scope encerrado?)`);
        }
        const dir = `${ROOT}${cg}`;
        const current = intOf(fs.readText(`${dir}/memory.current`));
        const usec = usageUsec(fs.readText(`${dir}/cpu.stat`));
        if (current === null || usec === null) {
          paths.delete(unit);
          prev.delete(unit);
          return sem(`arquivos do cgroup ausentes: ${dir}`);
        }
        const peak = intOf(fs.readText(`${dir}/memory.peak`));
        const maxText = fs.readText(`${dir}/memory.max`)?.trim();
        const max = maxText === undefined || maxText === "max" ? null : intOf(maxText);
        const pids = intOf(fs.readText(`${dir}/pids.current`));
        let cpuPct: number | null = null;
        const before = prev.get(unit);
        if (before !== undefined && nowMs > before.t && usec >= before.usec) {
          cpuPct = ((usec - before.usec) / ((nowMs - before.t) * 1000)) * 100;
        }
        prev.set(unit, { usec, t: nowMs });
        return {
          recursos: {
            cpuPct,
            memMb: current / MB,
            memPicoMb: peak === null ? null : peak / MB,
            memMaxMb: max === null ? null : max / MB,
            processos: pids,
            fonte: "cgroup",
          },
        };
      } catch {
        return sem("falha ao ler o cgroup");
      }
    },
  };
}

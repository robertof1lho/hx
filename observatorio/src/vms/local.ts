import type { MemoriaReader, MemoriaSaude } from "./memoria.ts";
// Serviços DESTA máquina de que o hx depende (systemd --user): estado pelo `systemctl --user show`,
// sonda HTTP de saúde, últimas linhas do journal e a saúde do banco do ai-memory. Só leitura: nada
// é iniciado, parado ou escrito. Tudo injetável (exec, fetch, relógio, leitor do banco); nunca lança.
import { parseShow } from "./parse.ts";
import { redact } from "./redact.ts";
import type { VmService } from "./types.ts";

export interface LocalUnitConfig {
  // Unidade systemd --user com sufixo: `cliproxy.service`, `hx-memoria.timer`.
  unit: string;
  // URL sondada quando a unidade está ativa; ausente = sem sonda.
  health?: string;
}

export interface LocalConfig {
  units: LocalUnitConfig[];
  // Pasta de dados do ai-memory; ausente = `$AI_MEMORY_DATA_DIR` ou `~/.local/share/ai-memory`.
  aiMemoryDir?: string;
}

export const LOCAL_UNIT_RE = /^[A-Za-z0-9@:._-]+\.(service|timer|socket|path)$/;

// Sondas padrão (qualquer resposta HTTP < 500 conta como de pé: 401 = proxy/shim exigindo chave).
export const DEFAULT_LOCAL_HEALTH: Record<string, string> = {
  "cliproxy.service": "http://127.0.0.1:8317/v1/models",
  "hx-shim.service": "http://127.0.0.1:8788/openai/v1/models",
  "shim.service": "http://127.0.0.1:8788/openai/v1/models",
  "ai-memory.service": "http://127.0.0.1:49374/healthz",
};

export const DEFAULT_LOCAL_UNITS = [
  "cliproxy.service",
  "hx-shim.service",
  "shim.service",
  "ai-memory.service",
  "hx-memoria.timer",
];

// Unidade legada → a que a substitui (ADR-0046 do hx: o shim antigo deu lugar ao hx-shim).
export const LEGADAS: Record<string, string> = { "shim.service": "hx-shim.service" };

export const LOCAL_CACHE_MS = 10_000;
export const LOCAL_LOG_LIMIT = 20;
export const HEALTH_TIMEOUT_MS = 2_000;

export interface ExecResult {
  code: number;
  stdout: string;
}

export type LocalExec = (argv: string[]) => Promise<ExecResult>;
export type LocalFetch = (input: string, init?: RequestInit) => Promise<Response>;

export const realLocalExec: LocalExec = async (argv) => {
  try {
    const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => proc.kill(), 5_000);
    try {
      const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
      return { code, stdout };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { code: 127, stdout: "" };
  }
};

export type LocalEstado = "ok" | "degradada" | "parado" | "não instalado" | "desconhecido";

export interface LocalUnit {
  name: string;
  instalado: boolean;
  service: VmService | null;
  // CPU média desde a coleta anterior (%); null na primeira coleta.
  cpuPct: number | null;
  // Código HTTP da sonda (0 = falha de conexão); null = sem sonda ou unidade parada.
  health: number | null;
  // Unidade que substitui esta, quando as duas estão ativas ao mesmo tempo.
  legado: string | null;
  estado: LocalEstado;
  motivo: string;
  log: string[];
}

export interface LocalSnapshot {
  coletadoEm: string;
  // null = systemctl respondeu; senão o motivo de não haver estado das unidades.
  erro: string | null;
  units: LocalUnit[];
  memoria: MemoriaSaude | null;
}

export const SHOW_PROPS =
  "Id,LoadState,ActiveState,SubState,MainPID,MemoryCurrent,CPUUsageNSec,ActiveEnterTimestamp,NRestarts";

export function healthOk(code: number): boolean {
  return code > 0 && code < 500;
}

async function probe(fetchFn: LocalFetch, url: string): Promise<number> {
  try {
    const res = await fetchFn(url, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
      redirect: "manual",
    });
    await res.body?.cancel().catch(() => undefined);
    return res.status;
  } catch {
    return 0;
  }
}

function classificar(u: Omit<LocalUnit, "estado" | "motivo">): {
  estado: LocalEstado;
  motivo: string;
} {
  const s = u.service;
  if (!u.instalado || s === null)
    return { estado: "não instalado", motivo: "unidade não instalada" };
  if (s.active === "failed") return { estado: "degradada", motivo: "unidade falhou" };
  if (s.active !== "active") return { estado: "parado", motivo: `unidade ${s.active}` };
  if (u.health !== null && !healthOk(u.health)) {
    return {
      estado: "degradada",
      motivo: u.health === 0 ? "sonda sem resposta" : `sonda HTTP ${u.health}`,
    };
  }
  if (u.legado !== null)
    return { estado: "degradada", motivo: `legado: ativo junto de ${u.legado}` };
  return { estado: "ok", motivo: "tudo em ordem" };
}

export interface LocalDeps {
  exec: LocalExec;
  fetch: LocalFetch;
  now: () => number;
  memoria: MemoriaReader;
}

export interface LocalHub {
  snapshot(): Promise<LocalSnapshot>;
}

export function createLocalHub(config: LocalConfig, deps: LocalDeps): LocalHub {
  const units = config.units.filter((u) => LOCAL_UNIT_RE.test(u.unit));
  const prevCpu = new Map<string, { t: number; ns: number }>();
  let cache: { at: number; promise: Promise<LocalSnapshot> } | null = null;

  async function coletar(t: number): Promise<LocalSnapshot> {
    const coletadoEm = new Date(t).toISOString();
    const memoria = (() => {
      try {
        return deps.memoria();
      } catch {
        return null;
      }
    })();
    if (units.length === 0) return { coletadoEm, erro: null, units: [], memoria };
    let shown: VmService[] = [];
    let erro: string | null = null;
    try {
      const r = await deps.exec([
        "systemctl",
        "--user",
        "show",
        "-p",
        SHOW_PROPS,
        ...units.map((u) => u.unit),
      ]);
      shown = parseShow(r.stdout.split("\n"));
      if (shown.length === 0) erro = `systemctl --user show saiu com código ${r.code}`;
    } catch (e) {
      erro = `systemctl indisponível: ${e instanceof Error ? e.message : String(e)}`;
    }
    const byId = new Map(shown.map((s) => [s.name, s]));
    const ativa = (unit: string): boolean => byId.get(unit)?.active === "active";
    const out = await Promise.all(
      units.map(async (cfg): Promise<LocalUnit> => {
        const s = byId.get(cfg.unit) ?? null;
        if (s === null) {
          return {
            name: cfg.unit,
            instalado: false,
            service: null,
            cpuPct: null,
            health: null,
            legado: null,
            estado: "desconhecido",
            motivo: erro ?? "sem resposta do systemctl",
            log: [],
          };
        }
        const instalado = s.loadState !== "not-found";
        const ativo = instalado && s.active === "active";
        const health =
          ativo && cfg.health !== undefined ? await probe(deps.fetch, cfg.health) : null;
        let cpuPct: number | null = null;
        if (s.cpuNs !== null) {
          const prev = prevCpu.get(cfg.unit);
          if (prev !== undefined && t > prev.t && s.cpuNs >= prev.ns) {
            cpuPct = ((s.cpuNs - prev.ns) / ((t - prev.t) * 1e6)) * 100;
          }
          prevCpu.set(cfg.unit, { t, ns: s.cpuNs });
        }
        const substituta = LEGADAS[cfg.unit];
        const legado = ativo && substituta !== undefined && ativa(substituta) ? substituta : null;
        let log: string[] = [];
        if (instalado) {
          try {
            const r = await deps.exec([
              "journalctl",
              "--user",
              "-u",
              cfg.unit,
              "-n",
              String(LOCAL_LOG_LIMIT),
              "-o",
              "short-iso",
              "--no-pager",
            ]);
            log = r.stdout
              .split("\n")
              .filter((l) => l.trim() !== "" && !l.startsWith("-- "))
              .slice(-LOCAL_LOG_LIMIT)
              .map((l) => redact(l));
          } catch {
            log = [];
          }
        }
        const base = {
          name: cfg.unit,
          instalado,
          service: instalado ? s : null,
          cpuPct,
          health,
          legado,
          log,
        };
        return { ...base, ...classificar(base) };
      }),
    );
    // Unidade legada parada com a substituta no ar: a migração terminou e ela só ocupa uma linha.
    const visiveis = out.filter((u) => {
      const substituta = LEGADAS[u.name];
      return substituta === undefined || ativa(u.name) || !ativa(substituta);
    });
    return { coletadoEm, erro, units: visiveis, memoria };
  }

  return {
    snapshot: () => {
      const t = deps.now();
      if (cache !== null && t - cache.at < LOCAL_CACHE_MS) return cache.promise;
      const promise = coletar(t);
      cache = { at: t, promise };
      return promise;
    },
  };
}

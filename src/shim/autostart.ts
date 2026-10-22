// Sobe o upstream (CLIProxy) se ele não responder quando o shim inicia.
// O processo é iniciado destacado (unref) — sobrevive ao shim de propósito:
// o proxy é infra compartilhada (Claude Code, hx também o usam).
import { appendFileSync, openSync } from "node:fs";
import type { Config } from "./config.ts";

const PROBE_TIMEOUT_MS = 1_000;
const POLL_INTERVAL_MS = 500;

/** 2xx = ok; 401/403 = de pé, só recusou a auth de teste. Ambos contam como vivo. */
export async function upstreamReachable(baseUrl: string): Promise<boolean> {
  try {
    const r = await fetch(`${baseUrl}/models`, {
      headers: { authorization: "Bearer probe" },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return r.ok || r.status === 401 || r.status === 403;
  } catch {
    return false;
  }
}

export interface EnsureResult {
  reachable: boolean;
  started: boolean;
  note: string;
}

export async function ensureUpstream(cfg: Config): Promise<EnsureResult> {
  const { baseUrl, autostart } = cfg.upstream;

  if (await upstreamReachable(baseUrl)) {
    return { reachable: true, started: false, note: "já de pé" };
  }
  if (!autostart.enabled) {
    return { reachable: false, started: false, note: "fora do ar; autostart desligado" };
  }
  if (autostart.command.length === 0) {
    return { reachable: false, started: false, note: "autostart ligado mas 'command' vazio" };
  }

  const [bin, ...args] = autostart.command;
  if (bin === undefined) {
    return { reachable: false, started: false, note: "autostart: 'command' inválido" };
  }

  let sink: number | "ignore" = "ignore";
  if (autostart.log.length > 0) {
    try {
      appendFileSync(
        autostart.log,
        `\n--- anthropic-shim iniciou o upstream em ${new Date().toISOString()} ---\n`,
      );
      sink = openSync(autostart.log, "a");
    } catch {
      sink = "ignore"; // log é best-effort; não impede o spawn
    }
  }

  const proc = Bun.spawn([bin, ...args], {
    cwd: autostart.cwd.length > 0 ? autostart.cwd : undefined,
    stdin: "ignore",
    stdout: sink,
    stderr: sink,
    windowsHide: true,
  });
  proc.unref();

  const deadline = Date.now() + autostart.readyTimeoutMs;
  while (Date.now() < deadline) {
    await Bun.sleep(POLL_INTERVAL_MS);
    if (await upstreamReachable(baseUrl)) {
      return { reachable: true, started: true, note: `subiu (pid ${proc.pid})` };
    }
  }
  return {
    reachable: false,
    started: true,
    note: `processo iniciado (pid ${proc.pid}) mas não respondeu em ${autostart.readyTimeoutMs}ms`,
  };
}

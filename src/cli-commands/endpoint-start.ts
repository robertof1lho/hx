// decisão: ADR-0046 (emenda 2026-10-22: sem systemd o hx sobe o shim e o CLIProxy sob demanda)
// O endpoint de LLM de pé antes do run: quando `GET <base_url>/models` não tem resposta (conexão
// recusada ou tempo esgotado — um 401 ou 5xx é endpoint de pé), o hx sobe o que sabe subir, em
// segundo plano e sem janela de console:
//   1. `[llm] start_cmd`, se declarado — o comando do operador, pelo shell da plataforma;
//   2. senão, sem systemd de usuário e com o base_url no shim ou no CLIProxy que o `hx setup`
//      instalou: o CLIProxy (se fora do ar e instalado) e depois o shim.
// Com systemd, o serviço é dele: nada muda. `HX_NO_AUTOSTART=1` desliga tudo. Os logs ficam em
// `$HX_HOME/logs/` (`start-cmd.log`, `cliproxy.log`, `shim.log`).
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  CLIPROXY_PORT,
  type DetachedOptions,
  type ProxyDeps,
  hasSystemd,
  proxyPaths,
  proxyUp,
  startProxyBackground,
} from "./cliproxy.ts";
import { shimBaseUrl, shimPaths, startShimBackground } from "./shim-service.ts";

/** Espera padrão (ms) pelo endpoint depois de subir o `start_cmd`. */
export const START_WAIT_MS = 20_000;

export interface EndpointStartDeps {
  proxy: ProxyDeps;
  /** `$HX_HOME`. */
  hxHome: string;
  /** Como chamar este hx (`selfCommand()`), para o `hx shim serve`. */
  hx: readonly string[];
  /** Uma linha curta (stderr) quando sobe algo ou falha. */
  err: (line: string) => void;
  waitMs?: number;
}

/**
 * `up`: respondeu (ou nada a fazer); `started`: o hx subiu e o endpoint respondeu; `skipped`: fora
 * do ar, mas não cabe ao hx subir (systemd, `HX_NO_AUTOSTART`, endpoint de terceiros);
 * `failed`: tentou e não respondeu (a linha acionável já foi escrita).
 */
export type EndpointStart = "up" | "started" | "skipped" | "failed";

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/** O base_url é o shim ou o CLIProxy que o `hx setup` gerencia? */
export function managedEndpoint(baseUrl: string): "shim" | "cliproxy" | null {
  const u = trimSlash(baseUrl).replace("://localhost:", "://127.0.0.1:");
  if (u === shimBaseUrl()) return "shim";
  if (u === `http://127.0.0.1:${CLIPROXY_PORT}/v1`) return "cliproxy";
  return null;
}

/** O `start_cmd` pelo shell da plataforma: `cmd.exe /d /s /c` no Windows, `/bin/sh -c` fora. */
export function startCmdArgv(
  cmd: string,
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
): { argv: string[]; windowsVerbatimArguments: boolean } {
  if (platform === "win32")
    return {
      argv: [env.ComSpec || "cmd.exe", "/d", "/s", "/c", `"${cmd}"`],
      windowsVerbatimArguments: true,
    };
  return { argv: ["/bin/sh", "-c", cmd], windowsVerbatimArguments: false };
}

/** Qualquer resposta HTTP conta; a chave vai junto (a sonda é uma chamada como as do run). */
async function endpointAnswers(deps: ProxyDeps, baseUrl: string, key?: string): Promise<boolean> {
  return (await deps.probe(`${trimSlash(baseUrl)}/models`, key || undefined)) !== null;
}

/**
 * Deixa o endpoint de `[llm]` respondendo antes do run (ver o cabeçalho). Nunca lança e nunca
 * espera mais que a espera de cada passo.
 */
export async function ensureEndpointUp(
  llm: { baseUrl: string; startCmd?: string | undefined; apiKey?: string },
  deps: EndpointStartDeps,
): Promise<EndpointStart> {
  const { proxy, err } = deps;
  if (proxy.env.HX_NO_AUTOSTART === "1") return "skipped";
  try {
    if (await endpointAnswers(proxy, llm.baseUrl, llm.apiKey)) return "up";
    if (llm.startCmd) return await runStartCmd(llm, llm.startCmd, deps);
    const managed = managedEndpoint(llm.baseUrl);
    if (!managed || !proxy.spawnDetached || (await hasSystemd(proxy))) return "skipped";
    const paths = proxyPaths(proxy);
    // Atrás do shim o CLIProxy é opcional (setup só com OpenRouter/NVIDIA): sem binário, só o shim.
    if ((managed === "cliproxy" || existsSync(paths.bin)) && !(await proxyUp(proxy))) {
      const r = await startProxyBackground(proxy, paths);
      if (r.ok) err("hx: subi o CLIProxy em segundo plano");
      else {
        err(`hx: ${r.message}`);
        if (managed === "cliproxy") return "failed";
      }
    }
    if (managed === "shim" && !(await endpointAnswers(proxy, llm.baseUrl, llm.apiKey))) {
      const shim = shimPaths(deps.hxHome, proxy.homeDir);
      const r = await startShimBackground(proxy, shim, { hx: deps.hx, hxHome: deps.hxHome });
      if (!r.ok) {
        err(`hx: ${r.message}`);
        return "failed";
      }
      err("hx: subi o shim do hx em segundo plano");
    }
    return "started";
  } catch (e) {
    err(`hx: não consegui subir o endpoint de LLM: ${e instanceof Error ? e.message : String(e)}`);
    return "failed";
  }
}

async function runStartCmd(
  llm: { baseUrl: string; apiKey?: string },
  cmd: string,
  deps: EndpointStartDeps,
): Promise<EndpointStart> {
  const { proxy, err } = deps;
  const baseUrl = llm.baseUrl;
  if (!proxy.spawnDetached) return "skipped";
  const log = join(deps.hxHome, "logs", "start-cmd.log");
  const shell = startCmdArgv(cmd, proxy.platform, proxy.env);
  // No Windows o cmd.exe não fica solto (DETACHED_PROCESS): sem console, o filho dele abriria uma
  // janela nova; com `windowsHide` ele ganha um console oculto que os filhos herdam.
  const failed = proxy.spawnDetached(shell.argv, {
    log,
    detached: proxy.platform !== "win32",
    windowsVerbatimArguments: shell.windowsVerbatimArguments,
  });
  if (failed) {
    err(`hx: [llm].start_cmd não rodou: ${failed}`);
    return "failed";
  }
  const waitMs = deps.waitMs ?? START_WAIT_MS;
  for (let t = 0; t <= waitMs; t += 500) {
    if (await endpointAnswers(proxy, baseUrl, llm.apiKey)) {
      err("hx: subi o endpoint de LLM em segundo plano ([llm].start_cmd)");
      return "started";
    }
    await proxy.sleep(500);
  }
  err(
    `hx: rodei [llm].start_cmd, mas ${trimSlash(baseUrl)} não respondeu em ${Math.round(waitMs / 1000)} s — veja ${log}`,
  );
  return "failed";
}

/**
 * O `spawnDetached` de verdade: stdout/stderr anexados ao log, stdin fechado, sem janela
 * (`windowsHide`) e, com `detached`, em sessão própria (POSIX `setsid`; Windows
 * `DETACHED_PROCESS`), solto do hx (`unref`).
 */
export function spawnDetached(cmd: string[], opts: DetachedOptions): string | null {
  try {
    mkdirSync(dirname(opts.log), { recursive: true });
    const fd = openSync(opts.log, "a");
    try {
      const p = Bun.spawn(cmd, {
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        env: { ...process.env, ...(opts.env ?? {}) },
        stdin: "ignore",
        stdout: fd,
        stderr: fd,
        detached: opts.detached,
        windowsHide: true,
        windowsVerbatimArguments: opts.windowsVerbatimArguments ?? false,
      });
      p.unref();
    } finally {
      closeSync(fd);
    }
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

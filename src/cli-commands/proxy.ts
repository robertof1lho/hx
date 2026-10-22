// decisão: ADR-0045 (o hx gerencia o CLIProxy), ADR-0046 (o shim mora no hx)
// `hx proxy` — a pilha de modelo do operador num comando só, no estilo do `stack`:
//   login [openai|claude|gemini]  refaz o OAuth do provedor no CLIProxy (imprime o link)
//   status                        serviços, endpoints e provedores conectados
//   up | down | restart           sobe, para ou reinicia o CLIProxy e o shim (systemd de usuário)
//   logs                          as últimas linhas dos dois serviços
//   install                       instala/configura CLIProxy e shim sem fazer login
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import type { Asker } from "./asker.ts";
import {
  CLIPROXY_UNIT,
  PROVIDERS,
  type Provider,
  type ProxyDeps,
  connectedProviders,
  embeddedCliproxy,
  ensureProxy,
  hasSystemd,
  loginProvider,
  providerOf,
  proxyPaths,
  proxyUp,
  startProxyBackground,
  statusLines,
  systemctl,
} from "./cliproxy.ts";
import { spawnDetached } from "./endpoint-start.ts";
import {
  SHIM_UNIT,
  ensureShim,
  findUpstreamKey,
  shimPaths,
  shimStatusLines,
  startShimBackground,
} from "./shim-service.ts";

export const PROXY_USAGE =
  "uso: hx proxy <login [openai|claude|gemini] | status | up | down | restart | logs | install>";

export interface ProxyCommandDeps {
  proxy: ProxyDeps;
  /** `$HX_HOME`. */
  hxHome: string;
  /** Como chamar este hx (`selfCommand()`), para a unit do shim. */
  hx: readonly string[];
  out: (line: string) => void;
  err: (line: string) => void;
  /** Terminal para o menu do `hx proxy login` sem provedor; ausente = sem perguntas. */
  asker?: Asker;
}

/** O menu do `hx proxy login`: cada provedor com o estado da conta; null = nenhuma escolha. */
export async function askLoginProvider(
  asker: Asker,
  authDir: string,
  out: (line: string) => void,
): Promise<Provider | null> {
  const count = connectedProviders(authDir);
  const title = "Refazer o login de qual conta?";
  const hint = (n: number) => (n ? `✓ ${n} conta${n > 1 ? "s" : ""}` : "— sem login");
  if (asker.select) {
    const a = await asker.select(
      title,
      PROVIDERS.map((p) => ({ label: p.label, hint: hint(count[p.id]) })),
    );
    return "index" in a ? (PROVIDERS[a.index] ?? null) : null;
  }
  out(title);
  PROVIDERS.forEach((p, i) => out(`  ${i + 1}. ${p.label.padEnd(20)} ${hint(count[p.id])}`));
  const k = Number((await asker.ask("escolha: ")).trim());
  return Number.isInteger(k) ? (PROVIDERS[k - 1] ?? null) : null;
}

export async function proxyCommand(
  args: readonly string[],
  deps: ProxyCommandDeps,
): Promise<number> {
  const { out, err, proxy } = deps;
  const [sub, arg] = args;
  const paths = proxyPaths(proxy);
  const shim = shimPaths(deps.hxHome, proxy.homeDir);
  const showStatus = async (): Promise<void> => {
    for (const l of await statusLines(proxy, paths)) out(l);
    for (const l of await shimStatusLines(proxy, shim)) out(l);
  };
  const units = (): string[] =>
    [
      existsSync(paths.unit) ? CLIPROXY_UNIT : null,
      existsSync(shim.unit) ? SHIM_UNIT : null,
    ].filter((u): u is string => u !== null);
  switch (sub) {
    case "login": {
      const provider = arg
        ? providerOf(arg)
        : deps.asker
          ? await askLoginProvider(deps.asker, paths.authDir, out)
          : null;
      if (!provider) {
        err(`hx proxy login: diga o provedor (${PROVIDERS.map((p) => p.id).join(", ")})`);
        return 2;
      }
      const a = deps.asker;
      const r = await loginProvider(proxy, paths, provider, {
        ...(a?.note ? { note: (t: string, l: readonly string[]) => a.note?.(t, l) } : {}),
        ...(a?.pause ? { pause: () => a.pause?.() } : {}),
        ...(a?.resume ? { resume: () => a.resume?.() } : {}),
        managed: await hasSystemd(proxy),
        out,
      });
      (r.ok ? out : err)(`${r.ok ? "✓" : "✗"} ${r.message}`);
      return r.ok ? 0 : 1;
    }
    case "status":
      await showStatus();
      return 0;
    case "up":
    case "down":
    case "restart": {
      if (!(await hasSystemd(proxy))) {
        // Sem systemd o `up` sobe em segundo plano o que estiver fora do ar (endpoint-start.ts);
        // parar e reiniciar ficam com o operador.
        if (sub !== "up" || !proxy.spawnDetached) {
          err("hx proxy: sem systemd de usuário aqui; suba o CLIProxy e o `hx shim serve` à mão");
          return 1;
        }
        let ok = true;
        if (existsSync(paths.bin) && !(await proxyUp(proxy))) {
          const r = await startProxyBackground(proxy, paths);
          (r.ok ? out : err)(`${r.ok ? "✓" : "✗"} ${r.message}`);
          ok &&= r.ok;
        }
        if (existsSync(shim.config)) {
          const r = await startShimBackground(proxy, shim, { hx: deps.hx, hxHome: deps.hxHome });
          (r.ok ? out : err)(`${r.ok ? "✓" : "✗"} ${r.message}`);
          ok &&= r.ok;
        }
        await showStatus();
        return ok ? 0 : 1;
      }
      const list = units();
      if (!list.length) {
        err("hx proxy: nenhum serviço instalado (hx setup ou hx proxy install)");
        return 1;
      }
      // Para: o shim antes do proxy; sobe: o proxy antes do shim.
      const ordered = sub === "down" ? [...list].reverse() : list;
      const verb = sub === "up" ? "start" : sub === "down" ? "stop" : "restart";
      for (const u of ordered) {
        const r = await systemctl(proxy, verb, u);
        if (r.code !== 0) err(`✗ ${verb} ${u}: ${r.stderr.trim()}`);
      }
      if (sub !== "down") await proxy.sleep(1_500);
      await showStatus();
      return 0;
    }
    case "logs": {
      const list = units();
      if (!list.length) {
        err("hx proxy: nenhum serviço instalado (hx setup ou hx proxy install)");
        return 1;
      }
      return proxy.interactive(
        [
          "journalctl",
          "--user",
          ...list.flatMap((u) => ["-u", u]),
          "-n",
          "40",
          "--no-pager",
          "-o",
          "cat",
        ],
        proxy.homeDir,
      );
    }
    case "install": {
      const p = await ensureProxy(proxy, paths);
      for (const l of p.lines) out(l);
      if (!p.ok) return 1;
      const upstreamKey = await findUpstreamKey(proxy, shim, p.key);
      if (!upstreamKey)
        out(
          "⚠ não achei a chave do CLIProxy (config.yaml que já existia): grave-a em $HX_HOME/shim.env como CLIPROXY_KEY=… e rode `hx proxy restart`",
        );
      const s = await ensureShim(proxy, shim, { hx: deps.hx, hxHome: deps.hxHome, upstreamKey });
      for (const l of s.lines) out(l);
      return s.ok ? 0 : 1;
    }
    default:
      err(PROXY_USAGE);
      return 2;
  }
}

/** As dependências de verdade: processos, rede local e relógio desta máquina. */
export function realProxyDeps(): ProxyDeps {
  return {
    env: process.env,
    homeDir: homedir(),
    platform: process.platform,
    arch: process.arch,
    fetch: (url) => fetch(url, { signal: AbortSignal.timeout(120_000) }),
    run: async (cmd) => {
      try {
        const p = Bun.spawn(cmd, {
          stdout: "pipe",
          stderr: "pipe",
          stdin: "ignore",
          windowsHide: true,
        });
        const [stdout, stderr, code] = await Promise.all([
          new Response(p.stdout).text(),
          new Response(p.stderr).text(),
          p.exited,
        ]);
        return { code, stdout, stderr };
      } catch (e) {
        return { code: 127, stdout: "", stderr: e instanceof Error ? e.message : String(e) };
      }
    },
    interactive: async (cmd, cwd, opts) => {
      const filter = opts?.filter;
      if (!filter) {
        const p = Bun.spawn(cmd, {
          cwd,
          stdin: "inherit",
          stdout: "inherit",
          stderr: "inherit",
          windowsHide: true,
        });
        return p.exited;
      }
      const p = Bun.spawn(cmd, {
        cwd,
        stdin: "inherit",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      const pump = async (stream: ReadableStream<Uint8Array>) => {
        const decoder = new TextDecoder();
        let rest = "";
        for await (const chunk of stream) {
          rest += decoder.decode(chunk, { stream: true });
          const lines = rest.split("\n");
          rest = lines.pop() ?? "";
          for (const l of lines) {
            const shown = filter(l);
            if (shown !== null) process.stdout.write(`${shown}\n`);
          }
        }
        const shown = rest ? filter(rest) : null;
        if (shown !== null) process.stdout.write(`${shown}\n`);
      };
      await Promise.all([pump(p.stdout), pump(p.stderr)]);
      return p.exited;
    },
    probe: async (url, key) => {
      try {
        const r = await fetch(url, {
          headers: key ? { authorization: `Bearer ${key}` } : {},
          signal: AbortSignal.timeout(3_000),
        });
        await r.body?.cancel();
        return r.status;
      } catch {
        return null;
      }
    },
    sleep: (ms) => Bun.sleep(ms),
    embedded: embeddedCliproxy,
    spawnDetached,
  };
}

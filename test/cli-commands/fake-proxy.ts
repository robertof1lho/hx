// Máquina falsa para o CLIProxy e o shim (ADR-0045/0046): systemd de usuário com units ligadas e
// desligadas, o `/v1/models` do proxy aceitando só as chaves válidas, o `/openai/v1/models` do
// shim aceitando a `HX_PROXY_KEY` do `shim.env` e o login gravando a credencial no auth-dir.
// Nada vai à rede nem roda processo de verdade.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type DetachedOptions,
  PROVIDERS,
  type ProxyDeps,
  envFileValue,
} from "../../src/cli-commands/cliproxy.ts";

export interface FakeMachine {
  deps: ProxyDeps;
  homeDir: string;
  hxHome: string;
  /** Cada comando rodado (`run` e `interactive`), na ordem. */
  calls: string[][];
  active: Set<string>;
  /** Chaves que o CLIProxy aceita (o config criado pelo hx entra aqui ao subir). */
  proxyKeys: Set<string>;
  systemd: boolean;
  /** O login falha (código ≠ 0) sem gravar credencial. */
  loginFails: boolean;
  /** Cada processo subido em segundo plano (`spawnDetached`), na ordem. */
  spawned: { cmd: string[]; opts: DetachedOptions }[];
}

/**
 * `spawn: true` dá à máquina o `spawnDetached`: o binário do CLIProxy liga `cliproxy.service`,
 * `hx shim serve` liga `hx-shim.service` (o que o probe enxerga); nada roda de verdade.
 */
export function fakeMachine(
  over: Partial<Pick<FakeMachine, "systemd">> & { spawn?: boolean } = {},
): FakeMachine {
  const homeDir = mkdtempSync(join(tmpdir(), "hx-fake-home-"));
  const hxHome = join(homeDir, ".hx");
  mkdirSync(hxHome, { recursive: true });
  const m: FakeMachine = {
    deps: undefined as unknown as ProxyDeps,
    homeDir,
    hxHome,
    calls: [],
    active: new Set(),
    proxyKeys: new Set(),
    systemd: over.systemd ?? true,
    loginFails: false,
    spawned: [],
  };
  const proxyConfig = join(homeDir, ".local", "bin", "cliproxy", "config.yaml");
  const acceptConfigKeys = () => {
    if (existsSync(proxyConfig))
      for (const k of readFileSync(proxyConfig, "utf8").matchAll(/^\s+- "([^"]+)"/gm))
        if (k[1]) m.proxyKeys.add(k[1]);
  };
  let n = 0;
  m.deps = {
    env: {},
    homeDir,
    platform: "linux",
    arch: "x64",
    fetch: async () => {
      throw new Error("rede proibida no teste");
    },
    run: async (cmd) => {
      m.calls.push(cmd);
      if (cmd[0] !== "systemctl") return { code: 0, stdout: "", stderr: "" };
      if (!m.systemd) return { code: 1, stdout: "", stderr: "sem sessão" };
      const [, , verb, unit = ""] = cmd;
      if (verb === "is-active")
        return { code: 0, stdout: m.active.has(unit) ? "active\n" : "inactive\n", stderr: "" };
      if (verb === "start" || verb === "restart" || verb === "enable") {
        const target = cmd.at(-1) ?? unit;
        if (verb !== "enable" || cmd.includes("--now")) m.active.add(target);
        // O proxy, ao subir, aceita as chaves do config dele (o que o hx acabou de escrever).
        const config = join(homeDir, ".local", "bin", "cliproxy", "config.yaml");
        if (target === "cliproxy.service" && existsSync(config))
          for (const k of readFileSync(config, "utf8").matchAll(/^\s+- "([^"]+)"/gm))
            if (k[1]) m.proxyKeys.add(k[1]);
      }
      if (verb === "stop") m.active.delete(unit);
      return { code: 0, stdout: "", stderr: "" };
    },
    interactive: async (cmd) => {
      m.calls.push(cmd);
      const flag = cmd.find((a) => a.endsWith("-login"));
      const p = PROVIDERS.find((x) => flag === `-${x.login}` || flag === `-${x.deviceLogin}`);
      if (!p) return 0;
      if (m.loginFails) return 1;
      const dir = join(homeDir, ".cli-proxy-api");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${p.auth}-pessoa@example.com.json`), "{}");
      return 0;
    },
    probe: async (url, key) => {
      if (url.includes(":8317/")) {
        if (!m.active.has("cliproxy.service")) return null;
        if (!key) return 401;
        return m.proxyKeys.has(key) ? 200 : 401;
      }
      if (url.includes(":8788/")) {
        if (!m.active.has("hx-shim.service")) return null;
        return key && key === envFileValue(join(hxHome, "shim.env"), "HX_PROXY_KEY") ? 200 : 401;
      }
      return null;
    },
    sleep: async () => {},
    randomKey: () => `chave-${++n}`,
  };
  if (over.spawn)
    m.deps.spawnDetached = (cmd, opts) => {
      m.spawned.push({ cmd, opts });
      if (/cli-proxy-api(\.exe)?$/.test(cmd[0] ?? "")) {
        m.active.add("cliproxy.service");
        acceptConfigKeys();
      } else if (cmd.slice(-2).join(" ") === "shim serve") m.active.add("hx-shim.service");
      return null;
    };
  return m;
}

/** Um CLIProxy já instalado pelo operador (binário + config + unit), como o `stack` deixa. */
export function existingProxy(m: FakeMachine, key: string): void {
  const dir = join(m.homeDir, ".local", "bin", "cliproxy");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "cli-proxy-api"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(join(dir, "config.yaml"), 'auth-dir: "~/.cli-proxy-api"\napi-keys:\n  - "x"\n');
  const units = join(m.homeDir, ".config", "systemd", "user");
  mkdirSync(units, { recursive: true });
  writeFileSync(join(units, "cliproxy.service"), "[Service]\n");
  m.active.add("cliproxy.service");
  m.proxyKeys.add(key);
}

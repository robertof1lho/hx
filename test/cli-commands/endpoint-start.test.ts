// ADR-0046 (emenda 2026-10-22): sem systemd o hx sobe o CLIProxy e o shim sob demanda, e
// `[llm].start_cmd` sobe um endpoint do operador. Máquina falsa: nada vai à rede nem roda de verdade.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureProxy, proxyPaths } from "../../src/cli-commands/cliproxy.ts";
import {
  type EndpointStartDeps,
  ensureEndpointUp,
  managedEndpoint,
  startCmdArgv,
} from "../../src/cli-commands/endpoint-start.ts";
import { proxyCommand } from "../../src/cli-commands/proxy.ts";
import { ensureShim, shimBaseUrl, shimPaths } from "../../src/cli-commands/shim-service.ts";
import { type FakeMachine, fakeMachine } from "./fake-proxy.ts";

const OUTRO = "http://127.0.0.1:9999/v1";

function startDeps(m: FakeMachine): { deps: EndpointStartDeps; err: string[] } {
  const err: string[] = [];
  return {
    err,
    deps: { proxy: m.deps, hxHome: m.hxHome, hx: ["hx"], err: (l) => err.push(l), waitMs: 2_000 },
  };
}

/** CLIProxy instalado pelo `hx setup` (binário + config com a chave) e o `shim.env` do hx. */
function installed(m: FakeMachine): void {
  const dir = join(m.homeDir, ".local", "bin", "cliproxy");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "cli-proxy-api"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(join(dir, "config.yaml"), 'api-keys:\n  - "up"\n');
  writeFileSync(join(m.hxHome, "shim.env"), "HX_PROXY_KEY=hx-k\nCLIPROXY_KEY=up\n");
}

test("endpoint gerenciado: shim e CLIProxy de 127.0.0.1 (ou localhost), barra final tolerada", () => {
  expect(managedEndpoint(`${shimBaseUrl()}/`)).toBe("shim");
  expect(managedEndpoint("http://localhost:8317/v1")).toBe("cliproxy");
  expect(managedEndpoint(OUTRO)).toBeNull();
});

test("start_cmd pelo shell da plataforma: /bin/sh -c fora do Windows, cmd.exe /d /s /c nele", () => {
  expect(startCmdArgv("a b", "linux", {})).toEqual({
    argv: ["/bin/sh", "-c", "a b"],
    windowsVerbatimArguments: false,
  });
  expect(startCmdArgv("a b", "win32", { ComSpec: "C:\\cmd.exe" })).toEqual({
    argv: ["C:\\cmd.exe", "/d", "/s", "/c", '"a b"'],
    windowsVerbatimArguments: true,
  });
});

test("endpoint de pé: não sobe nada", async () => {
  const m = fakeMachine({ systemd: false, spawn: true });
  installed(m);
  m.active.add("cliproxy.service").add("hx-shim.service");
  const s = startDeps(m);
  expect(await ensureEndpointUp({ baseUrl: shimBaseUrl(), startCmd: "x" }, s.deps)).toBe("up");
  expect(m.spawned).toEqual([]);
  expect(s.err).toEqual([]);
});

test("401 ou 5xx é endpoint de pé: nem start_cmd nem serviço", async () => {
  for (const status of [401, 503]) {
    const m = fakeMachine({ systemd: false, spawn: true });
    m.deps.probe = async () => status;
    const s = startDeps(m);
    expect(await ensureEndpointUp({ baseUrl: OUTRO, startCmd: "x" }, s.deps)).toBe("up");
    expect(m.spawned).toEqual([]);
  }
});

test("start_cmd: conexão recusada → roda o comando solto, oculto, log em $HX_HOME/logs, e espera", async () => {
  const m = fakeMachine({ systemd: true, spawn: true });
  let up = false;
  m.deps.probe = async (url) => (url === `${OUTRO}/models` && up ? 200 : null);
  m.deps.spawnDetached = (cmd, opts) => {
    m.spawned.push({ cmd, opts });
    up = true;
    return null;
  };
  const s = startDeps(m);
  expect(
    await ensureEndpointUp({ baseUrl: OUTRO, startCmd: "meu-servidor --porta 9999" }, s.deps),
  ).toBe("started");
  expect(m.spawned).toHaveLength(1);
  expect(m.spawned[0]?.cmd).toEqual(["/bin/sh", "-c", "meu-servidor --porta 9999"]);
  expect(m.spawned[0]?.opts.log).toBe(join(m.hxHome, "logs", "start-cmd.log"));
  expect(m.spawned[0]?.opts.detached).toBe(true);
  expect(s.err).toEqual(["hx: subi o endpoint de LLM em segundo plano ([llm].start_cmd)"]);
});

test("start_cmd no Windows: cmd.exe com a linha literal, sem DETACHED_PROCESS (console oculto)", async () => {
  const m = fakeMachine({ systemd: false, spawn: true });
  m.deps.platform = "win32";
  const s = startDeps(m);
  // Nunca responde: a espera acaba e a linha aponta o log.
  expect(await ensureEndpointUp({ baseUrl: OUTRO, startCmd: "start.bat" }, s.deps)).toBe("failed");
  expect(m.spawned[0]?.cmd.slice(1)).toEqual(["/d", "/s", "/c", '"start.bat"']);
  expect(m.spawned[0]?.opts).toMatchObject({ detached: false, windowsVerbatimArguments: true });
  expect(s.err.join("\n")).toContain("start-cmd.log");
});

test("start_cmd que nem roda: uma linha acionável, sem esperar", async () => {
  const m = fakeMachine({ systemd: false });
  m.deps.spawnDetached = () => "ENOENT";
  const s = startDeps(m);
  expect(await ensureEndpointUp({ baseUrl: OUTRO, startCmd: "x" }, s.deps)).toBe("failed");
  expect(s.err).toEqual(["hx: [llm].start_cmd não rodou: ENOENT"]);
});

test("sem systemd e shim gerenciado fora do ar: sobe o CLIProxy e depois o shim, soltos", async () => {
  const m = fakeMachine({ systemd: false, spawn: true });
  installed(m);
  const s = startDeps(m);
  expect(await ensureEndpointUp({ baseUrl: shimBaseUrl() }, s.deps)).toBe("started");
  const paths = proxyPaths(m.deps);
  expect(m.spawned.map((x) => x.cmd)).toEqual([
    [paths.bin, "-config", paths.config],
    ["hx", "shim", "serve"],
  ]);
  expect(m.spawned[0]?.opts).toMatchObject({
    cwd: paths.dir,
    detached: true,
    log: join(m.hxHome, "logs", "cliproxy.log"),
  });
  expect(m.spawned[1]?.opts).toMatchObject({
    detached: true,
    log: join(m.hxHome, "logs", "shim.log"),
    env: { HX_HOME: m.hxHome, HX_PROXY_KEY: "hx-k", CLIPROXY_KEY: "up" },
  });
  expect(s.err).toEqual([
    "hx: subi o CLIProxy em segundo plano",
    "hx: subi o shim do hx em segundo plano",
  ]);
});

test("sem systemd, só o shim fora do ar: o CLIProxy de pé fica como está", async () => {
  const m = fakeMachine({ systemd: false, spawn: true });
  installed(m);
  m.active.add("cliproxy.service");
  expect(await ensureEndpointUp({ baseUrl: shimBaseUrl() }, startDeps(m).deps)).toBe("started");
  expect(m.spawned.map((x) => x.cmd)).toEqual([["hx", "shim", "serve"]]);
});

test("base_url no CLIProxy sem binário: falha com o comando que instala", async () => {
  const m = fakeMachine({ systemd: false, spawn: true });
  const s = startDeps(m);
  expect(await ensureEndpointUp({ baseUrl: "http://127.0.0.1:8317/v1" }, s.deps)).toBe("failed");
  expect(m.spawned).toEqual([]);
  expect(s.err.join("\n")).toContain("hx proxy install");
});

test("com systemd, HX_NO_AUTOSTART=1 ou endpoint de terceiros sem start_cmd: nada muda", async () => {
  const comSystemd = fakeMachine({ systemd: true, spawn: true });
  installed(comSystemd);
  expect(await ensureEndpointUp({ baseUrl: shimBaseUrl() }, startDeps(comSystemd).deps)).toBe(
    "skipped",
  );
  expect(comSystemd.spawned).toEqual([]);

  const desligado = fakeMachine({ systemd: false, spawn: true });
  installed(desligado);
  desligado.deps.env = { HX_NO_AUTOSTART: "1" };
  let probes = 0;
  desligado.deps.probe = async () => {
    probes++;
    return null;
  };
  expect(
    await ensureEndpointUp({ baseUrl: shimBaseUrl(), startCmd: "x" }, startDeps(desligado).deps),
  ).toBe("skipped");
  expect(desligado.spawned).toEqual([]);
  expect(probes).toBe(0);

  const terceiro = fakeMachine({ systemd: false, spawn: true });
  expect(await ensureEndpointUp({ baseUrl: OUTRO }, startDeps(terceiro).deps)).toBe("skipped");
  expect(terceiro.spawned).toEqual([]);
});

test("hx setup sem systemd: ensureProxy e ensureShim terminam com o shim respondendo", async () => {
  const m = fakeMachine({ systemd: false, spawn: true });
  const paths = proxyPaths(m.deps);
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(paths.bin, "#!/bin/sh\n", { mode: 0o755 });
  const p = await ensureProxy(m.deps, paths);
  expect(p.ok).toBe(true);
  expect(p.lines.join("\n")).not.toContain("você mesmo");
  expect(p.lines.at(-1)).toContain("CLIProxy de pé em segundo plano");
  const shim = shimPaths(m.hxHome, m.homeDir);
  const s = await ensureShim(m.deps, shim, {
    hx: ["hx"],
    hxHome: m.hxHome,
    upstreamKey: p.key ?? "",
  });
  expect(s.ok).toBe(true);
  expect(s.lines.at(-1)).toContain("shim de pé em segundo plano");
  expect(await m.deps.probe(`${shimBaseUrl()}/models`, s.key)).toBe(200);
  expect(m.spawned.map((x) => x.cmd.at(-1))).toEqual([paths.config, "serve"]);
});

test("hx proxy up sem systemd: sobe em segundo plano o que estiver fora do ar", async () => {
  const m = fakeMachine({ systemd: false, spawn: true });
  installed(m);
  writeFileSync(join(m.hxHome, "shim.toml"), "");
  const out: string[] = [];
  const err: string[] = [];
  const code = await proxyCommand(["up"], {
    proxy: m.deps,
    hxHome: m.hxHome,
    hx: ["hx"],
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  expect(err).toEqual([]);
  expect(code).toBe(0);
  expect(m.spawned).toHaveLength(2);
  expect(out.join("\n")).toContain("shim de pé em segundo plano");
});

test("a sonda leva a chave do run (o endpoint vê a mesma autenticação das chamadas)", async () => {
  const m = fakeMachine({ systemd: false, spawn: true });
  const keys: (string | undefined)[] = [];
  m.deps.probe = async (_url, key) => {
    keys.push(key);
    return 200;
  };
  expect(await ensureEndpointUp({ baseUrl: OUTRO, apiKey: "k" }, startDeps(m).deps)).toBe("up");
  expect(keys).toEqual(["k"]);
});

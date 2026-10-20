// ADR-0045/0046: CLIProxy e shim gerenciados pelo hx — instalação com SHA-256 fixado, config e
// unit só quando faltam, login com a unit parada, chave achada por teste, `hx proxy`.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLIPROXY_SHA256,
  assetSuffix,
  authDirFromConfig,
  connectedProviders,
  ensureProxy,
  installCliproxy,
  loginOutputFilter,
  loginPlan,
  loginProvider,
  providerOf,
  proxyPaths,
  sshSession,
} from "../../src/cli-commands/cliproxy.ts";
import { proxyCommand } from "../../src/cli-commands/proxy.ts";
import {
  enableExtraProvider,
  ensureShim,
  findUpstreamKey,
  shimPaths,
} from "../../src/cli-commands/shim-service.ts";
import { existingProxy, fakeMachine } from "./fake-proxy.ts";

test("provedores: menu na ordem pedida e apelidos", () => {
  expect(providerOf("openai")?.login).toBe("codex-login");
  expect(providerOf("Anthropic")?.id).toBe("claude");
  expect(providerOf("google")?.login).toBe("antigravity-login");
  expect(providerOf("mistral")).toBeNull();
});

test("auth-dir: v8 em oauth:, legado no topo, padrão sem config", () => {
  expect(authDirFromConfig('oauth:\n  auth-dir: "~/x"\n', "/h")).toBe("/h/x");
  expect(authDirFromConfig("auth-dir: /abs/y # comentário\n", "/h")).toBe("/abs/y");
  expect(authDirFromConfig(null, "/h")).toBe("/h/.cli-proxy-api");
});

test("asset: linux/darwin em amd64/aarch64; o resto sem build", () => {
  expect(assetSuffix("linux", "x64")).toBe("linux_amd64");
  expect(assetSuffix("darwin", "arm64")).toBe("darwin_aarch64");
  expect(assetSuffix("freebsd", "x64")).toBeNull();
});

async function tarball(): Promise<Uint8Array> {
  const dir = mkdtempSync(join(tmpdir(), "hx-tar-"));
  writeFileSync(join(dir, "cli-proxy-api"), "#!/bin/sh\necho proxy\n");
  const out = join(dir, "a.tar.gz");
  Bun.spawnSync(["tar", "-czf", out, "-C", dir, "cli-proxy-api"]);
  return new Uint8Array(await Bun.file(out).arrayBuffer());
}

test("install: checksum errado não instala nada; certo instala 0755", async () => {
  const m = fakeMachine();
  const bytes = await tarball();
  m.deps.fetch = async () => new Response(bytes);
  m.deps.run = async (cmd) => {
    const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
    return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
  };
  const paths = proxyPaths(m.deps);
  const bad = await installCliproxy(m.deps, paths);
  expect(bad.ok).toBe(false);
  expect(bad.message).toContain("checksum");
  expect(existsSync(paths.bin)).toBe(false);
  const real = CLIPROXY_SHA256.linux_amd64 ?? "";
  CLIPROXY_SHA256.linux_amd64 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  try {
    const ok = await installCliproxy(m.deps, paths);
    expect(ok.ok).toBe(true);
    expect(statSync(paths.bin).mode & 0o777).toBe(0o755);
  } finally {
    CLIPROXY_SHA256.linux_amd64 = real;
  }
});

test("ensureProxy: máquina limpa ganha config 0600 com chave nova, unit e serviço de pé", async () => {
  const m = fakeMachine();
  const paths = proxyPaths(m.deps);
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(paths.bin, "#!/bin/sh\n");
  const r = await ensureProxy(m.deps, paths);
  expect(r.ok).toBe(true);
  expect(r.key).toBe("chave-1");
  const config = readFileSync(paths.config, "utf8");
  expect(config).toContain('host: "127.0.0.1"');
  expect(config).toContain('- "chave-1"');
  expect(statSync(paths.config).mode & 0o777).toBe(0o600);
  expect(readFileSync(paths.unit, "utf8")).toContain(
    `ExecStart=${paths.bin} -config ${paths.config}`,
  );
  expect(m.active.has("cliproxy.service")).toBe(true);
});

test("ensureProxy: o que o operador já tem fica intacto", async () => {
  const m = fakeMachine();
  existingProxy(m, "chave-do-operador");
  const paths = proxyPaths(m.deps);
  const antes = readFileSync(paths.config, "utf8");
  const r = await ensureProxy(m.deps, paths);
  expect(r.ok).toBe(true);
  expect(r.key).toBeUndefined();
  expect(readFileSync(paths.config, "utf8")).toBe(antes);
  expect(readFileSync(paths.unit, "utf8")).toBe("[Service]\n");
});

test("login: para a unit, roda -<provedor>-login -no-browser na pasta do proxy e sobe de novo", async () => {
  const m = fakeMachine();
  existingProxy(m, "k");
  const paths = proxyPaths(m.deps);
  const provider = providerOf("claude");
  if (!provider) throw new Error("claude");
  const r = await loginProvider(m.deps, paths, provider, { managed: true, out: () => {} });
  expect(r.ok).toBe(true);
  const seq = m.calls.map((c) => c.join(" "));
  const stop = seq.indexOf("systemctl --user stop cliproxy.service");
  const login = seq.findIndex((c) => c.includes("-claude-login -no-browser"));
  const start = seq.indexOf("systemctl --user start cliproxy.service");
  expect(stop).toBeGreaterThanOrEqual(0);
  expect(login).toBeGreaterThan(stop);
  expect(start).toBeGreaterThan(login);
  expect(connectedProviders(paths.authDir).claude).toBe(1);
});

test("login que falha ainda sobe o proxy de volta", async () => {
  const m = fakeMachine();
  existingProxy(m, "k");
  m.loginFails = true;
  const provider = providerOf("openai");
  if (!provider) throw new Error("openai");
  const r = await loginProvider(m.deps, proxyPaths(m.deps), provider, {
    managed: true,
    out: () => {},
  });
  expect(r.ok).toBe(false);
  expect(m.active.has("cliproxy.service")).toBe(true);
});

test("chave do CLIProxy: a primeira candidata que abre o /v1/models", async () => {
  const m = fakeMachine();
  existingProxy(m, "boa");
  m.deps.env = { CLIPROXY_KEY: "ruim", HX_PROXY_KEY: "boa" };
  const shim = shimPaths(m.hxHome, m.homeDir);
  expect(await findUpstreamKey(m.deps, shim)).toBe("boa");
  m.deps.env = {};
  expect(await findUpstreamKey(m.deps, shim)).toBe("");
});

test("ensureShim: toml, shim.env 0600 com as duas chaves, unit com `hx shim serve`, de pé", async () => {
  const m = fakeMachine();
  const shim = shimPaths(m.hxHome, m.homeDir);
  const r = await ensureShim(m.deps, shim, {
    hx: ["/opt/hx/bin/hx"],
    hxHome: m.hxHome,
    upstreamKey: "chave-proxy",
  });
  expect(r.ok).toBe(true);
  const env = readFileSync(shim.env, "utf8");
  expect(env).toContain(`HX_PROXY_KEY=${r.key}`);
  expect(env).toContain("CLIPROXY_KEY=chave-proxy");
  expect(statSync(shim.env).mode & 0o777).toBe(0o600);
  expect(readFileSync(shim.config, "utf8")).toContain('base_url    = "http://127.0.0.1:8317/v1"');
  expect(readFileSync(shim.unit, "utf8")).toContain("ExecStart=/opt/hx/bin/hx shim serve");
  // Rodar de novo reaproveita a chave do hx (os .env dos projetos continuam valendo).
  const again = await ensureShim(m.deps, shim, {
    hx: ["/opt/hx/bin/hx"],
    hxHome: m.hxHome,
    upstreamKey: "",
  });
  expect(again.key).toBe(r.key);
});

test("ensureShim: com o shim antigo (shim.service) ativo, para e explica a migração", async () => {
  const m = fakeMachine();
  m.active.add("shim.service");
  const r = await ensureShim(m.deps, shimPaths(m.hxHome, m.homeDir), {
    hx: ["hx"],
    hxHome: m.hxHome,
    upstreamKey: "",
  });
  expect(r.ok).toBe(false);
  expect(r.lines.join("\n")).toContain("systemctl --user disable --now shim.service");
});

test("provedor extra liga a seção do shim e guarda a chave no shim.env", () => {
  const m = fakeMachine();
  const shim = shimPaths(m.hxHome, m.homeDir);
  enableExtraProvider(shim, "openrouter", "sk-or");
  expect(readFileSync(shim.config, "utf8")).toMatch(/\[openrouter\]\nenabled = true/);
  expect(readFileSync(shim.env, "utf8")).toContain("OPENROUTER_API_KEY=sk-or");
});

function cmdDeps(m: ReturnType<typeof fakeMachine>) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    deps: {
      proxy: m.deps,
      hxHome: m.hxHome,
      hx: ["hx"],
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
    },
  };
}

test("hx proxy login sem provedor: uso", async () => {
  const m = fakeMachine();
  const c = cmdDeps(m);
  expect(await proxyCommand(["login"], c.deps)).toBe(2);
  expect(c.err.join("\n")).toContain("openai, claude, gemini");
});

test("hx proxy login gemini usa o Antigravity", async () => {
  const m = fakeMachine();
  existingProxy(m, "k");
  const c = cmdDeps(m);
  expect(await proxyCommand(["login", "gemini"], c.deps)).toBe(0);
  expect(m.calls.some((x) => x.includes("-antigravity-login"))).toBe(true);
});

test("hx proxy down para o shim antes do proxy; up sobe o proxy antes", async () => {
  const m = fakeMachine();
  existingProxy(m, "k");
  const shim = shimPaths(m.hxHome, m.homeDir);
  writeFileSync(shim.unit, "[Service]\n");
  const c = cmdDeps(m);
  await proxyCommand(["down"], c.deps);
  const stops = m.calls.filter((x) => x[2] === "stop").map((x) => x[3]);
  expect(stops).toEqual(["hx-shim.service", "cliproxy.service"]);
  m.calls.length = 0;
  await proxyCommand(["up"], c.deps);
  const starts = m.calls.filter((x) => x[2] === "start").map((x) => x[3]);
  expect(starts).toEqual(["cliproxy.service", "hx-shim.service"]);
});

test("hx proxy status lista provedores conectados pelo nome do arquivo", async () => {
  const m = fakeMachine();
  existingProxy(m, "k");
  const dir = join(m.homeDir, ".cli-proxy-api");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "codex-a@b.json"), "{}");
  const c = cmdDeps(m);
  expect(await proxyCommand(["status"], c.deps)).toBe(0);
  const text = c.out.join("\n");
  expect(text).toMatch(/OpenAI:\s+✓ 1 conta/);
  expect(text).toContain("hx proxy login claude");
});

test("embutido no hx: instala sem rede e grava o LICENSE junto", async () => {
  const m = fakeMachine();
  m.deps.embedded = async () => ({
    version: "8.0.17",
    read: async () => new TextEncoder().encode("#!/bin/sh\necho embutido\n"),
    license: async () => new TextEncoder().encode("MIT License\n"),
  });
  const paths = proxyPaths(m.deps);
  const r = await installCliproxy(m.deps, paths);
  expect(r).toEqual({
    ok: true,
    message: `CLIProxy 8.0.17 (embutido no hx) instalado em ${paths.bin}`,
  });
  expect(readFileSync(paths.bin, "utf8")).toContain("embutido");
  expect(statSync(paths.bin).mode & 0o777).toBe(0o755);
  expect(readFileSync(join(paths.dir, "LICENSE.cliproxy"), "utf8")).toBe("MIT License\n");
});

test("embutido de outra versão: ignora e cai no download", async () => {
  const m = fakeMachine();
  m.deps.embedded = async () => ({
    version: "7.0.0",
    read: async () => new Uint8Array(),
    license: async () => null,
  });
  const r = await installCliproxy(m.deps, proxyPaths(m.deps));
  expect(r.ok).toBe(false);
  expect(r.message).toContain("falha ao baixar");
});

test("Windows: asset .zip e cli-proxy-api.exe", () => {
  expect(assetSuffix("win32", "x64")).toBe("windows_amd64");
  expect(proxyPaths({ env: {}, homeDir: "/h", platform: "win32" }).bin).toEndWith(
    "cli-proxy-api.exe",
  );
});

test("chave recém-criada vale mesmo com o proxy ainda fora do ar (sem systemd)", async () => {
  const m = fakeMachine({ systemd: false });
  expect(await findUpstreamKey(m.deps, shimPaths(m.hxHome, m.homeDir), "nova")).toBe("nova");
});

test("hx proxy login sem provedor: menu com o estado de cada conta", async () => {
  const m = fakeMachine();
  existingProxy(m, "k");
  const dir = join(m.homeDir, ".cli-proxy-api");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "claude-a@b.json"), "{}");
  const c = cmdDeps(m);
  const asked: string[] = [];
  const code = await proxyCommand(["login"], {
    ...c.deps,
    asker: {
      ask: async (p) => {
        asked.push(p);
        return "2";
      },
      confirm: async () => false,
    },
  });
  expect(code).toBe(0);
  expect(c.out.join("\n")).toMatch(/2\. Claude \(Anthropic\)\s+✓ 1 conta/);
  expect(c.out.join("\n")).toMatch(/1\. OpenAI\s+— sem login/);
  expect(m.calls.some((x) => x.includes("-claude-login"))).toBe(true);
});

test("hx proxy login sem provedor e escolha inválida: uso", async () => {
  const m = fakeMachine();
  existingProxy(m, "k");
  const c = cmdDeps(m);
  expect(
    await proxyCommand(["login"], {
      ...c.deps,
      asker: { ask: async () => "9", confirm: async () => false },
    }),
  ).toBe(2);
});

test("SSH: detecta a sessão e o host/porta do servidor", () => {
  expect(sshSession({})).toBeNull();
  expect(sshSession({ SSH_CONNECTION: "10.0.0.5 51234 129.1.2.3 2222", USER: "ubuntu" })).toEqual({
    host: "129.1.2.3",
    port: "2222",
    user: "ubuntu",
  });
});

test("SSH: OpenAI usa o login por código; Claude/Gemini, o túnel na porta do provedor", () => {
  const env = { SSH_CONNECTION: "10.0.0.5 51234 129.1.2.3 22", USER: "ubuntu" };
  const openai = providerOf("openai");
  const claude = providerOf("claude");
  const gemini = providerOf("gemini");
  if (!openai || !claude || !gemini) throw new Error("provedores");
  expect(loginPlan(openai, env).flag).toBe("codex-device-login");
  const c = loginPlan(claude, env);
  expect(c.flag).toBe("claude-login");
  expect(c.lines.join("\n")).toContain("ssh -N -L 54545:localhost:54545 ubuntu@129.1.2.3");
  const g = loginPlan(gemini, { ...env, SSH_CONNECTION: "1 2 3.3.3.3 2200" });
  expect(g.lines.join("\n")).toContain("ssh -N -L 51121:localhost:51121 -p 2200 ubuntu@3.3.3.3");
  expect(loginPlan(claude, {}).lines.join("\n")).not.toContain("ssh");
});

test("SSH: o login roda o -codex-device-login de verdade", async () => {
  const m = fakeMachine();
  existingProxy(m, "k");
  m.deps.env = { SSH_CONNECTION: "10.0.0.5 51234 129.1.2.3 22" };
  const openai = providerOf("openai");
  if (!openai) throw new Error("openai");
  const r = await loginProvider(m.deps, proxyPaths(m.deps), openai, {
    managed: true,
    out: () => {},
  });
  expect(r.ok).toBe(true);
  expect(m.calls.some((x) => x.includes("-codex-device-login"))).toBe(true);
});

test("saída do login: some banner, log e o bloco de túnel chutado; o link fica destacado", () => {
  // Saída real do `cli-proxy-api -claude-login -no-browser` 8.0.17 (2026-10-19), IP trocado.
  const real = [
    "CLIProxyAPI Version: 8.0.17, Commit: 57bde351, BuiltAt: 2026-10-07T01:33:08Z",
    "[2026-10-19 21:16:08] [--------] [info ] [main.go:638] CLIProxyAPI Version: 8.0.17",
    "To authenticate from a remote machine, an SSH tunnel may be required.",
    "================================================================================",
    "  Run one of the following commands on your local machine (NOT the server):",
    "  ssh -L 54545:127.0.0.1:54545 root@203.0.113.9 -p 22",
    "================================================================================",
    "Visit the following URL to continue authentication:",
    "https://claude.ai/oauth/authorize?client_id=x&state=y",
    "Waiting for Claude authentication callback...",
    "Paste the callback URL here:",
  ];
  const f = loginOutputFilter();
  const shown = real.map(f).filter((l): l is string => l !== null);
  expect(shown).toEqual([
    "  → https://claude.ai/oauth/authorize?client_id=x&state=y\n",
    "  Waiting for Claude authentication callback...",
    "  Paste the callback URL here:",
  ]);
});

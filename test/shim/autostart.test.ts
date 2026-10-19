import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureUpstream, upstreamReachable } from "../../src/shim/autostart.ts";
import { type Config, loadConfig } from "../../src/shim/config.ts";

// ---- fetch stub ----

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubFetch(fn: (url: string) => Response | Promise<Response>): void {
  globalThis.fetch = ((input: Parameters<typeof fetch>[0]) =>
    Promise.resolve(fn(String(input)))) as typeof fetch;
}

// ---- config parsing ----

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "shim-cfg-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function writeToml(body: string): string {
  const p = join(dir, "config.toml");
  writeFileSync(p, body);
  return p;
}

test("config sem [upstream.autostart]: default desligado", async () => {
  const cfg = await loadConfig(writeToml('[upstream]\nbase_url = "http://x/v1"\n'));
  expect(cfg.upstream.autostart).toEqual({
    enabled: false,
    command: [],
    cwd: "",
    log: "",
    readyTimeoutMs: 15_000,
  });
});

test("config com [upstream.autostart]: campos lidos", async () => {
  const cfg = await loadConfig(
    writeToml(
      [
        "[upstream]",
        'base_url = "http://x/v1"',
        "",
        "[upstream.autostart]",
        "enabled = true",
        'command = ["C:/bin/proxy.exe", "--serve"]',
        'cwd = "C:/bin"',
        'log = "C:/bin/out.log"',
        "ready_timeout_ms = 4000",
      ].join("\n"),
    ),
  );
  expect(cfg.upstream.autostart).toEqual({
    enabled: true,
    command: ["C:/bin/proxy.exe", "--serve"],
    cwd: "C:/bin",
    log: "C:/bin/out.log",
    readyTimeoutMs: 4000,
  });
});

test("ready_timeout_ms ausente cai no default", async () => {
  const cfg = await loadConfig(
    writeToml('[upstream.autostart]\nenabled = true\ncommand = ["x"]\n'),
  );
  expect(cfg.upstream.autostart.readyTimeoutMs).toBe(15_000);
});

test("rota sem fallback recebe lista vazia", async () => {
  const cfg = await loadConfig(
    writeToml('[[routes]]\nmodel = "gpt-*"\nfeatures = ["tool_calling"]'),
  );
  expect(cfg.routes).toEqual([{ model: "gpt-*", features: ["tool_calling"], fallback: [] }]);
});

test("rota preserva a ordem dos fallbacks configurados", async () => {
  const cfg = await loadConfig(
    writeToml(
      '[[routes]]\nmodel = "gpt-*"\nfeatures = []\nfallback = ["gemini-pro", "claude-sonnet"]',
    ),
  );
  expect(cfg.routes?.[0]?.fallback).toEqual(["gemini-pro", "claude-sonnet"]);
});

// ---- upstreamReachable ----

test("upstreamReachable: 200 -> true", async () => {
  stubFetch(() => new Response("{}", { status: 200 }));
  expect(await upstreamReachable("http://x/v1")).toBe(true);
});

test("upstreamReachable: 401 -> true (de pé, sem auth)", async () => {
  stubFetch(() => new Response("no", { status: 401 }));
  expect(await upstreamReachable("http://x/v1")).toBe(true);
});

test("upstreamReachable: 500 -> false", async () => {
  stubFetch(() => new Response("boom", { status: 500 }));
  expect(await upstreamReachable("http://x/v1")).toBe(false);
});

test("upstreamReachable: conexão recusada -> false", async () => {
  stubFetch(() => {
    throw new TypeError("Unable to connect");
  });
  expect(await upstreamReachable("http://x/v1")).toBe(false);
});

// ---- ensureUpstream (sem spawn) ----

function cfgWith(autostart: Partial<Config["upstream"]["autostart"]>): Config {
  return {
    upstream: {
      baseUrl: "http://x/v1",
      apiKeyEnv: "K",
      autostart: {
        enabled: false,
        command: [],
        cwd: "",
        log: "",
        readyTimeoutMs: 15_000,
        ...autostart,
      },
    },
    server: { port: 8788, host: "127.0.0.1" },
    models: {},
  };
}

test("ensureUpstream: já de pé -> não sobe nada", async () => {
  stubFetch(() => new Response("{}", { status: 200 }));
  const r = await ensureUpstream(cfgWith({ enabled: true, command: ["x"] }));
  expect(r).toEqual({ reachable: true, started: false, note: "já de pé" });
});

test("ensureUpstream: fora do ar + autostart desligado -> não sobe", async () => {
  stubFetch(() => {
    throw new TypeError("no");
  });
  const r = await ensureUpstream(cfgWith({ enabled: false }));
  expect(r).toEqual({
    reachable: false,
    started: false,
    note: "fora do ar; autostart desligado",
  });
});

test("ensureUpstream: enabled mas command vazio -> não sobe", async () => {
  stubFetch(() => {
    throw new TypeError("no");
  });
  const r = await ensureUpstream(cfgWith({ enabled: true, command: [] }));
  expect(r).toEqual({
    reachable: false,
    started: false,
    note: "autostart ligado mas 'command' vazio",
  });
});

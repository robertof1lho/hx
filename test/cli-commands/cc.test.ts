// ADR-0040: `hx cc statusline|hook|install`.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ccHook,
  ccStatusline,
  ensureCcSettings,
  installLines,
  otelEnv,
  parseOtelPort,
  userStatusLine,
} from "../../src/cli-commands/cc.ts";
import { readSnapshot } from "../../src/observability/cc-session.ts";
import { statusJson } from "../observability/cc-fixtures.ts";

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), p));

function userSettings(body: unknown): string {
  const dir = tmp("hx-cc-user-");
  const path = join(dir, "settings.json");
  writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body));
  return path;
}

const HX = ["/usr/bin/bun", "/src/hx/src/cli.ts"];

describe("hx cc statusline (C1)", () => {
  test("grava o retrato e devolve a saída da statusline do usuário sem mudar nada", async () => {
    const home = tmp("hx-cc-home-");
    const dir = tmp("hx-cc-script-");
    const script = join(dir, "sl.sh");
    // Lê o stdin (o mesmo JSON) e imprime uma linha com cor e sem \n final.
    writeFileSync(
      script,
      `#!/bin/sh\nid=$(cat | grep -o '"session_id":"[^"]*"')\nprintf '\\033[32mUSER %s\\033[0m' "$id"`,
    );
    const settings = userSettings({
      statusLine: { type: "command", command: `sh ${script}`, refreshInterval: 7 },
    });
    const out = await ccStatusline(JSON.stringify(statusJson()), { home, userSettings: settings });
    expect(out).toBe('\u001b[32mUSER "session_id":"sess-1"\u001b[0m');
    expect(readSnapshot(home, "sess-1")?.cost.totalUsd).toBe(1.5);
  });

  test("sem statusline de usuário: linha curta do hx (modelo · effort · custo)", async () => {
    const home = tmp("hx-cc-home-");
    const out = await ccStatusline(JSON.stringify(statusJson()), {
      home,
      userSettings: join(tmp("x-"), "nao-existe.json"),
    });
    expect(out).toBe("hx · Opus · high · US$ 1.50\n");
  });

  test("a statusline do próprio hx no usuário não é chamada (recursão)", async () => {
    const settings = userSettings({
      statusLine: { type: "command", command: "/bin/hx cc statusline" },
    });
    expect(userStatusLine(settings)).toBeNull();
    let called = false;
    const out = await ccStatusline("{}", {
      home: tmp("hx-cc-home-"),
      userSettings: settings,
      run: async () => {
        called = true;
        return "x";
      },
    });
    expect(called).toBe(false);
    expect(out).toBe("hx · Claude · US$ 0.00\n");
  });

  test("nunca lança: stdin lixo, HOME ilegível, runner que lança", async () => {
    const home = join(userSettings("x"), "nao-e-pasta"); // um arquivo no caminho
    const out = await ccStatusline("não é json", {
      home,
      userSettings: userSettings({ statusLine: { type: "command", command: "x" } }),
      run: async () => {
        throw new Error("boom");
      },
    });
    expect(out).toBe("hx · Claude · US$ 0.00\n");
  });
});

describe("hx cc hook (C2)", () => {
  test("nunca lança com entrada ruim e grava o SessionStart", () => {
    const home = tmp("hx-cc-home-");
    ccHook("lixo", home);
    ccHook(JSON.stringify({ session_id: "s9", hook_event_name: "SessionStart", model: "m" }), home);
    expect(readSnapshot(home, "s9")?.model.id).toBe("m");
  });
});

describe("hx cc install / onboard --handoff (C3)", () => {
  test("cria o .claude/settings.json com statusline e hooks, com o refresh do usuário", () => {
    const root = tmp("hx-cc-root-");
    const user = userSettings({
      statusLine: { type: "command", command: "~/.claude/statusline.sh", refreshInterval: 5 },
      theme: "dark",
    });
    const before = readFileSync(user, "utf8");
    const r = ensureCcSettings(root, HX, { userSettings: user });
    expect(r.status).toBe("created");
    const doc = JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf8"));
    expect(doc.statusLine).toEqual({
      type: "command",
      command: "/usr/bin/bun /src/hx/src/cli.ts cc statusline",
      refreshInterval: 5,
    });
    const hook = [{ type: "command", command: "/usr/bin/bun /src/hx/src/cli.ts cc hook" }];
    expect(doc.hooks).toEqual({
      SessionStart: [{ hooks: hook }],
      SessionEnd: [{ hooks: hook }],
      PostToolUse: [{ matcher: "mcp__hx__.*", hooks: hook }],
    });
    // as configurações do usuário nunca mudam
    expect(readFileSync(user, "utf8")).toBe(before);
    expect(installLines(r).join("\n")).toContain("statusline de usuário continua");
  });

  test("mescla com o que já existe, troca o hx antigo e é idempotente", () => {
    const root = tmp("hx-cc-root-");
    mkdirSync(join(root, ".claude"));
    const path = join(root, ".claude", "settings.json");
    writeFileSync(
      path,
      JSON.stringify({
        permissions: { allow: ["Bash(ls)"] },
        statusLine: { type: "command", command: "/old/hx cc statusline", refreshInterval: 2 },
        hooks: {
          PostToolUse: [
            { matcher: "Edit", hooks: [{ type: "command", command: "prettier" }] },
            { matcher: "mcp__hx__.*", hooks: [{ type: "command", command: "/old/hx cc hook" }] },
          ],
          Stop: [{ hooks: [{ type: "command", command: "notify" }] }],
        },
      }),
    );
    const user = userSettings({});
    const r = ensureCcSettings(root, ["/new hx/hx"], { userSettings: user });
    expect(r.status).toBe("updated");
    expect(r.replacedStatusLine).toBeNull();
    const doc = JSON.parse(readFileSync(path, "utf8"));
    expect(doc.permissions).toEqual({ allow: ["Bash(ls)"] });
    expect(doc.statusLine.command).toBe("'/new hx/hx' cc statusline");
    expect(doc.statusLine.refreshInterval).toBe(5);
    expect(doc.hooks.Stop).toEqual([{ hooks: [{ type: "command", command: "notify" }] }]);
    expect(doc.hooks.PostToolUse).toEqual([
      { matcher: "Edit", hooks: [{ type: "command", command: "prettier" }] },
      { matcher: "mcp__hx__.*", hooks: [{ type: "command", command: "'/new hx/hx' cc hook" }] },
    ]);
    expect(ensureCcSettings(root, ["/new hx/hx"], { userSettings: user }).status).toBe("unchanged");
  });

  test("statusline do projeto que não é do hx: troca e avisa; JSON inválido fica intacto", () => {
    const root = tmp("hx-cc-root-");
    mkdirSync(join(root, ".claude"));
    const path = join(root, ".claude", "settings.json");
    writeFileSync(path, JSON.stringify({ statusLine: { type: "command", command: "meu.sh" } }));
    const r = ensureCcSettings(root, HX, { userSettings: userSettings({}) });
    expect(r.replacedStatusLine).toBe("meu.sh");
    expect(installLines(r).join("\n")).toContain("Troquei a statusline");
    writeFileSync(path, "{ lixo");
    expect(ensureCcSettings(root, HX, { userSettings: userSettings({}) }).status).toBe("invalid");
    expect(readFileSync(path, "utf8")).toBe("{ lixo");
    expect(existsSync(path)).toBe(true);
  });
});

describe("hx cc install --otel", () => {
  test("mescla o env de telemetria no projeto sem tocar nas outras chaves nem nas do usuário", () => {
    const root = tmp("hx-cc-root-");
    mkdirSync(join(root, ".claude"));
    const path = join(root, ".claude", "settings.json");
    writeFileSync(
      path,
      JSON.stringify({
        env: { MINHA_VAR: "1", OTEL_METRIC_EXPORT_INTERVAL: "60000" },
        permissions: { allow: ["Bash(ls)"] },
      }),
    );
    const user = userSettings({ env: { USER_VAR: "x" }, theme: "dark" });
    const userBefore = readFileSync(user, "utf8");
    const r = ensureCcSettings(root, HX, { userSettings: user, otel: { port: 4999 } });
    expect(r.status).toBe("updated");
    expect(r.otelPort).toBe(4999);
    const doc = JSON.parse(readFileSync(path, "utf8"));
    expect(doc.env).toEqual({ MINHA_VAR: "1", ...otelEnv(4999) });
    expect(doc.env.OTEL_METRIC_EXPORT_INTERVAL).toBe("10000");
    expect(doc.env.OTEL_EXPORTER_OTLP_PROTOCOL).toBe("http/json");
    expect(doc.env.OTEL_EXPORTER_OTLP_ENDPOINT).toBe("http://127.0.0.1:4999");
    // sem cabeçalhos e sem prompts/conteúdo de ferramentas
    expect(Object.keys(doc.env).some((k) => /HEADERS|LOG_USER_PROMPTS|LOG_TOOL/.test(k))).toBe(
      false,
    );
    expect(doc.permissions).toEqual({ allow: ["Bash(ls)"] });
    expect(readFileSync(user, "utf8")).toBe(userBefore);
    const text = installLines(r).join("\n");
    expect(text).toContain("OpenTelemetry");
    expect(text).toContain("observatório rodando");
    // idempotente
    expect(ensureCcSettings(root, HX, { userSettings: user, otel: { port: 4999 } }).status).toBe(
      "unchanged",
    );
  });

  test("sem a opção o env não é criado nem mexido", () => {
    const root = tmp("hx-cc-root-");
    const r = ensureCcSettings(root, HX, { userSettings: userSettings({}) });
    expect(r.otelPort).toBeUndefined();
    expect(
      JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf8")).env,
    ).toBeUndefined();
    expect(installLines(r).join("\n")).not.toContain("OpenTelemetry");
  });

  test("env que não é objeto: o arquivo fica intacto (invalid)", () => {
    const root = tmp("hx-cc-root-");
    mkdirSync(join(root, ".claude"));
    const path = join(root, ".claude", "settings.json");
    writeFileSync(path, JSON.stringify({ env: "lixo" }));
    const r = ensureCcSettings(root, HX, { userSettings: userSettings({}), otel: { port: 4318 } });
    expect(r.status).toBe("invalid");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ env: "lixo" });
  });

  test("--otel-port valida o número", () => {
    expect(parseOtelPort(["install", "--otel"])).toBe(4318);
    expect(parseOtelPort(["install", "--otel", "--otel-port", "4400"])).toBe(4400);
    expect(parseOtelPort(["install", "--otel", "--otel-port", "x"])).toBeNull();
    expect(parseOtelPort(["install", "--otel", "--otel-port", "70000"])).toBeNull();
  });
});

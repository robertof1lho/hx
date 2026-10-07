// Operador: "o Langfuse tem o trace mas não mostra os prompts de input nem as saídas". Por Q09 o
// conteúdo só ia com HX_LOG_PAYLOADS=1; agora um projeto pode ligar no config.toml.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { logPayloadsEnabled, setLogPayloads } from "../../src/kernel/redact.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const prev = process.env.HX_LOG_PAYLOADS;
afterEach(() => {
  setLogPayloads(false);
  if (prev === undefined) Reflect.deleteProperty(process.env, "HX_LOG_PAYLOADS");
  else process.env.HX_LOG_PAYLOADS = prev;
});

function projeto(toml: string): string {
  const d = mkdtempSync(join(tmpdir(), "hx-lp-"));
  writeFileSync(join(d, "config.toml"), `[operations]\nbackend = "local"\n${toml}`);
  return d;
}

test("LP.1: [observability] log_payloads é lido do config (padrão true desde 2026-10-06)", async () => {
  expect((await loadConfig(projeto(""))).observability.logPayloads).toBe(true);
  const cfg = await loadConfig(projeto("[observability]\nlog_payloads = false\n"));
  expect(cfg.observability.logPayloads).toBe(false);
});

test("LP.2: o Orchestrator liga o payload pelo config; a variável de ambiente continua valendo", async () => {
  Reflect.deleteProperty(process.env, "HX_LOG_PAYLOADS");
  expect(logPayloadsEnabled()).toBe(false);
  new Orchestrator(await loadConfig(projeto("[observability]\nlog_payloads = true\n")), {
    echo: false,
  });
  expect(logPayloadsEnabled()).toBe(true);
  setLogPayloads(false);
  process.env.HX_LOG_PAYLOADS = "1";
  expect(logPayloadsEnabled()).toBe(true);
});

test("LP.3: run headless sem config grava os payloads; opt-out por projeto e por HX_LOG_PAYLOADS=0", async () => {
  Reflect.deleteProperty(process.env, "HX_LOG_PAYLOADS");
  new Orchestrator(await loadConfig(projeto("")), { echo: false });
  expect(logPayloadsEnabled()).toBe(true);
  new Orchestrator(await loadConfig(projeto("[observability]\nlog_payloads = false\n")), {
    echo: false,
  });
  expect(logPayloadsEnabled()).toBe(false);
  new Orchestrator(await loadConfig(projeto("")), { echo: false });
  process.env.HX_LOG_PAYLOADS = "0";
  expect(logPayloadsEnabled()).toBe(false);
});

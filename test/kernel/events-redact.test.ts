import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../../src/kernel/events.ts";

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "hx-"));
}

test("Q09.2: chave plantada num tool_result dá 0 ocorrências no events.jsonl", () => {
  const dir = tmp();
  const key = "sk-plantada-0123456789abcdef";
  const prevProxy = process.env.HX_PROXY_KEY;
  const prevOther = process.env.HX_TEST_SECRET_Q09;
  process.env.HX_PROXY_KEY = key;
  process.env.HX_TEST_SECRET_Q09 = "outro-segredo-longo";
  const seen: Record<string, unknown>[] = [];
  try {
    const log = new EventLog(dir, { echo: false, subscribers: [(r) => seen.push(r)] });
    log.emit("tool_result", {
      tool: "run_command",
      result: `ok: a chave é ${key} e outro-segredo-longo`,
      nested: { list: [key, 42, null] },
    });
  } finally {
    if (prevProxy === undefined) Reflect.deleteProperty(process.env, "HX_PROXY_KEY");
    else process.env.HX_PROXY_KEY = prevProxy;
    if (prevOther === undefined) Reflect.deleteProperty(process.env, "HX_TEST_SECRET_Q09");
    else process.env.HX_TEST_SECRET_Q09 = prevOther;
  }
  const raw = readFileSync(join(dir, "events.jsonl"), "utf8");
  expect(raw.split(key).length - 1).toBe(0);
  expect(raw).not.toContain("outro-segredo-longo");
  expect(raw).toContain("[redacted]");
  expect(JSON.stringify(seen)).not.toContain(key);
  expect(JSON.parse(raw.trim()).nested.list[1]).toBe(42);
});

test("Q09.2: HX_PROXY_KEY curta é redigida mesmo abaixo de 8 chars", () => {
  const dir = tmp();
  const prev = process.env.HX_PROXY_KEY;
  process.env.HX_PROXY_KEY = "k3y-xz";
  try {
    new EventLog(dir, { echo: false }).emit("tool_result", { result: "valor k3y-xz aqui" });
  } finally {
    if (prev === undefined) Reflect.deleteProperty(process.env, "HX_PROXY_KEY");
    else process.env.HX_PROXY_KEY = prev;
  }
  expect(readFileSync(join(dir, "events.jsonl"), "utf8")).not.toContain("k3y-xz");
});

test("Q09.6: EventLog sem emit não cria diretório", () => {
  const dir = join(tmp(), "run-vazio");
  new EventLog(dir, { echo: false });
  expect(existsSync(dir)).toBe(false);
  new EventLog(dir, { echo: false }).emit("run_start", {});
  expect(existsSync(join(dir, "events.jsonl"))).toBe(true);
});

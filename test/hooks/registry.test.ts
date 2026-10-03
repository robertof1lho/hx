// paridade: reference/tests/test_hooks.py
import { expect, test } from "bun:test";
import {
  AFTER_TOOL_CALL,
  AGENT_DONE,
  BEFORE_LLM_CALL,
  BEFORE_TOOL_CALL,
  HookRegistry,
  type ToolCallDecision,
  makeTraceparent,
} from "../../src/hooks/registry.ts";

test("runFilter encadeia transforms; hook que devolve undefined não muta", () => {
  const h = new HookRegistry();
  h.on(BEFORE_LLM_CALL, (p: unknown) => `${String(p)}-a`);
  h.on(BEFORE_LLM_CALL, (): undefined => undefined);
  h.on(BEFORE_LLM_CALL, (p: unknown) => `${String(p)}-b`);
  expect(h.runFilter(BEFORE_LLM_CALL, "x")).toBe("x-a-b");
});

test("notify roda os hooks mas ignora o retorno", () => {
  const h = new HookRegistry();
  const seen: unknown[] = [];
  h.on(AFTER_TOOL_CALL, (p: unknown) => {
    seen.push(p);
    return "ignorado";
  });
  h.notify(AFTER_TOOL_CALL, "resultado");
  expect(seen).toEqual(["resultado"]);
});

test("checkToolCall: primeiro gate com allow:false vence; ferramenta não passa", () => {
  const h = new HookRegistry();
  h.on(BEFORE_TOOL_CALL, (name: string): ToolCallDecision | null =>
    name === "rm" ? { allow: false, arguments: null, reason: "rm proibido" } : null,
  );
  expect(h.hasGates()).toBe(true);
  expect(h.checkToolCall("rm", { path: "/" }).allow).toBe(false);
  expect(h.checkToolCall("ls", {}).allow).toBe(true);
});

test("checkToolCall: gate pode reescrever os argumentos para o próximo gate / execução", () => {
  const h = new HookRegistry();
  h.on(
    BEFORE_TOOL_CALL,
    (_n: string, args: Record<string, unknown>): ToolCallDecision => ({
      allow: true,
      arguments: { ...args, sanitized: true },
      reason: "",
    }),
  );
  const d = h.checkToolCall("write", { path: "x" });
  expect(d.allow).toBe(true);
  expect(d.arguments).toEqual({ path: "x", sanitized: true });
});

test("checkToolCall: gate sem `arguments` não corrompe a cadeia p/ o próximo gate", () => {
  // paridade test_hooks.py::test_portao_pode_modificar_argumentos_para_o_proximo
  const h = new HookRegistry();
  let sawExtra: unknown;
  h.on(
    BEFORE_TOOL_CALL,
    (_n: string, args: Record<string, unknown>): ToolCallDecision => ({
      allow: true,
      arguments: { ...args, extra: 1 },
      reason: "",
    }),
  );
  h.on(BEFORE_TOOL_CALL, (_n: string, args: Record<string, unknown>): ToolCallDecision => {
    sawExtra = args.extra;
    return { allow: true }; // forma natural: sem `arguments`
  });
  let d: ToolCallDecision | undefined;
  expect(() => {
    d = h.checkToolCall("x", { path: "/" });
  }).not.toThrow();
  expect(sawExtra).toBe(1);
  expect(d?.arguments).toEqual({ path: "/", extra: 1 });
});

test("HookRegistry vazio: runFilter devolve o payload, hasGates false, checkToolCall allow", () => {
  const h = new HookRegistry();
  expect(h.runFilter(BEFORE_LLM_CALL, 42)).toBe(42);
  expect(h.hasGates()).toBe(false);
  expect(h.checkToolCall("x", {}).allow).toBe(true);
});

test("Q15.4: hooks recebem traceparent no contexto", async () => {
  const tp = makeTraceparent();
  expect(tp).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  const h = new HookRegistry({ traceparent: tp });
  const seen: unknown[] = [];
  h.on(BEFORE_LLM_CALL, (_p: unknown, ctx: Record<string, unknown>) => {
    seen.push(ctx.traceparent);
  });
  h.on(AGENT_DONE, (_p: unknown, ctx: Record<string, unknown>) => {
    seen.push(ctx.traceparent);
  });
  h.on(
    BEFORE_TOOL_CALL,
    (_n: string, _a: Record<string, unknown>, ctx: Record<string, unknown>) => {
      seen.push(ctx.traceparent);
      return null;
    },
  );
  h.runFilter(BEFORE_LLM_CALL, "x", { agent: "main" });
  await h.runFilterAsync(BEFORE_LLM_CALL, "x");
  h.notify(AGENT_DONE, {});
  h.checkToolCall("t", {});
  expect(seen).toEqual([tp, tp, tp, tp]);
  // ctx explícito vence
  const other = makeTraceparent();
  h.runFilter(BEFORE_LLM_CALL, "x", { traceparent: other });
  expect(seen.at(-1)).toBe(other);
  // sem traceparent configurado, ctx não ganha a chave
  const h2 = new HookRegistry();
  let has = true;
  h2.on(AGENT_DONE, (_p: unknown, ctx: Record<string, unknown>) => {
    has = "traceparent" in ctx;
  });
  h2.notify(AGENT_DONE, {});
  expect(has).toBe(false);
});

test("Q19.1 gate que lança → tool negada, hook_failed_closed, run continua", () => {
  const h = new HookRegistry();
  const vistos: string[] = [];
  h.onFailedClosed = (info) => vistos.push(`${info.event}:${info.tool}:${info.error}`);
  h.on(BEFORE_TOOL_CALL, () => {
    throw new Error("explodiu");
  });
  const d = h.checkToolCall("bash", { cmd: "ls" });
  expect(d.allow).toBe(false);
  expect(d.failedClosed).toBe(true);
  expect(d.reason).toContain("hook_failed_closed");
  expect(vistos).toEqual(["hook_failed_closed:bash:explodiu"]);
  // run continua: a próxima chamada segue sendo avaliada sem lançar
  expect(() => h.checkToolCall("read", {})).not.toThrow();
});

test("Q19.1 gate com failOpen ignora a exceção e segue para o próximo gate", () => {
  const h = new HookRegistry();
  h.on(
    BEFORE_TOOL_CALL,
    () => {
      throw new Error("x");
    },
    { failOpen: true },
  );
  const d = h.checkToolCall("bash", { a: 1 });
  expect(d.allow).toBe(true);
  expect(d.arguments).toEqual({ a: 1 });
});

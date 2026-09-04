// paridade: reference/tests/test_hooks.py
import { expect, test } from "bun:test";
import {
  AFTER_TOOL_CALL,
  BEFORE_LLM_CALL,
  BEFORE_TOOL_CALL,
  HookRegistry,
  type ToolCallDecision,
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

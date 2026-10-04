// paridade: reference/tests/test_tools.py
import { expect, test } from "bun:test";
import { type Tool, ToolRegistry, isMutating } from "../../src/tools/registry.ts";

const echo: Tool = {
  name: "echo",
  description: "d",
  parameters: { type: "object", properties: { x: { type: "string" } }, required: ["x"] },
  fn: (a) => `eco:${a.x}`,
};

test("call executa e devolve string", async () => {
  const r = new ToolRegistry();
  r.add(echo);
  expect(await r.call("echo", { x: "oi" })).toBe("eco:oi");
  expect(await r.call("echo", '{"x":"oi"}')).toBe("eco:oi");
});

test("call: ferramenta desconhecida vira ERRO, nao throw", async () => {
  const r = new ToolRegistry();
  expect(await r.call("nada", {})).toMatch(/^ERROR: unknown tool 'nada'/);
});

test("call: falta chave obrigatória vira ERRO, fn não é chamada", async () => {
  const r = new ToolRegistry();
  let chamou = false;
  r.add({
    ...echo,
    fn: () => {
      chamou = true;
      return "x";
    },
  });
  const out = await r.call("echo", {});
  expect(out).toMatch(/^ERROR: invalid arguments for 'echo'/);
  expect(out).toContain('"x"'); // nomeia a chave que falta
  expect(chamou).toBe(false);
});

test("call: argumento não-objeto vira ERRO", async () => {
  const r = new ToolRegistry();
  r.add(echo);
  expect(await r.call("echo", "[1,2]")).toMatch(/^ERROR: .*expected a JSON object/);
});

test("call: argumentos que não são JSON viram ERROR:", async () => {
  const r = new ToolRegistry();
  r.add(echo);
  expect(await r.call("echo", "{x:")).toMatch(/^ERROR: arguments are not valid JSON/);
});

test("call: cancelada antes de executar devolve ABORTED:", async () => {
  const r = new ToolRegistry();
  r.add(echo);
  const ac = new AbortController();
  ac.abort();
  expect(await r.call("echo", { x: "1" }, { signal: ac.signal })).toMatch(/^ABORTED: 'echo'/);
});

test("call: excecao da fn vira ERRO de retorno", async () => {
  const r = new ToolRegistry();
  r.add({
    ...echo,
    name: "boom",
    fn: () => {
      throw new Error("x");
    },
  });
  expect(await r.call("boom", { x: "1" })).toMatch(/^ERROR: running 'boom' failed/);
});

test("subset: least privilege; lanca se faltar", () => {
  const r = new ToolRegistry();
  r.add(echo);
  r.add({ ...echo, name: "outro" });
  expect(r.subset(["echo"]).names()).toEqual(["echo"]);
  expect(() => r.subset(["echo", "inexistente"])).toThrow(/inexistente/);
});

test("schemas e names sao ordenados", () => {
  const r = new ToolRegistry();
  r.add({ ...echo, name: "z" });
  r.add({ ...echo, name: "a" });
  expect(r.names()).toEqual(["a", "z"]);
  expect(r.schemas().map((s) => s.function.name)).toEqual(["a", "z"]);
});

test("Q28.2 tool sem mutates declarado é tratada como mutante para permissão", () => {
  const base = { description: "d", parameters: {}, fn: () => "ok" };
  const semDecl: Tool = { name: "x", ...base };
  const leitura: Tool = { name: "r", ...base, mutates: false };
  const escrita: Tool = { name: "w", ...base, mutates: true };
  expect(isMutating(semDecl)).toBe(true);
  expect(isMutating(leitura)).toBe(false);
  expect(isMutating(escrita)).toBe(true);
  expect(new ToolRegistry([semDecl, leitura, escrita]).mutating()).toEqual(["w", "x"]);
});

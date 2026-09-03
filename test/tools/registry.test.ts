// paridade: reference/tests/test_tools.py
import { expect, test } from "bun:test";
import { type Tool, ToolRegistry } from "../../src/tools/registry.ts";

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
  expect(await r.call("nada", {})).toMatch(/ERRO: ferramenta desconhecida/);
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
  expect(await r.call("boom", { x: "1" })).toMatch(/^ERRO ao executar 'boom'/);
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

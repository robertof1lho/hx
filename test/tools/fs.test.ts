import { expect, test } from "bun:test";
// paridade: reference/tests/test_tools.py, test_operations.py
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sandbox, fsTools } from "../../src/tools/fs.ts";

function proj(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-fs-"));
  mkdirSync(join(d, "src"));
  writeFileSync(join(d, "src", "app.ts"), "export const x = 1;\n");
  return d;
}

test("sandbox contém o caminho — nega escape", () => {
  const sb = new Sandbox(proj());
  expect(() => sb.resolve("../fora")).toThrow(/fora do sandbox/);
  expect(() => sb.resolve("../projeto-vizinho/x")).toThrow(); // prefixo parecido
  expect(() => sb.resolve("..\\fora.txt")).toThrow(/fora do sandbox/); // separador Windows
  expect(() => sb.resolve("sub\\..\\..\\fora")).toThrow(/fora do sandbox/);
});

test("read_file / write_file / edit_file", async () => {
  const tools = fsTools(new Sandbox(proj()));
  const read = tools.find((t) => t.name === "read_file")!;
  const write = tools.find((t) => t.name === "write_file")!;
  const edit = tools.find((t) => t.name === "edit_file")!;
  expect(await write.fn({ path: "novo.txt", content: "a\nb\n" })).toMatch(/^ok:/);
  expect(await read.fn({ path: "novo.txt" })).toContain("1\ta");
  expect(await edit.fn({ path: "novo.txt", old: "a", new: "A" })).toMatch(/editado/);
  expect(await edit.fn({ path: "novo.txt", old: "ZZZ", new: "" })).toMatch(/não encontrado/);
});

test("sandbox restringe leitura e escrita aos grants", async () => {
  const tools = fsTools(new Sandbox(proj(), { readPaths: ["src/**"], writePaths: ["src/**"] }));
  const read = tools.find((t) => t.name === "read_file")!;
  const write = tools.find((t) => t.name === "write_file")!;
  expect(() => read.fn({ path: "fora.txt" })).toThrow("caminho não concedido para read");
  expect(() => write.fn({ path: "fora.txt", content: "x" })).toThrow(
    "caminho não concedido para write",
  );
  expect(await write.fn({ path: "src/novo.ts", content: "export {};" })).toMatch(/^ok:/);
});

test("edit_file: substituição é literal, não interpreta $& / $1", async () => {
  const sb = new Sandbox(proj());
  const tools = fsTools(sb);
  const write = tools.find((t) => t.name === "write_file")!;
  const read = tools.find((t) => t.name === "read_file")!;
  const edit = tools.find((t) => t.name === "edit_file")!;
  await write.fn({ path: "s.sh", content: "echo ALVO\n" });
  await edit.fn({ path: "s.sh", old: "ALVO", new: 'preço=$& e "$1"' });
  expect(await read.fn({ path: "s.sh" })).toContain('preço=$& e "$1"');
});

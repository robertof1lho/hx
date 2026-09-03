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

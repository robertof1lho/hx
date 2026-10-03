import { expect, test } from "bun:test";
// paridade: reference/tests/test_tools.py, test_operations.py
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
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

// SPEC-0013 Q27: a contenção resolve symlink (realpath do ancestral existente).
test("Q27.1 write_file via symlink para /tmp dá erro", async () => {
  const d = proj();
  const fora = mkdtempSync(join(tmpdir(), "hx-fora-"));
  symlinkSync(fora, join(d, "link"));
  const write = fsTools(new Sandbox(d)).find((t) => t.name === "write_file")!;
  expect(() => write.fn({ path: "link/x.txt", content: "x" })).toThrow(/fora do sandbox/);
  expect(existsSync(join(fora, "x.txt"))).toBe(false);
});

test("Q27.2 read_file via symlink para fora dá erro", async () => {
  const d = proj();
  const fora = mkdtempSync(join(tmpdir(), "hx-fora-"));
  writeFileSync(join(fora, "segredo.txt"), "s");
  symlinkSync(join(fora, "segredo.txt"), join(d, "s.txt"));
  const read = fsTools(new Sandbox(d)).find((t) => t.name === "read_file")!;
  expect(() => read.fn({ path: "s.txt" })).toThrow(/fora do sandbox/);
});

// SPEC-0013 Q26 — só a checagem; a cascata não entra sem relatório A×B (Q26.2).
test("Q26.1 edição após modificação externa pós-leitura falha com 'releia o arquivo'", async () => {
  const d = proj();
  const tools = fsTools(new Sandbox(d));
  const read = tools.find((t) => t.name === "read_file")!;
  const edit = tools.find((t) => t.name === "edit_file")!;
  await read.fn({ path: "src/app.ts" });
  writeFileSync(join(d, "src", "app.ts"), "export const x = 1;\nexport const y = 2;\n");
  expect(await edit.fn({ path: "src/app.ts", old: "x = 1", new: "x = 3" })).toMatch(
    /releia o arquivo/,
  );
  await read.fn({ path: "src/app.ts" });
  expect(await edit.fn({ path: "src/app.ts", old: "x = 1", new: "x = 3" })).toMatch(/editado/);
  // a própria edição não conta como modificação externa
  expect(await edit.fn({ path: "src/app.ts", old: "y = 2", new: "y = 4" })).toMatch(/editado/);
});

test("Q26.3 casamento ambíguo é recusado listando as ocorrências", async () => {
  const d = proj();
  writeFileSync(join(d, "dup.txt"), "a\nfoo\nb\nfoo\n");
  const edit = fsTools(new Sandbox(d)).find((t) => t.name === "edit_file")!;
  const out = await edit.fn({ path: "dup.txt", old: "foo", new: "bar" });
  expect(out).toMatch(/^ERRO: 'old' aparece 2 vezes/);
  expect(out).toContain("linha 2");
  expect(out).toContain("linha 4");
});

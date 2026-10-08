import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confineWrites } from "../../src/tools/confine.ts";
import { Sandbox, fsTools } from "../../src/tools/fs.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { searchTools } from "../../src/tools/search.ts";

const PLAN = ".ai/runs/r1/plan.md";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "hx-confine-"));
  mkdirSync(join(root, ".ai", "runs", "r1"), { recursive: true });
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "app.ts"), "export const x = 1;\n");
  const sandbox = new Sandbox(root);
  const reg = new ToolRegistry([...fsTools(sandbox), ...searchTools(sandbox)]);
  reg.add({
    name: "run_command",
    description: "d",
    parameters: { type: "object", properties: {} },
    mutates: true,
    fn: () => "ok: ran",
  });
  return { root, tools: confineWrites(reg, [PLAN]) };
}

test("write_file/edit_file confinados levam o escopo (writeScope) para o aviso de exploração", () => {
  const { tools } = setup();
  for (const name of ["write_file", "edit_file"]) {
    expect(tools.get(name)?.writesFiles).toBe(true);
    expect(tools.get(name)?.writeScope).toEqual([PLAN]);
  }
  expect(tools.get("run_command")?.writeScope).toBeUndefined();
});

test("Q36.1: write_file/edit_file só no plan.md; fora dele devolve BLOCKED sem tocar o disco", async () => {
  const { root, tools } = setup();
  expect(await tools.call("write_file", { path: PLAN, content: "1. passo\n" })).toStartWith("ok:");
  expect(readFileSync(join(root, PLAN), "utf8")).toBe("1. passo\n");
  // Mesmo arquivo por outra grafia (./, segmento ..).
  expect(await tools.call("write_file", { path: `./${PLAN}`, content: "a" })).toStartWith("ok:");
  expect(
    await tools.call("write_file", { path: ".ai/runs/x/../r1/plan.md", content: "b" }),
  ).toStartWith("ok:");
  expect(await tools.call("write_file", { path: PLAN, content: "c" })).toStartWith("ok:");
  expect(
    await tools.call("edit_file", { path: PLAN, old: "c", new: "1. passo editado" }),
  ).toStartWith("ok:");

  // Absoluto é recusado mesmo apontando para o plano: o Sandbox o juntaria à raiz.
  const fora = [
    "src/novo.ts",
    ".ai/runs/r1/outro.md",
    "../fora.md",
    "/tmp/hx-fora.md",
    join(root, PLAN),
  ];
  for (const path of fora) {
    const out = await tools.call("write_file", { path, content: "x" });
    expect(out, path).toStartWith("BLOCKED:");
    expect(out).toContain(PLAN);
  }
  expect(existsSync(join(root, "src", "novo.ts"))).toBe(false);
  expect(existsSync(join(root, ".ai", "runs", "r1", "outro.md"))).toBe(false);
  expect(await tools.call("edit_file", { path: "src/app.ts", old: "1", new: "2" })).toStartWith(
    "BLOCKED:",
  );
  expect(readFileSync(join(root, "src", "app.ts"), "utf8")).toBe("export const x = 1;\n");
});

test("Q36.1: leitura segue livre; outra ferramenta que escreve é BLOCKED", async () => {
  const { tools } = setup();
  expect(await tools.call("read_file", { path: "src/app.ts" })).toContain("export const x");
  expect(await tools.call("grep", { pattern: "export" })).toContain("src/app.ts");
  expect(await tools.call("run_command", { command: "touch x" })).toStartWith("BLOCKED:");
  expect(tools.names()).toEqual(
    [
      "edit_file",
      "find_files",
      "grep",
      "list_dir",
      "read_file",
      "run_command",
      "write_file",
    ].sort(),
  );
});

// ---------- ADR-0032: globs (REPRODUCE) e comandos permitidos (REPRODUCE/SIMPLIFY) ----------

function setupWith(writePaths: string[], commands?: string[]) {
  const root = mkdtempSync(join(tmpdir(), "hx-confine-"));
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "test"));
  writeFileSync(join(root, "src", "app.ts"), "export const x = 1;\n");
  const sandbox = new Sandbox(root);
  const reg = new ToolRegistry([...fsTools(sandbox), ...searchTools(sandbox)]);
  const ran: string[] = [];
  reg.add({
    name: "run_command",
    description: "d",
    parameters: { type: "object", properties: {} },
    mutates: true,
    fn: (args) => {
      ran.push(String(args.command));
      return "exit=0";
    },
  });
  return { root, ran, tools: confineWrites(reg, writePaths, commands ? { commands } : {}) };
}

test("ADR-0032: glob confina a escrita aos caminhos de teste", async () => {
  const { root, tools } = setupWith(["test/**", "**/*.test.*"]);
  expect(await tools.call("write_file", { path: "test/a.test.ts", content: "a" })).toStartWith(
    "ok:",
  );
  expect(await tools.call("write_file", { path: "src/b.test.ts", content: "b" })).toStartWith(
    "ok:",
  );
  expect(await tools.call("write_file", { path: "c.test.ts", content: "c" })).toStartWith("ok:");
  for (const path of ["src/app.ts", "src/novo.ts", "../test/x.ts", "/test/x.ts"]) {
    expect(await tools.call("write_file", { path, content: "x" }), path).toStartWith("BLOCKED:");
  }
  expect(readFileSync(join(root, "src", "app.ts"), "utf8")).toBe("export const x = 1;\n");
});

test("ADR-0032: com `commands`, run_command roda só os comandos dados, sem encadear", async () => {
  const { ran, tools } = setupWith(["test/**"], ["bun test", "git status"]);
  expect(await tools.call("run_command", { command: "bun test test/a.test.ts" })).toBe("exit=0");
  expect(await tools.call("run_command", { command: "bun test 2>&1 | tail -n 40" })).toBe("exit=0");
  for (const command of [
    "rm -rf src",
    "bun testx",
    "bun test; rm -rf src",
    "bun test && git commit -am x",
    "bun test > src/app.ts",
    "bun test $(rm x)",
    "bun test | sh",
  ]) {
    expect(await tools.call("run_command", { command }), command).toStartWith("BLOCKED:");
  }
  expect(ran).toEqual(["bun test test/a.test.ts", "bun test 2>&1 | tail -n 40"]);
});

// SPEC-0015 E1 (D8): `[validation] on_edit` — comandos rápidos depois de cada write_file/edit_file
// bem-sucedido, pelo backend do sandbox; saída truncada no fim do resultado; falha não derruba.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseOnEdit } from "../../src/config/index.ts";
import type { Operations, RunResult } from "../../src/operations/local.ts";
import { Sandbox, fsTools } from "../../src/tools/fs.ts";

/** Operations em memória que registra os comandos e responde com `reply`. */
function memOps(reply: (cmd: string) => Partial<RunResult> | Promise<Partial<RunResult>>) {
  const files = new Map<string, string>();
  const cmds: string[] = [];
  const ops: Operations = {
    root: "/remoto",
    readText: (p) => files.get(p) ?? "",
    writeText: (p, c) => {
      files.set(p, c);
    },
    exists: (p) => files.has(p),
    isDir: () => false,
    listEntries: () => [],
    run: async (cmd) => {
      cmds.push(cmd);
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, ...(await reply(cmd)) };
    },
  };
  return { ops, cmds, files };
}

function tool(ops: Operations, name: string, onEdit?: string[]) {
  const t = fsTools(new Sandbox(ops), onEdit ? { onEdit } : {}).find((x) => x.name === name);
  if (!t) throw new Error(name);
  return t;
}

test("E1 — write_file e edit_file anexam a saída do on_edit, com o código de saída", async () => {
  const { ops, cmds } = memOps(() => ({ stdout: "tsc: 0 errors\n" }));
  const write = tool(ops, "write_file", ["bun x tsc --noEmit"]);
  const out = await write.fn({ path: "a.ts", content: "export const a = 1;\n" });
  expect(out).toMatch(/^ok: a\.ts written/);
  expect(out.endsWith("[on_edit] $ bun x tsc --noEmit → exit 0\ntsc: 0 errors")).toBe(true);

  const edit = fsTools(new Sandbox(ops), { onEdit: ["bun x tsc --noEmit"] }).find(
    (x) => x.name === "edit_file",
  );
  const edited = await edit?.fn({ path: "a.ts", old: "1", new: "2" });
  expect(edited).toMatch(/^ok: a\.ts edited\n\[on_edit\] \$ bun x tsc --noEmit → exit 0/);
  expect(cmds).toEqual(["bun x tsc --noEmit", "bun x tsc --noEmit"]);
});

test("E1 — comando falho, timeout ou exceção mantêm o resultado ok:", async () => {
  const { ops } = memOps((cmd) => {
    if (cmd === "lint") return { exitCode: 2, stderr: "a.ts:1 erro de tipo" };
    if (cmd === "lento") return { exitCode: -1, timedOut: true };
    throw new Error("backend caiu");
  });
  const write = tool(ops, "write_file", ["lint", "lento", "quebra"]);
  const out = await write.fn({ path: "a.ts", content: "x" });
  expect(out).toMatch(/^ok: /);
  expect(out).toContain("[on_edit] $ lint → exit 2\na.ts:1 erro de tipo");
  expect(out).toContain("[on_edit] $ lento → timed out after 30s");
  expect(out).toContain("[on_edit] $ quebra → failed: backend caiu");
});

test("E1 — saída longa é truncada", async () => {
  const { ops } = memOps(() => ({ exitCode: 1, stdout: "x".repeat(10_000) }));
  const out = await tool(ops, "write_file", ["check"]).fn({ path: "a.ts", content: "x" });
  expect(out).toContain("chars truncated)");
  expect(out.length).toBeLessThan(2_300);
});

test("E1 — sem on_edit nada roda e o resultado é o de sempre; erro da ferramenta não roda on_edit", async () => {
  const { ops, cmds } = memOps(() => ({}));
  const plain = await tool(ops, "write_file").fn({ path: "a.ts", content: "x" });
  expect(plain).toBe("ok: a.ts written (1 chars, 1 lines)");
  const failedEdit = await tool(ops, "edit_file", ["check"]).fn({
    path: "a.ts",
    old: "nada",
    new: "y",
  });
  expect(failedEdit).toMatch(/^ERROR: 'old' not found/);
  expect(cmds).toEqual([]);
});

test("E1 — on_edit roda de verdade pelo backend local", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-onedit-"));
  writeFileSync(join(dir, "seed.txt"), "");
  const write = tool(new Sandbox(dir).ops, "write_file", ["wc -c < novo.txt"]);
  const out = await write.fn({ path: "novo.txt", content: "abc" });
  expect(out).toMatch(/\[on_edit\] \$ wc -c < novo\.txt → exit 0\n\s*3$/);
});

test("E1 — [validation] on_edit: lista de strings, padrão vazio, resto recusado", () => {
  expect(parseOnEdit(undefined)).toEqual([]);
  expect(parseOnEdit(["tsc --noEmit"])).toEqual(["tsc --noEmit"]);
  expect(() => parseOnEdit("tsc")).toThrow(/on_edit inválido/);
  expect(() => parseOnEdit([1])).toThrow(/on_edit inválido/);
});

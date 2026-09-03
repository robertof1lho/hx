import { expect, test } from "bun:test";
// paridade: reference/tests/test_tools.py (scratchpad)
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { noteTools } from "../../src/tools/notes.ts";

test("note_append acumula; note_read devolve o scratchpad", async () => {
  const runDir = mkdtempSync(join(tmpdir(), "hx-nt-"));
  const [append, read] = noteTools(runDir);
  expect(await read!.fn({})).toBe("(sem notas)");
  expect(await append!.fn({ text: "decisão 1" })).toMatch(/^ok:/);
  await append!.fn({ text: "decisão 2  " });
  const body = await read!.fn({});
  expect(body).toBe("decisão 1\ndecisão 2\n");
});

import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sandbox } from "../../src/tools/fs.ts";
import { shellTools } from "../../src/tools/shell.ts";

// Tarefa H: num pipe com estágio falho, o cabeçalho diz `exit=N (pipestatus=…)`; o exit é o de
// sempre (sem pipefail) e a saída não muda. Roda pelo backend local (bash quando há).
const hasBash = !!Bun.which("bash");

async function run(command: string): Promise<string> {
  const sb = new Sandbox(mkdtempSync(join(tmpdir(), "hx-ps-tool-")));
  const [tool] = shellTools(sb, [], { yolo: true });
  return tool!.fn({ command });
}

test.skipIf(!hasBash)("false | true → exit=0 (pipestatus=1 0)", async () => {
  expect(await run("false | true")).toBe("exit=0 (pipestatus=1 0)\n(no output)");
});

test.skipIf(!hasBash)("true | true → exit=0 sem pipestatus", async () => {
  expect(await run("true | true")).toBe("exit=0\n(no output)");
});

test.skipIf(!hasBash)("echo x | grep y → exit=1 de sempre, com pipestatus", async () => {
  expect(await run("echo x | grep y")).toBe("exit=1 (pipestatus=0 1)\n(no output)");
});

test.skipIf(!hasBash)("comando único que falha: igual a antes", async () => {
  expect(await run("echo oi; false")).toBe("exit=1\noi");
});

test.skipIf(!hasBash)("o caso das evidências: falha mascarada pelo pipe aparece", async () => {
  const out = await run("printf '(fail) x\\n'; exit 1 | grep fail | head -n 5");
  expect(out.startsWith("exit=0 (pipestatus=1 1 0)\n")).toBe(true);
});

test.skipIf(!hasBash)("multilinha e cadeia && seguem funcionando, saída intacta", async () => {
  expect(await run("echo a && echo b | cat\necho c >&2")).toBe("exit=0\na\nb\n\n[stderr]\nc");
  expect(await run("echo a && false | cat")).toBe("exit=0 (pipestatus=1 0)\na");
});

test.skipIf(!hasBash)("stdout/stderr byte a byte; erro de sintaxe sem o invólucro", async () => {
  expect(await run("printf 'x\\n\\n' ; printf 'e ' >&2 | cat")).toBe("exit=0\nx\n\n\n[stderr]\ne");
  const out = await run("echo )");
  expect(out).toMatch(/^exit=2\n/);
  expect(out).toContain("`echo )'");
  expect(out).not.toContain("PIPESTATUS");
  expect(out).not.toContain("hx:pipestatus");
});

test("a descrição de run_command fala de pipestatus=", () => {
  const sb = new Sandbox(mkdtempSync(join(tmpdir(), "hx-ps-tool-")));
  const [tool] = shellTools(sb, []);
  expect(tool!.description).toContain("pipestatus=");
});

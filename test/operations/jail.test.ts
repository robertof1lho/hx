import { expect, test } from "bun:test";
import { JailOperations } from "../../src/operations/jail.ts";
import type { RunResult } from "../../src/operations/local.ts";

const FAIL: RunResult = { exitCode: 1, stdout: "", stderr: "jail falhou", timedOut: false };

class FailingJail extends JailOperations {
  protected jailSync(): RunResult {
    return FAIL;
  }
}

test("JailOperations.jailArgv: ai-jail -- sh -c <cmd>", () => {
  expect(new JailOperations("/app").jailArgv("ls -la")).toEqual([
    "ai-jail",
    "--",
    "sh",
    "-c",
    "ls -la",
  ]);
});

test("JailOperations encapsula cwd e escrita em comandos verificáveis", () => {
  const ops = new JailOperations("/projeto com espaço");
  expect(ops.runJailedCmd("bun test")).toBe("cd '/projeto com espaço' && bun test");
  expect(ops.writeJailedCmd("/app/a/b.txt")).toBe("mkdir -p '/app/a' && cat > '/app/a/b.txt'");
});

test("JailOperations propaga falha nas operações que exigem sucesso", () => {
  const ops = new FailingJail("/app");
  expect(() => ops.readText("/app/x")).toThrow(/jail falhou/);
  expect(() => ops.writeText("/app/x", "conteúdo")).toThrow(/jail falhou/);
  expect(ops.exists("/app/x")).toBe(false);
  expect(ops.isDir("/app/x")).toBe(false);
});

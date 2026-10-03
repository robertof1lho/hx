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

test("JailOperations sobe o ai-jail com cwd = root (o jail monta o cwd do processo)", () => {
  // Sem isso, com --root ≠ cwd do hx, o projeto fica FORA do sandbox e todo
  // comando falha (`cd root` → No such file) — achado ao rotear o `hx check` (D11).
  expect(new JailOperations("/projeto").spawnCwd()).toBe("/projeto");
});

test.skipIf(!Bun.which("ai-jail"))(
  "JailOperations.run executa no root mesmo com cwd do processo em outro lugar",
  async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = mkdtempSync(join(tmpdir(), "hx-jail-root-"));
    const r = await new JailOperations(root).run("pwd", 30);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe(root);
  },
  30_000,
);

test("JailOperations encapsula cwd e escrita em comandos verificáveis", () => {
  const ops = new JailOperations("/projeto com espaço");
  expect(ops.runJailedCmd("bun test")).toBe("cd '/projeto com espaço' && bun test");
  expect(ops.writeJailedCmd("/app/a/b.txt")).toBe("mkdir -p '/app/a' && cat > '/app/a/b.txt'");
});

test("JailOperations limita o jail aos mounts e ambiente efetivos do worker", () => {
  const ops = new JailOperations("/app").forWorker({
    readPaths: ["src/**", "docs/**"],
    writePaths: ["src/**", "test/unit/**"],
    mounts: ["/opt/toolchain"],
    envAllowlist: ["CI", "API_BASE"],
  });
  expect(ops.jailArgv("bun test")).toEqual([
    "ai-jail",
    "--lockdown",
    "--no-network",
    "--no-inherit-env",
    "--map",
    "/app/src",
    "--map",
    "/app/docs",
    "--rw-map",
    "/app/src",
    "--rw-map",
    "/app/test/unit",
    "--map",
    "/opt/toolchain",
    "--env",
    "CI",
    "--env",
    "API_BASE",
    "--",
    "sh",
    "-c",
    "bun test",
  ]);
});

test("JailOperations propaga falha nas operações que exigem sucesso", () => {
  const ops = new FailingJail("/app");
  expect(() => ops.readText("/app/x")).toThrow(/jail falhou/);
  expect(() => ops.writeText("/app/x", "conteúdo")).toThrow(/jail falhou/);
  expect(ops.exists("/app/x")).toBe(false);
  expect(ops.isDir("/app/x")).toBe(false);
});

test.skipIf(!Bun.which("ai-jail"))(
  "Q05.3: JailOperations.run com pipeline respeita o timeout",
  async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = mkdtempSync(join(tmpdir(), "hx-jail-to-"));
    const t0 = performance.now();
    const r = await new JailOperations(root).run("sleep 32 | cat", 1);
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(r.timedOut).toBe(true);
  },
  15_000,
);

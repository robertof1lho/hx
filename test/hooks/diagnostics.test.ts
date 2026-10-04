// SPEC-0004 §5.4 (D8/D9): enricher de diagnóstico pós-escrita.
import { expect, test } from "bun:test";
import { diagnosticsFilter } from "../../src/hooks/diagnostics.ts";
import { AFTER_TOOL_CALL, HookRegistry } from "../../src/hooks/registry.ts";
import { fakeOps } from "../fake-ops.ts";

const OK = "ok: src/a.ts gravado (10 chars, 1 linhas)";

function registryWith(ops: ReturnType<typeof fakeOps>): HookRegistry {
  const h = new HookRegistry();
  h.on(AFTER_TOOL_CALL, diagnosticsFilter(ops));
  return h;
}

test("D8: escrita de .ts com erro de lint anexa o diagnóstico ao resultado", async () => {
  const lint = Array.from({ length: 15 }, (_, i) => `src/a.ts:${i + 1} lint/x erro ${i}`);
  const ops = fakeOps(() => ({ exitCode: 1, stdout: lint.join("\n") }));
  const out = await registryWith(ops).runFilterAsync(AFTER_TOOL_CALL, OK, {
    tool: "write_file",
    args: { path: "src/a.ts", content: "x" },
  });
  expect(out.startsWith(OK)).toBe(true);
  expect(out).toContain("[lint_diagnostics for ");
  expect(out).toContain("erro 0");
  expect(out).toContain("erro 9");
  expect(out).not.toContain("erro 10"); // no máximo 10 linhas
  expect(ops.cmds.length).toBe(1);
  expect(ops.cmds[0]).toContain("'src/a.ts'");
});

test("D9: arquivo limpo → resultado inalterado", async () => {
  const ops = fakeOps(() => ({ exitCode: 0, stdout: "Checked 1 file" }));
  const out = await registryWith(ops).runFilterAsync(AFTER_TOOL_CALL, OK, {
    tool: "edit_file",
    args: { path: "src/a.ts" },
  });
  expect(out).toBe(OK);
});

test("D9: ferramenta de lint ausente → resultado inalterado", async () => {
  const ops = fakeOps(() => ({ exitCode: 127, stderr: "biome: command not found" }));
  const out = await registryWith(ops).runFilterAsync(AFTER_TOOL_CALL, OK, {
    tool: "write_file",
    args: { path: "src/a.ts" },
  });
  expect(out).toBe(OK);
});

test("não age em outras ferramentas, extensões sem linter, falha da escrita ou exceção", async () => {
  const ops = fakeOps(() => ({ exitCode: 1, stdout: "erro" }));
  const h = registryWith(ops);
  expect(
    await h.runFilterAsync(AFTER_TOOL_CALL, OK, { tool: "read_file", args: { path: "a.ts" } }),
  ).toBe(OK);
  expect(
    await h.runFilterAsync(AFTER_TOOL_CALL, OK, { tool: "write_file", args: { path: "a.md" } }),
  ).toBe(OK);
  expect(
    await h.runFilterAsync(AFTER_TOOL_CALL, "ERROR: x", {
      tool: "write_file",
      args: { path: "a.ts" },
    }),
  ).toBe("ERROR: x");
  expect(await h.runFilterAsync(AFTER_TOOL_CALL, OK, { tool: "write_file" })).toBe(OK);
  expect(ops.cmds).toEqual([]);
  const boom = new HookRegistry();
  boom.on(
    AFTER_TOOL_CALL,
    diagnosticsFilter({
      run: () => Promise.reject(new Error("caiu")),
    }),
  );
  expect(
    await boom.runFilterAsync(AFTER_TOOL_CALL, OK, { tool: "write_file", args: { path: "a.ts" } }),
  ).toBe(OK);
});

test("timeout do lint → resultado inalterado", async () => {
  const ops = fakeOps(() => ({ exitCode: -1, timedOut: true, stdout: "parcial" }));
  const out = await registryWith(ops).runFilterAsync(AFTER_TOOL_CALL, OK, {
    tool: "write_file",
    args: { path: "a.ts" },
  });
  expect(out).toBe(OK);
});

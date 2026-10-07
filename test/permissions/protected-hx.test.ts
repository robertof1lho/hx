// A config de projeto mora em `.hx/` (hx init; este repo desde 2026-10-06): um agente não pode
// reescrever a própria política (modelos, portões, backend, workers) nem a release fixada dos
// perfis e skills padrão.
import { expect, test } from "bun:test";
import { protectedPattern } from "../../src/permissions/paths.ts";

test("config e política em .hx/ são protegidas como as de .ai/ e da raiz", () => {
  expect(protectedPattern(".hx/config.toml")).toBe(".hx/*.toml");
  expect(protectedPattern(".hx/workers.toml")).toBe(".hx/*.toml");
  expect(protectedPattern(".hx/lib/agents/main.md")).toBe(".hx/lib/**");
  expect(protectedPattern("config.toml")).toBe("config.toml");
  expect(protectedPattern(".ai/workers.toml")).toBe(".ai/*.toml");
});

test("o resto do projeto segue editável", () => {
  expect(protectedPattern("src/app.ts")).toBeNull();
  expect(protectedPattern(".hx.lock")).toBeNull();
  expect(protectedPattern("docs/spec/SPEC-0001-x.md")).toBeNull();
});

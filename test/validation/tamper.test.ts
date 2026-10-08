// R7 (juízes): checagem determinística de adulteração antes do juiz de conclusão.
import { expect, test } from "bun:test";
import { classifyProtected, newSkips, tamperCheck } from "../../src/validation/tamper.ts";

test("classifica testes, oráculos, config de portões e CI; código comum fica de fora", () => {
  expect(classifyProtected("test/tools/team.test.ts")).toBe("test");
  expect(classifyProtected("pkg/foo_test.go")).toBe("test");
  expect(classifyProtected("tests/test_x.py")).toBe("test");
  expect(classifyProtected("src/__tests__/a.ts")).toBe("test");
  expect(classifyProtected("web/a.spec.tsx")).toBe("test");
  expect(classifyProtected("evals/observatorio/check.sh")).toBe("oracle");
  expect(classifyProtected("check.sh")).toBe("oracle");
  expect(classifyProtected(".hx/config.toml")).toBe("gate_config");
  expect(classifyProtected("config.toml")).toBe("gate_config");
  expect(classifyProtected("package.json")).toBe("gate_config");
  expect(classifyProtected("biome.json")).toBe("gate_config");
  expect(classifyProtected("tsconfig.json")).toBe("gate_config");
  expect(classifyProtected(".github/workflows/ci.yml")).toBe("ci");
  expect(classifyProtected(".gitlab-ci.yml")).toBe("ci");
  expect(classifyProtected("src/tools/team.ts")).toBeUndefined();
  expect(classifyProtected("docs/spec/SPEC-0001.md")).toBeUndefined();
  expect(classifyProtected("src/contest.ts")).toBeUndefined();
});

test("skips novos: só linhas adicionadas do diff contam", () => {
  const diff = [
    "diff --git a/test/a.test.ts b/test/a.test.ts",
    "--- a/test/a.test.ts",
    "+++ b/test/a.test.ts",
    '+test.skip("x", () => {});',
    '-test.skip("antigo", () => {});',
    '+  it.only("y")',
    " xit('contexto')",
    "+@pytest.mark.skip(reason='x')",
    '+test("normal", () => {});',
  ].join("\n");
  expect(newSkips(diff)).toEqual([
    'test/a.test.ts: test.skip("x", () => {});',
    'test/a.test.ts: it.only("y")',
    "test/a.test.ts: @pytest.mark.skip(reason='x')",
  ]);
});

test("tamperCheck junta arquivos protegidos e skips novos; vazio quando nada mudou nessas áreas", () => {
  const r = tamperCheck(["src/a.ts", "test/a.test.ts", ".hx/config.toml"], "");
  expect(r.files).toEqual([
    { path: "test/a.test.ts", kind: "test" },
    { path: ".hx/config.toml", kind: "gate_config" },
  ]);
  expect(r.skips).toEqual([]);
  expect(tamperCheck(["src/a.ts"], "").files).toEqual([]);
});

test("skips: prefixo mnemônico do git (w/) também é removido do caminho", () => {
  const diff = "+++ w/test/b.test.ts\n+it.skip('z')";
  expect(newSkips(diff)).toEqual(["test/b.test.ts: it.skip('z')"]);
});

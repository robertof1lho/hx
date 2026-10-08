// ADR-0038: o `hx doctor` mostra a pilha, o setup e se o ambiente está pronto; um problema por ação.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { environmentReport } from "../../src/cli-commands/doctor-env.ts";
import { setupFromToml } from "../../src/config/sections.ts";

const uv = setupFromToml({ stack: "python-uv" });
const tmp = () => mkdtempSync(join(tmpdir(), "hx-doctorenv-"));

test("uv declarado, sem .venv: ainda não instalado, com a ação; com .venv: pronto", () => {
  const root = tmp();
  const r = environmentReport({ projectRoot: root, setup: uv }, () => "/bin/uv");
  expect(r.stack).toBe("python-uv");
  expect(r.ready).toBe(false);
  expect(r.lines.join("\n")).toContain("pilha:     Python com uv (declarada em [setup])");
  expect(r.lines.join("\n")).toContain("`uv sync --all-extras --all-groups`");
  expect(r.lines.join("\n")).toContain("ainda não instalado (.venv não existe)");
  expect(r.problems).toEqual([]);
  mkdirSync(join(root, ".venv"));
  expect(environmentReport({ projectRoot: root, setup: uv }, () => "/bin/uv").ready).toBe(true);
});

test("ferramenta do setup fora do PATH é um problema com a ação", () => {
  const r = environmentReport({ projectRoot: tmp(), setup: uv }, () => null);
  expect(r.problems).toHaveLength(1);
  expect(r.problems[0]?.simples).toContain("`uv` do setup não está instalado");
});

test("pilha detectada sem [setup]: aviso (não falha) com o que acrescentar", () => {
  const root = tmp();
  writeFileSync(join(root, "go.mod"), "module x\n");
  const r = environmentReport({ projectRoot: root, setup: setupFromToml(undefined) });
  expect(r.stack).toBe("go");
  expect(r.problems).toEqual([]);
  expect(r.lines.join("\n")).toContain('[setup] stack = "go"');
});

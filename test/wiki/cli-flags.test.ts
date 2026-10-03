// hx run --spec / --workflow (ADR-0020): erros de uso devem falhar antes de qualquer modelo.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");
const BUN = process.execPath;

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-cli-wiki-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  for (const name of ["main", "manager", "curator"]) {
    writeFileSync(
      join(d, ".ai", "agents", `${name}.md`),
      `---\nname: ${name}\ndescription: d\n---\np\n`,
    );
  }
  writeFileSync(join(d, "config.toml"), '[models]\nmain = "m"\n[operations]\nbackend = "local"\n');
  return d;
}

async function hx(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const proc = Bun.spawn([BUN, "run", CLI, ...args], { stdout: "pipe", stderr: "pipe" });
  const code = await proc.exited;
  return {
    code,
    out: await new Response(proc.stdout).text(),
    err: await new Response(proc.stderr).text(),
  };
}

test("--workflow desconhecido: exit 2 e lista os disponíveis", async () => {
  const r = await hx(["run", "x", "--workflow", "nada", "--root", projeto()]);
  expect(r.code).toBe(2);
  expect(r.err).toContain("workflow 'nada' não existe");
  expect(r.err).toContain("implement");
  expect(r.err).toContain("spec");
}, 15_000);

test("--spec com formato inválido: exit 1 com mensagem, sem chamar modelo", async () => {
  const r = await hx(["run", "x", "--spec", "spec-1", "--root", projeto()]);
  expect(r.code).toBe(1);
  expect(r.err).toContain("--spec inválido");
}, 15_000);

test("--spec sem wiki no projeto: erro explícito mandando rodar `hx wiki init`", async () => {
  const r = await hx(["run", "x", "--spec", "SPEC-0001", "--root", projeto()]);
  expect(r.code).toBe(1);
  expect(r.err).toContain("hx wiki init");
}, 15_000);

test("--agentic não combina com --spec/--workflow", async () => {
  const r = await hx(["run", "x", "--agentic", "--spec", "SPEC-0001", "--root", projeto()]);
  expect(r.code).toBe(2);
  expect(r.err).toContain("--agentic");
}, 15_000);

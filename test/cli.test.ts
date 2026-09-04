import { expect, test } from "bun:test";
// paridade: reference/tests/test_cli_surface.py (subconjunto — sem TUI)
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const BUN = process.execPath; // o binário bun em execução — não depende do $PATH

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-cli-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(join(d, ".ai", "agents", "main.md"), "---\nname: main\ndescription: d\n---\np\n");
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: d\n---\np\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    '[models]\nmain = "m"\n[validation]\n[[validation.gates]]\nname = "ok"\ncmd = "true"\n',
  );
  return d;
}

test("hx check roda os portões e devolve 0 se verdes", async () => {
  const dir = projeto();
  const proc = Bun.spawn([BUN, "run", CLI, "check", "--root", dir], { stdout: "pipe" });
  expect(await proc.exited).toBe(0);
  expect(await new Response(proc.stdout).text()).toContain("ok=ok");
});

test("hx doctor imprime a fiação sem lançar", async () => {
  const dir = projeto();
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], { stdout: "pipe" });
  expect(await proc.exited).toBe(0);
  const out = await new Response(proc.stdout).text();
  expect(out).toContain("modelos:");
  expect(out).toContain("llm:");
});

test("hx doctor mostra observabilidade e cota", async () => {
  const dir = projeto();
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], { stdout: "pipe" });
  expect(await proc.exited).toBe(0);
  const out = await new Response(proc.stdout).text();
  expect(out).toContain("observabilidade:");
  expect(out).toContain("cota:");
});

test("hx run: flag antes da tarefa não vira a tarefa; erro de proxy é limpo", async () => {
  const dir = projeto();
  const proc = Bun.spawn(
    [
      BUN,
      "run",
      CLI,
      "run",
      "--budget-usd",
      "0.10",
      "minha tarefa real",
      "--root",
      dir,
      "--no-review",
    ],
    { stdout: "pipe", stderr: "pipe", env: { ...process.env, HX_PROXY_KEY: "invalida" } },
  );
  const code = await proc.exited;
  const out = await new Response(proc.stdout).text();
  const err = await new Response(proc.stderr).text();
  expect(code).toBe(1);
  expect(`${err}${out}`).toContain('"task":"minha tarefa real"'); // #4: não pegou "0.10"
  expect(out).toContain('"outcome": "halted_llm_error"'); // #6: sem stack crua
});

test("hx run --agentic usa o modo orquestrador-é-o-modelo", async () => {
  const dir = projeto();
  const proc = Bun.spawn([BUN, "run", CLI, "run", "faça algo", "--root", dir, "--agentic"], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HX_PROXY_KEY: "invalida" },
  });
  const code = await proc.exited;
  const out = `${await new Response(proc.stderr).text()}${await new Response(proc.stdout).text()}`;
  expect(out).toContain("agentic_run_start"); // entrou no caminho agêntico
  expect(code).toBe(1); // proxy inválido → não completa
});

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

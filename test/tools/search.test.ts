import { expect, test } from "bun:test";
// paridade: reference/tests/test_search.py
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sandbox } from "../../src/tools/fs.ts";
import { searchTools } from "../../src/tools/search.ts";

const hasShell = !!(Bun.which("bash") ?? Bun.which("sh"));

function proj(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-se-"));
  mkdirSync(join(d, "src"));
  writeFileSync(join(d, "src", "app.ts"), "export function foo() {}\n");
  return d;
}

test.skipIf(!hasShell)("grep encontra com arquivo:linha", async () => {
  const [grep] = searchTools(new Sandbox(proj()));
  expect(await grep!.fn({ pattern: "function foo" })).toContain("src/app.ts:1:");
});

test.skipIf(!hasShell)("find_files casa glob", async () => {
  const [, find] = searchTools(new Sandbox(proj()));
  expect(await find!.fn({ glob: "**/*.ts" })).toContain("src/app.ts");
});

test.skipIf(!hasShell)("buscas respeitam os paths de leitura concedidos", async () => {
  const root = proj();
  mkdirSync(join(root, "private"));
  writeFileSync(join(root, "private", "secret.ts"), "export const secret = true;\n");
  const [grep, find] = searchTools(new Sandbox(root, { readPaths: ["src/**"] }));
  expect(await grep!.fn({ pattern: "export const" })).not.toContain("private/secret.ts");
  expect(await find!.fn({ glob: "**/*.ts" })).not.toContain("private/secret.ts");
});

// Regressão: run 20260916T000755-e0ecc2 — grep sem exclude de .ai/runs varreu
// events.jsonl (linhas de dezenas de KB com o `input` de llm_calls anteriores)
// e devolveu ~1.67MB, estourando o próximo llm_call (halted_llm_error).
test.skipIf(!hasShell)("grep ignora .ai/ (logs de execução do próprio HX)", async () => {
  const root = proj();
  mkdirSync(join(root, ".ai", "runs", "abc123"), { recursive: true });
  writeFileSync(
    join(root, ".ai", "runs", "abc123", "events.jsonl"),
    '{"kind":"llm_call","session":"deveria ficar de fora"}\n',
  );
  const [grep] = searchTools(new Sandbox(root));
  expect(await grep!.fn({ pattern: "session" })).not.toContain("deveria ficar de fora");
});

test.skipIf(!hasShell)("grep corta linhas individuais gigantes", async () => {
  const root = proj();
  const linhaGigante = `session ${"x".repeat(5_000)}`;
  writeFileSync(join(root, "src", "log.txt"), `${linhaGigante}\n`);
  const [grep] = searchTools(new Sandbox(root));
  const out = await grep!.fn({ pattern: "session" });
  expect(out.length).toBeLessThan(1_000);
});

test.skipIf(!hasShell)(
  "grep capa o tamanho total do resultado mesmo dentro do MAX_HITS",
  async () => {
    const root = proj();
    // 50 linhas < MAX_HITS(60), mas cada uma já cortada a 500 chars ainda soma
    // >20_000 no total — o cap por linha sozinho não basta, precisa do total.
    const linhas = Array.from({ length: 50 }, (_, i) => `session linha-${i} ${"y".repeat(3_000)}`);
    writeFileSync(join(root, "src", "log.txt"), `${linhas.join("\n")}\n`);
    const [grep] = searchTools(new Sandbox(root));
    const out = await grep!.fn({ pattern: "session" });
    expect(out.length).toBeLessThan(25_000);
    expect(out).toContain("truncated");
  },
);

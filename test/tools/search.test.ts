import { expect, test } from "bun:test";
// paridade: reference/tests/test_search.py
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sandbox } from "../../src/tools/fs.ts";
import { searchTools } from "../../src/tools/search.ts";
import { scopedSearchTools } from "../../src/workers/scoped-fs.ts";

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

// Busca cortada no limite precisa dizer que cortou: sem o aviso o agente lê a lista como completa.
test.skipIf(!hasShell)(
  "TRUNC grep no limite de 60 hits avisa o corte e como estreitar",
  async () => {
    const root = proj();
    writeFileSync(
      join(root, "src", "many.ts"),
      Array.from({ length: 70 }, (_, i) => `const hit${i} = ${i};`).join("\n"),
    );
    const [grep] = searchTools(new Sandbox(root));
    const out = await grep!.fn({ pattern: "const hit" });
    expect(out.split("\n").filter((l) => l.includes(":const hit"))).toHaveLength(60);
    expect(out).toContain("stopped at 60 hits");
    expect(out).toMatch(/glob/);
  },
);

test.skipIf(!hasShell)("TRUNC grep abaixo do limite não avisa corte", async () => {
  const [grep] = searchTools(new Sandbox(proj()));
  expect(await grep!.fn({ pattern: "function foo" })).not.toContain("stopped at");
});

test.skipIf(!hasShell)("TRUNC find_files no limite de 200 avisa quantos havia", async () => {
  const root = proj();
  mkdirSync(join(root, "gen"));
  for (let i = 0; i < 205; i++) writeFileSync(join(root, "gen", `f${i}.txt`), "x");
  const [, find] = searchTools(new Sandbox(root));
  const out = await find!.fn({ glob: "gen/*.txt" });
  expect(out.split("\n").filter((l) => l.startsWith("gen/"))).toHaveLength(200);
  expect(out).toContain("showing 200 of 205 files");
  expect(await find!.fn({ glob: "src/*.ts" })).not.toContain("showing");
});

test("TRUNC grep/find_files do worker (em processo) avisam o corte nos mesmos tetos", async () => {
  const root = proj();
  writeFileSync(
    join(root, "src", "many.ts"),
    Array.from({ length: 70 }, (_, i) => `const hit${i} = ${i};`).join("\n"),
  );
  mkdirSync(join(root, "gen"));
  for (let i = 0; i < 205; i++) writeFileSync(join(root, "gen", `f${i}.txt`), "x");
  const [grep, find] = scopedSearchTools(new Sandbox(root));
  const hits = await grep!.fn({ pattern: "const hit" });
  expect(hits.split("\n").filter((l) => l.includes(":const hit"))).toHaveLength(60);
  expect(hits).toContain("stopped at 60 hits");
  expect(await grep!.fn({ pattern: "function foo" })).not.toContain("stopped at");
  const files = await find!.fn({ glob: "gen/*.txt" });
  expect(files.split("\n").filter((l) => l.startsWith("gen/"))).toHaveLength(200);
  expect(files).toContain("showing 200 of 205 files");
});

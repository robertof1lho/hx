import { expect, test } from "bun:test";
// SPEC-0013 Q22/Q23 (auditoria ondas 1-5): o diff entregue ao revisor e ao CORRECT
// precisa incluir arquivos novos (não rastreados), funcionar em repo sem commit e
// avisar quando o git falha, sem tocar no índice do usuário. Git real, sem mock.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runShell } from "../../src/operations/local.ts";
import {
  type Shell,
  correctionHandoff,
  diffBlock,
  formatDiff,
  gateFailureFeedback,
} from "../../src/orchestrator/handoff.ts";

const GIT_ENV =
  "GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t";

function shellIn(dir: string): Shell {
  return (cmd) => runShell(cmd, dir, 30);
}

async function sh(dir: string, cmd: string): Promise<string> {
  const r = await runShell(cmd, dir, 30);
  if (r.exitCode !== 0) throw new Error(`${cmd}: ${r.stderr}`);
  return r.stdout;
}

async function repo(opts: { commit: boolean }): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "hx-handoff-"));
  await sh(dir, "git init -q");
  if (opts.commit) {
    writeFileSync(join(dir, "soma.ts"), "export const soma = (a: number, b: number) => a + b;\n");
    await sh(dir, `git add soma.ts && ${GIT_ENV} git commit -q -m inicial`);
  }
  return dir;
}

test("Q22.3 diffBlock inclui arquivo novo não rastreado (tarefa 'crie o arquivo X')", async () => {
  const dir = await repo({ commit: true });
  writeFileSync(join(dir, "novo.ts"), "export const x = 1;\n");
  const block = await diffBlock(shellIn(dir));
  expect(block).toContain("novo.ts");
  expect(block).toContain("+export const x = 1;");
});

test("Q22.4 diffBlock não altera o índice do usuário", async () => {
  const dir = await repo({ commit: true });
  writeFileSync(join(dir, "novo.ts"), "export const x = 1;\n");
  const indexPath = join(dir, ".git", "index");
  const before = readFileSync(indexPath);
  const statusBefore = await sh(dir, "git status --porcelain");
  await diffBlock(shellIn(dir));
  expect(readFileSync(indexPath).equals(before)).toBe(true);
  expect(await sh(dir, "git status --porcelain")).toBe(statusBefore);
  expect(statusBefore).toContain("?? novo.ts");
});

test("Q22.5 diffBlock mantém modificados e staged, e ignora o que o .gitignore exclui", async () => {
  const dir = await repo({ commit: true });
  writeFileSync(join(dir, "soma.ts"), "export const soma = (a: number, b: number) => a - b;\n");
  writeFileSync(join(dir, "staged.ts"), "export const s = 2;\n");
  await sh(dir, "git add staged.ts");
  writeFileSync(join(dir, ".gitignore"), "segredo.log\n");
  writeFileSync(join(dir, "segredo.log"), "nao deve aparecer\n");
  const block = await diffBlock(shellIn(dir));
  expect(block).toContain("+export const soma = (a: number, b: number) => a - b;");
  expect(block).toContain("+export const s = 2;");
  expect(block).toContain(".gitignore");
  expect(block).not.toContain("nao deve aparecer");
  expect(block).not.toMatch(/\+\+\+ \S*segredo\.log/);
  expect(block).not.toMatch(/segredo\.log\s+\|/);
});

test("Q22.6 repo sem commit: diffBlock mostra os arquivos em vez de vazio", async () => {
  const dir = await repo({ commit: false });
  writeFileSync(join(dir, "novo.ts"), "export const x = 1;\n");
  writeFileSync(join(dir, "staged.ts"), "export const s = 2;\n");
  await sh(dir, "git add staged.ts");
  const block = await diffBlock(shellIn(dir));
  expect(block).toContain("+export const x = 1;");
  expect(block).toContain("+export const s = 2;");
});

test("Q22.6b repo recém-criado, sem commit nem índice: arquivo novo aparece", async () => {
  const dir = await repo({ commit: false });
  writeFileSync(join(dir, "novo.ts"), "export const x = 1;\n");
  const block = await diffBlock(shellIn(dir));
  expect(block).toContain("+export const x = 1;");
  expect(await sh(dir, "git status --porcelain")).toBe("?? novo.ts\n");
});

test("Q22.7 git indisponível: diffBlock avisa explicitamente em vez de devolver vazio", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-handoff-nogit-"));
  const block = await diffBlock(shellIn(dir));
  expect(block).toContain("diff unavailable");
});

test("Q22.8 shell que lança: diffBlock avisa em vez de devolver vazio", async () => {
  const block = await diffBlock(async () => {
    throw new Error("sem ops");
  });
  expect(block).toContain("diff unavailable");
  expect(block).toContain("sem ops");
});

test("Q22.9 repo limpo: sem diff, sem aviso", async () => {
  const dir = await repo({ commit: true });
  expect(await diffBlock(shellIn(dir))).toBe("");
});

test("Q22.10 correctionHandoff: feedback + diff com arquivo novo + resumo do NOTES.md", async () => {
  const dir = await repo({ commit: true });
  writeFileSync(join(dir, "novo.ts"), "export const x = 1;\n");
  const out = await correctionHandoff(shellIn(dir), {
    feedback: "O portão 'testes' falhou.",
    notes: "- decidi criar novo.ts\n",
  });
  expect(out.startsWith("O portão 'testes' falhou.")).toBe(true);
  expect(out).toContain("+export const x = 1;");
  expect(out).toContain("## Run notes (NOTES.md, from note_append)\n- decidi criar novo.ts");
});

test("Q22.11 estado do hx (.ai/runs, .hx/runs) não entra no diff como arquivo novo", async () => {
  const dir = await repo({ commit: true });
  await sh(dir, "mkdir -p .ai/runs/r1/snapshot.git .hx/runs/r2 sub/.ai/runs/r3");
  writeFileSync(join(dir, ".ai/runs/r1/events.jsonl"), '{"marcadorRuns":1}\n');
  writeFileSync(join(dir, ".ai/runs/r1/snapshot.git/HEAD"), "ref: marcadorRuns\n");
  writeFileSync(join(dir, ".hx/runs/r2/state.json"), '{"marcadorRuns":2}\n');
  writeFileSync(join(dir, "sub/.ai/runs/r3/state.json"), '{"marcadorRuns":3}\n');
  writeFileSync(join(dir, "novo.ts"), "export const x = 1;\n");
  const block = await diffBlock(shellIn(dir));
  expect(block).toContain("+export const x = 1;");
  expect(block).not.toContain("marcadorRuns");
  expect(block).not.toContain("runs/");
});

test("X13 (ADR-0033): o mesmo portão falhando de novo faz o handoff nomear diagnostico-de-bugs", () => {
  const falha = (name: string) => ({
    feedback: () => `Gate '${name}' failed (exit=1).`,
    firstFailure: { name },
  });
  const data: Record<string, unknown> = {};
  expect(gateFailureFeedback(data, falha("testes"))).toBe("Gate 'testes' failed (exit=1).");
  expect(gateFailureFeedback(data, falha("tipos"))).not.toContain("diagnostico-de-bugs");
  const segunda = gateFailureFeedback(data, falha("testes"));
  expect(segunda).toStartWith("Gate 'testes' failed (exit=1).");
  expect(segunda).toContain('skill_open("diagnostico-de-bugs")');
  expect(segunda).toContain("Gate 'testes' has failed 2 times");
  expect(data.gateFailures).toEqual({ testes: 2, tipos: 1 });
  // sem relatório (ou sem portão falho), só o texto de sempre
  expect(gateFailureFeedback(data, undefined)).toBe("");
});

test("X13: o CORRECT do implement passa pelo contador (2ª falha do mesmo portão nomeia a skill)", async () => {
  const { correctionFeedback } = await import("../../src/workflows/implement.ts");
  const { ValidationReport } = await import("../../src/validation/gates.ts");
  const report = new ValidationReport([
    { name: "testes", passed: false, exitCode: 1, output: "1 fail", cmd: "bun test" },
  ] as never);
  const ctx = { state: { data: { validation: report } } } as never;
  expect(correctionFeedback(ctx, "change")).not.toContain("diagnostico-de-bugs");
  expect(correctionFeedback(ctx, "change")).toContain('skill_open("diagnostico-de-bugs")');
});

const fileDiff = (path: string, lines: number) =>
  [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -1 +1 @@",
    ...Array.from({ length: lines }, (_, i) => `+linha ${i} de ${path}`),
  ].join("\n");

test("R6 (auditoria p1): diff abaixo do teto sai inteiro, sem nota de corte", () => {
  const diff = [fileDiff("a.ts", 3), fileDiff("b.ts", 3)].join("\n");
  const out = formatDiff({ stat: " a.ts | 3 +\n b.ts | 3 +", diff }, 12_000);
  expect(out).toBe(
    `## Current repository diff\n\n### git diff --stat\n a.ts | 3 +\n b.ts | 3 +\n\n### git diff\n\`\`\`diff\n${diff}\n\`\`\``,
  );
  expect(out).not.toContain("Files cut");
});

test("R6 (auditoria p1): diff acima do teto = --stat + fatia por arquivo + nota com os cortados", () => {
  const small = fileDiff("pequeno.ts", 2);
  const diff = [fileDiff("grande1.ts", 400), small, fileDiff("grande2.ts", 400)].join("\n");
  const stat = " grande1.ts | 400 +\n pequeno.ts | 2 +\n grande2.ts | 400 +";
  const out = formatDiff({ stat, diff }, 4_000);
  expect(out).toContain(`### git diff --stat\n${stat}`);
  // o arquivo pequeno entra inteiro; cada grande mostra o começo, não o fim
  expect(out).toContain(small);
  expect(out).toContain("+linha 0 de grande1.ts");
  expect(out).toContain("+linha 0 de grande2.ts");
  expect(out).not.toContain("+linha 399 de grande1.ts");
  expect(out).not.toContain("+linha 399 de grande2.ts");
  const note = out.slice(out.indexOf("### Files cut from this diff"));
  expect(note).toContain("- grande1.ts\n- grande2.ts");
  expect(note).not.toContain("pequeno.ts");
  expect(note).toContain("`git diff -- <file>`");
  // o corpo do diff respeita o teto (mais as marcas de corte)
  const body = out.slice(out.indexOf("```diff\n") + 8, out.lastIndexOf("\n```"));
  expect(body.length).toBeLessThan(4_000 + 200);
});

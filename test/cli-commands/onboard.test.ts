// ADR-0037: `hx onboard` — detecção do modo, respostas de --answers e os dois fluxos de ponta a
// ponta com LLM falso (os perfis e skills reais do repo entram pelo HX_VANILLA_DIR).
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileAsker, parseAnswers } from "../../src/cli-commands/asker.ts";
import { initProject } from "../../src/cli-commands/init.ts";
import {
  BRIEF,
  CLAUDE_PROMPT,
  type ClaudeLauncher,
} from "../../src/cli-commands/onboard-handoff.ts";
import type { CommandRunner } from "../../src/cli-commands/onboard-setup.ts";
import {
  detectOnboardMode,
  onboardCommand,
  parseOnboardArgs,
  qaBlock,
} from "../../src/cli-commands/onboard.ts";
import { scaffoldProject } from "../../src/cli-commands/project-template.ts";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { STATE_PAGE } from "../../src/workflows/onboard.ts";

import { useFakeReleases } from "./fake-releases.ts";

const REPO = join(import.meta.dir, "..", "..");

function git(root: string, ...args: string[]): void {
  Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: root });
}

function put(root: string, rel: string, body: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
}

/** Diretório como o `hx init` o deixa (sem baixar release). */
function initialized(): string {
  const root = mkdtempSync(join(tmpdir(), "hx-onboard-"));
  scaffoldProject(root, { name: "app" });
  put(root, ".hx/config.toml", '[operations]\nbackend = "local"\n');
  put(root, ".gitignore", ".ai/runs/\n");
  return root;
}

describe("detecção do modo (C1)", () => {
  test("só os arquivos do hx init (e README) → novo", () => {
    const root = initialized();
    put(root, "README.md", "# app\n");
    expect(detectOnboardMode(root)).toEqual({ mode: "new", evidence: [] });
  });

  test("git com só o commit do init → novo", () => {
    const root = initialized();
    git(root, "init", "-q");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "hx init");
    expect(detectOnboardMode(root).mode).toBe("new");
  });

  test("arquivo de código fora dos do hx → existente, com a evidência", () => {
    const root = initialized();
    put(root, "src/index.ts", "export {};\n");
    put(root, "package.json", "{}\n");
    const d = detectOnboardMode(root);
    expect(d.mode).toBe("existing");
    expect(d.evidence.join(" ")).toContain("package.json, src");
  });

  test("histórico com commit de código (mesmo já apagado) → existente", () => {
    const root = initialized();
    git(root, "init", "-q");
    put(root, "main.go", "package main\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "código");
    git(root, "rm", "-q", "main.go");
    git(root, "commit", "-q", "-m", "apaga");
    const d = detectOnboardMode(root);
    expect(d.mode).toBe("existing");
    expect(d.evidence.join(" ")).toContain("2 commit(s)");
  });
});

describe("argumentos e respostas", () => {
  test("parseOnboardArgs valida --mode e --answers", () => {
    expect(parseOnboardArgs(["--mode", "new", "--answers", "a.json"])).toEqual({
      mode: "new",
      answersFile: "a.json",
    });
    expect(parseOnboardArgs(["--mode", "talvez"])).toBe("--mode aceita existing ou new");
    expect(parseOnboardArgs(["--answers"])).toBe("--answers espera um arquivo");
  });

  test("--answers aceita JSON com descrição, array JSON ou uma resposta por linha", async () => {
    expect(
      parseAnswers('{"description":"d","answers":["a","b"],"confirm":{"start":"s","model":false}}'),
    ).toEqual({ description: "d", answers: ["a", "b"], confirm: { start: true, model: false } });
    expect(parseAnswers('["x", "y"]')).toEqual({ answers: ["x", "y"], confirm: {} });
    expect(parseAnswers("um\n\ndois\n")).toEqual({ answers: ["um", "dois"], confirm: {} });
    const asker = fileAsker('{"description":"d","answers":["a"],"confirm":{"onboard":true}}');
    expect(asker.description).toBe("d");
    expect([await asker.ask(""), await asker.ask("")]).toEqual(["a", ""]);
    // confirmação ausente do arquivo é "não": um script nunca começa um run pago por acaso
    expect(await asker.confirm("onboard", "", false)).toBe(true);
    expect(await asker.confirm("start", "", true)).toBe(false);
  });
});

// ---------- fluxos com LLM falso ----------

let seq = 0;
const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.0001 },
  provider: null,
  ...o,
});
const write = (path: string, content: string) =>
  reply({
    toolCalls: [
      { id: `w${++seq}`, name: "write_file", arguments: JSON.stringify({ path, content }) },
    ],
  });
const complete = (value: Record<string, unknown>) =>
  reply({
    toolCalls: [
      {
        id: `c${++seq}`,
        name: "complete_task",
        arguments: JSON.stringify({
          summary: JSON.stringify({
            questions: [],
            gates: [],
            adrs: [],
            scaffold_task: "",
            summary_pt: "resumo",
            ...value,
          }),
        }),
      },
    ],
  });

class FakeLLM {
  calls: string[] = [];
  defaultModel = "fake/m";
  constructor(private script: LLMReply[]) {}
  async complete(m: Message[]): Promise<LLMReply> {
    this.calls.push(JSON.stringify(m));
    const next = this.script.shift();
    if (!next) throw new Error(`roteiro esgotado: ${JSON.stringify(m).slice(-400)}`);
    return next;
  }
}

const AGENTS_FILLED = `# app

## What this project is
A small TypeScript CLI that exports invoices.

## Commands
- \`bun test\`

## Where things are
| Path | Holds |
|---|---|
| \`src/\` | the CLI |
`;

const STATE = `---
title: Estado atual do projeto
type: concept
status: rascunho
updated: 2026-10-08
confidence: medium
summary: Estado atual do app levantado no onboarding.
sources: src/app.ts
---

# Estado atual do projeto

Um CLI em TypeScript; o ponto de entrada é \`src/app.ts:1\`.

## Contradições
Nenhuma registrada.
`;

const spec = (n: string, title: string) => `# SPEC-${n} — ${title}

- **Status:** proposta
- **Data:** 2026-10-08
- **Depende de:**
- **Fontes:**

## 1. Problema
A pessoa quer exportar faturas em CSV; hoje só há \`src/app.ts:1\`.

## 2. Domínio
- **Contexto:** —
- **Termos:** —

## 3. Decisões
D1. Exportar CSV primeiro, porque é a prioridade das respostas.

## 4. Critérios de aceite
| # | Critério | Como se verifica |
|---|---|---|
| F1 | O CLI exporta CSV | teste em test/export.test.ts |

## 5. Fora de escopo
1. Exportar PDF.

## 6. Riscos e perguntas abertas
Nenhum.
`;

const ADR = `# ADR-0001: TypeScript com Bun

- **Status:** aceito
- **Data:** 2026-10-08
- **Relacionados:** SPEC-0001

## Contexto
O projeto começa do zero.

## Decisão
TypeScript sobre Bun, com bun test.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Node + Jest | duas ferramentas a mais |

## Consequências
Um runtime só.
`;

const SCAFFOLD = `## Goal
Create the minimal Bun + TypeScript skeleton with one passing test.

## Context
- docs/spec/SPEC-0001-faturas.md, docs/adr/ADR-0001-typescript-com-bun.md

## Scope
- Change: package.json, src/, test/.

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| C1 | bun test passes | \`bun test\` exits 0 |

## Done when
Every gate is green.

## Report
Criterion table.`;

describe("hx onboard de ponta a ponta (LLM falso)", () => {
  let prevVanilla: string | undefined;
  beforeEach(() => {
    prevVanilla = process.env.HX_VANILLA_DIR;
    process.env.HX_VANILLA_DIR = join(REPO, ".ai");
  });
  afterEach(() => {
    process.env.HX_VANILLA_DIR = prevVanilla;
  });

  async function onboard(
    root: string,
    fake: FakeLLM,
    answers: string,
    mode?: "new",
    extra: {
      runCommand?: CommandRunner;
      claude?: ClaudeLauncher;
      verbose?: boolean;
    } = {},
  ) {
    put(
      root,
      "config.toml",
      '[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n[validation]\nreview_enabled = false\n',
    );
    const cfg = await loadConfig(root);
    const lines: string[] = [];
    const opts = { ...(mode ? { mode } : {}), ...(extra.verbose ? { verbose: true } : {}) };
    const code = await onboardCommand(cfg, opts, {
      runner: async ({ echo }) => {
        const o = new Orchestrator(cfg, { echo });
        o.llm = fake as never;
        o.rebuildRegistry();
        return o;
      },
      asker: fileAsker(answers),
      print: (s) => lines.push(s),
      runCommand: extra.runCommand ?? (async () => ({ exitCode: 127, stdout: "", stderr: "" })),
      hxHost: { execPath: "/opt/hx/hx-exe", argv1: "/$bunfs/root/hx-exe" },
      ...(extra.claude ? { claude: extra.claude } : {}),
    });
    return { code, out: lines.join("\n") };
  }

  /** Projeto em andamento com git e o roteiro survey → backlog do LLM falso. */
  function existingProject(): { root: string; fake: FakeLLM } {
    const root = initialized();
    put(root, "src/app.ts", "export const main = () => 1;\n");
    git(root, "init", "-q");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "base");
    const fake = new FakeLLM([
      // survey (onboarder)
      write("AGENTS.md", AGENTS_FILLED),
      write(STATE_PAGE, STATE),
      complete({
        questions: [
          { text: "O que você quer fazer primeiro?", default: "testes" },
          { text: "Alguma restrição de prazo?", default: "nenhuma" },
          { text: "Qual a prioridade seguinte?", default: "docs" },
        ],
        gates: [{ name: "testes", cmd: "bun test", verified: true }],
      }),
      // backlog (workflow spec, curador)
      write("docs/spec/SPEC-0001-exportar-faturas.md", spec("0001", "Exportar faturas")),
      reply({ content: "SPEC-0001 escrita" }),
    ]);
    return { root, fake };
  }

  /** O que o processo escreveu no stdout durante `fn` (fora o `print` do onboard). */
  async function stdoutOf<T>(fn: () => Promise<T>): Promise<{ value: T; stdout: string }> {
    const chunks: string[] = [];
    const spy = spyOn(process.stdout, "write").mockImplementation(((c: unknown) => {
      chunks.push(String(c));
      return true;
    }) as never);
    try {
      return { value: await fn(), stdout: chunks.join("") };
    } finally {
      spy.mockRestore();
    }
  }

  test("C1: as etapas não imprimem os eventos crus; --verbose os traz de volta", async () => {
    const quiet = existingProject();
    const a = await stdoutOf(() => onboard(quiet.root, quiet.fake, '["x", "", ""]'));
    expect(a.value.code).toBe(0);
    expect(a.stdout).not.toMatch(/^ {2}· /m);
    expect(a.value.out).toContain("✓ pronto");
    const loud = existingProject();
    const b = await stdoutOf(() =>
      onboard(loud.root, loud.fake, '["x", "", ""]', undefined, { verbose: true }),
    );
    expect(b.value.code).toBe(0);
    expect(b.stdout).toMatch(/^ {2}· llm_call/m);
  });

  test("C2: projeto existente → AGENTS.md, página de estado e backlog a partir das respostas", async () => {
    const { root, fake } = existingProject();
    // só `bun test` roda neste projeto; o resto "não existe"
    const ran: string[] = [];
    const runCommand: CommandRunner = async (cmd) => {
      ran.push(cmd);
      return cmd === "bun test"
        ? { exitCode: 0, stdout: "1 pass", stderr: "" }
        : { exitCode: 127, stdout: "", stderr: "command not found" };
    };
    const { code, out } = await onboard(
      root,
      fake,
      '["exportar faturas em CSV", "", "depois PDF"]',
      undefined,
      { runCommand },
    );
    expect(out).toContain("Parece um projeto em andamento");
    expect(code).toBe(0);
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).not.toMatch(/^\s*(?:-\s*)?TODO/m);
    expect(existsSync(join(root, STATE_PAGE))).toBe(true);
    // portão configurado sozinho, com o resumo em pt-BR simples
    expect(ran).toEqual(["bun test"]);
    expect(out).toContain("configurados: testes (`bun test`)");
    expect(readFileSync(join(root, ".hx/config.toml"), "utf8")).toContain('cmd  = "bun test"');
    expect(out).toContain("SPEC-0001");
    // sem confirmação no arquivo, o fim não abre o Claude Code e imprime as duas alternativas
    expect(out).toContain("Primeira tarefa: exportar faturas em CSV");
    expect(out).toContain('hx run --spec SPEC-0001 "$(cat .ai/onboard/first-task.md)"');
    // C3: o brief do orquestrador no CLAUDE.md aponta as páginas criadas e a primeira tarefa
    expect(readFileSync(join(root, "CLAUDE.md"), "utf8")).toContain(`@${BRIEF}`);
    const brief = readFileSync(join(root, BRIEF), "utf8");
    expect(brief).toContain(STATE_PAGE);
    expect(brief).toContain("docs/spec/SPEC-0001-exportar-faturas.md");
    expect(brief).toContain(".ai/onboard/first-task.md");
    expect(brief).toContain('mode: "workflow"');
    expect(JSON.parse(readFileSync(join(root, ".mcp.json"), "utf8")).mcpServers.hx.command).toBe(
      "/opt/hx/hx-exe",
    );
    const first = readFileSync(join(root, ".ai/onboard/first-task.md"), "utf8");
    expect(first).toContain("## Criteria");
    expect(first).toContain("| F1 | O CLI exporta CSV |");
    // o curador recebeu as respostas da entrevista (e o padrão para a resposta vazia)
    const curator = fake.calls.at(-2) ?? "";
    expect(curator).toContain("exportar faturas em CSV");
    expect(curator).toContain("(accepted the suggestion) nenhuma");
    expect(readFileSync(join(root, "docs/index.md"), "utf8")).toContain("SPEC-0001");
  });

  test("C3: projeto novo → visão, ADR proposta, AGENTS.md, portões e a tarefa do esqueleto", async () => {
    const root = initialized();
    const fake = new FakeLLM([
      // questions (onboarder)
      complete({
        questions: [
          { text: "Quem usa?", default: "o time financeiro" },
          { text: "Qual pilha?", default: "TypeScript com Bun" },
        ],
      }),
      // foundation (onboarder)
      write("AGENTS.md", AGENTS_FILLED),
      write("docs/spec/SPEC-0001-faturas.md", spec("0001", "Faturas")),
      complete({
        adrs: [ADR],
        gates: [{ name: "testes", cmd: "bun test", verified: false }],
        scaffold_task: SCAFFOLD,
      }),
    ]);
    // nada roda antes do esqueleto; o fim entrega ao Claude Code (sim, e o claude existe)
    const launched: { bin: string; args: string[]; cwd: string }[] = [];
    const { code, out } = await onboard(
      root,
      fake,
      '{"description": "um CLI que exporta faturas", "answers": ["", "TypeScript"], "confirm": {"claude": true}}',
      "new",
      {
        claude: {
          find: () => "/usr/bin/claude",
          launch: async (bin, args, cwd) => {
            launched.push({ bin, args, cwd });
            return 0;
          },
        },
      },
    );
    expect(out).toContain("Parece um projeto novo");
    expect(code).toBe(0);
    // a descrição e as respostas chegaram à fundação
    expect(fake.calls.at(-3)).toContain("um CLI que exporta faturas");
    expect(fake.calls.at(-3)).toContain("A: TypeScript");
    const adrs = readdirSync(join(root, "docs/adr"));
    expect(adrs).toEqual(["ADR-0001-typescript-com-bun.md"]);
    expect(readFileSync(join(root, "docs/adr", adrs[0] ?? ""), "utf8")).toContain(
      "- **Status:** proposta",
    );
    expect(existsSync(join(root, "docs/spec/SPEC-0001-faturas.md"))).toBe(true);
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).not.toContain("TODO");
    expect(readFileSync(join(root, ".ai/onboard/scaffold-task.md"), "utf8")).toContain("## Goal");
    // ADR-0038: a pilha do ADR (Bun) dá portões, allowlist e setup ANTES do esqueleto
    expect(out).toContain("Pilha: TypeScript com Bun (reconhecida pelas decisões de tecnologia)");
    expect(out).not.toContain("deixei o hx seguir sem eles");
    const cfgText = readFileSync(join(root, ".hx/config.toml"), "utf8");
    expect(cfgText).toContain('cmd  = "bun x tsc --noEmit"');
    expect(cfgText).toContain('cmd  = "bun test"');
    expect(cfgText).toMatch(/allow_commands = \[.*"bun test"/);
    expect(cfgText).toContain('stack     = "bun"');
    expect(cfgText).not.toContain("allow_no_gates");
    expect(cfgText.match(/cmd {2}= "bun test"/g)).toHaveLength(1);
    // o fim entrega ao Claude Code: brief com a visão, o ADR e o esqueleto; portões já prontos
    const brief = readFileSync(join(root, BRIEF), "utf8");
    expect(brief).toContain("docs/spec/SPEC-0001-faturas.md");
    expect(brief).toContain("docs/adr/ADR-0001-typescript-com-bun.md");
    expect(brief).toContain(".ai/onboard/scaffold-task.md");
    expect(brief).not.toContain("onboard --gates");
    expect(launched).toEqual([{ bin: "/usr/bin/claude", args: [CLAUDE_PROMPT], cwd: root }]);
    // modo novo não começa o esqueleto sozinho: nenhum run além de questions e foundation
    expect(out).not.toContain("Começando");
    expect(fake.calls).toHaveLength(4);
  });

  test("checagem reprova AGENTS.md com TODO e devolve a lista ao onboarder", async () => {
    const root = initialized();
    put(root, "src/app.ts", "export {};\n");
    const fake = new FakeLLM([
      write(STATE_PAGE, STATE),
      complete({
        questions: [
          { text: "a?", default: "x" },
          { text: "b?", default: "x" },
          { text: "c?", default: "x" },
        ],
      }),
      write("AGENTS.md", AGENTS_FILLED),
      complete({
        questions: [
          { text: "a?", default: "x" },
          { text: "b?", default: "x" },
          { text: "c?", default: "x" },
        ],
      }),
    ]);
    const cfgRoot = root;
    put(
      cfgRoot,
      "config.toml",
      '[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n[validation]\nreview_enabled = false\n',
    );
    const cfg = await loadConfig(root);
    const o = new Orchestrator(cfg, { echo: false });
    o.llm = fake as never;
    o.rebuildRegistry();
    const s = await o.run("survey", { workflow: "onboard", input: { stage: "survey" } });
    expect(s.outcome).toBe("completed");
    expect(s.correctionLoops).toBe(1);
    expect(fake.calls[2]).toContain("AGENTS.md still has a TODO line");
  });
});

test("C4: os próximos passos do hx init começam pelo hx onboard e explicam os dois modos", async () => {
  const { restore } = useFakeReleases();
  const lines: string[] = [];
  const log = spyOn(console, "log").mockImplementation((...a: unknown[]) => {
    lines.push(a.join(" "));
  });
  try {
    await initProject(join(mkdtempSync(join(tmpdir(), "hx-init-onb-")), "p"), {
      version: "v1.0.0",
    });
  } finally {
    log.mockRestore();
    restore();
  }
  const steps = lines.slice(lines.findIndex((l) => l.includes("Próximos passos")) + 1);
  expect(steps[0]).toMatch(/^\s+1\. hx onboard\s+#/);
  expect(steps[0]).toContain("projeto em andamento");
  expect(steps[0]).toContain("do zero");
  expect(steps[1]).toContain("abre o Claude Code");
});

describe("qaBlock: a sugestão chega ao modelo junto da resposta", () => {
  test("'pode ser com a sugestao' leva o texto da sugestão (regressão do finance-plan: virou Python)", () => {
    const text = qaBlock([
      {
        question: "Você tem preferência de linguagem?",
        default: "TypeScript, com SQLite",
        answer: "pode ser com a sugestao",
      },
      { question: "Onde roda?", default: "No seu computador", answer: "Numa VM pessoal" },
      { question: "Quem usa?", default: "Só você", answer: "" },
    ]);
    expect(text).toContain("Suggested: TypeScript, com SQLite");
    expect(text).toContain("refers to the suggestion above: TypeScript, com SQLite");
    // resposta própria fica como veio, com a sugestão só como contexto
    expect(text).toContain("A: Numa VM pessoal\n");
    expect(text).not.toContain("refers to the suggestion above: No seu computador");
    expect(text).toContain("A: (accepted the suggestion) Só você");
  });
});

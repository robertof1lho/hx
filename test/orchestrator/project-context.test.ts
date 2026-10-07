import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { type LLMReply, type Message, contentText } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

// loadConfig() mescla ~/.hx/config.toml por baixo do config.toml do projeto, e
// skillsDirs inclui ~/.hx/skills — que entra no catálogo do bloco de contexto.
// Sem isolar, estes testes leriam o ~/.hx real de quem roda. HX_HOME aponta
// para um tmpdir vazio, então o que chega ao prompt vem só do projeto.
const EMPTY_HOME = mkdtempSync(join(tmpdir(), "hx-home-empty-"));
const PREV_HOME = process.env.HX_HOME;

beforeAll(() => {
  process.env.HX_HOME = EMPTY_HOME;
});

afterAll(() => {
  // `delete` é obrigatório: em Node, `process.env.X = undefined` guarda a
  // STRING "undefined" em vez de remover a variável, vazando para outras suítes.
  // biome-ignore lint/performance/noDelete: preciso remover a env var, não vazá-la como "undefined"
  if (PREV_HOME === undefined) delete process.env.HX_HOME;
  else process.env.HX_HOME = PREV_HOME;
});

/** Projeto mínimo que passa o portão de primeira: queremos inspecionar o prompt,
 *  não exercitar o ciclo de correção. */
function projeto(docs: { agents?: string; context?: string } = {}): string {
  const d = mkdtempSync(join(tmpdir(), "hx-ctx-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: write_file\n---\nprompt de main\n",
  );
  if (docs.agents !== undefined) writeFileSync(join(d, ".ai", "AGENTS.md"), docs.agents);
  if (docs.context !== undefined) writeFileSync(join(d, ".ai", "CONTEXT.md"), docs.context);
  writeFileSync(
    join(d, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\n' +
      "[validation]\nreview_enabled = false\n" +
      '[[validation.gates]]\nname = "trivial"\ncmd = "true"\n',
  );
  return d;
}

/** Guarda as mensagens de cada chamada: é o que prova que o doc chegou ao modelo,
 *  em vez de só testar que contextBlock() montou uma string. */
class SpyLLM {
  seen: Message[][] = [];
  /** events.jsonl do run (preenchido por runWith). */
  events = "";
  defaultModel = "fake/coder";
  async complete(m: Message[], _t: unknown, _model: string | null): Promise<LLMReply> {
    this.seen.push(m);
    return {
      content: "pronto",
      toolCalls: [],
      raw: null,
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.0001 },
      provider: null,
    };
  }
  /** Todo o texto que o modelo viu, achatado. */
  get text(): string {
    return this.seen
      .flat()
      .map((x) => JSON.stringify(x))
      .join("\n");
  }
}

async function runWith(dir: string, cwd?: string): Promise<SpyLLM> {
  const cfg = await loadConfig(dir, cwd === undefined ? {} : { cwd });
  const orch = new Orchestrator(cfg, { echo: false });
  const spy = new SpyLLM();
  orch.llm = spy as never;
  orch.rebuildRegistry();
  const state = await orch.run("tarefa qualquer");
  spy.events = readFileSync(join(state.runDir, "events.jsonl"), "utf8");
  return spy;
}

test("CONTEXT.md do projeto chega ao prompt do modelo", async () => {
  const spy = await runWith(projeto({ context: "# Vocabulário\nPerfil: arquivo .md" }));
  expect(spy.text).toContain("project_context");
  expect(spy.text).toContain("Perfil: arquivo .md");
}, 15_000);

test("AGENTS.md e CONTEXT.md coexistem, cada um na sua tag", async () => {
  const spy = await runWith(
    projeto({ agents: "sempre rode os testes", context: "Runtime: model ou claude_agent" }),
  );
  expect(spy.text).toContain("project_instructions");
  expect(spy.text).toContain("sempre rode os testes");
  expect(spy.text).toContain("project_context");
  expect(spy.text).toContain("Runtime: model ou claude_agent");
});

test("sem CONTEXT.md não emite a tag (caso normal, não quebra)", async () => {
  const spy = await runWith(projeto({ agents: "só instruções" }));
  expect(spy.text).toContain("project_instructions");
  expect(spy.text).not.toContain("project_context");
});

test("CONTEXT.md vazio ou só espaços não vira tag oca", async () => {
  const spy = await runWith(projeto({ context: "   \n\n  " }));
  expect(spy.text).not.toContain("project_context");
});

test("projeto sem nenhum doc roda sem erro", async () => {
  const spy = await runWith(projeto());
  expect(spy.text).not.toContain("project_instructions");
  expect(spy.text).not.toContain("project_context");
  // o resto do bloco continua presente
  expect(spy.text).toContain("validation_gates");
});

test("um diretório chamado CONTEXT.md é ignorado em vez de estourar", async () => {
  const d = projeto();
  mkdirSync(join(d, ".ai", "CONTEXT.md"), { recursive: true });
  const spy = await runWith(d);
  expect(spy.text).not.toContain("project_context");
});

// SPEC-0013 Q37: AGENTS.md hierárquico (raiz → cwd) com teto de 32 KiB e aviso.
function subdir(root: string, ...parts: string[]): string {
  const d = join(root, ...parts);
  mkdirSync(d, { recursive: true });
  return d;
}

test("Q37.1: AGENTS.md da raiz ao cwd são concatenados, do mais geral ao mais específico", async () => {
  const d = projeto({ agents: "regra do .ai" });
  writeFileSync(join(d, "AGENTS.md"), "regra da raiz");
  const pkg = subdir(d, "packages");
  writeFileSync(join(pkg, "AGENTS.md"), "regra do packages");
  const web = subdir(d, "packages", "web");
  writeFileSync(join(web, "AGENTS.md"), "regra do web");
  // diretório intermediário sem AGENTS.md e irmão fora do caminho
  const outro = subdir(d, "outro");
  writeFileSync(join(outro, "AGENTS.md"), "regra do irmao");
  const spy = await runWith(d, join(web, "src", "deep"));
  const t = spy.text;
  for (const r of ["regra do .ai", "regra da raiz", "regra do packages", "regra do web"]) {
    expect(t).toContain(r);
  }
  expect(t).not.toContain("regra do irmao");
  expect(t.indexOf("regra do .ai")).toBeLessThan(t.indexOf("regra da raiz"));
  expect(t.indexOf("regra da raiz")).toBeLessThan(t.indexOf("regra do packages"));
  expect(t.indexOf("regra do packages")).toBeLessThan(t.indexOf("regra do web"));
  expect(spy.events).not.toContain("instructions_truncated");
}, 15_000);

test("Q37.1: cwd fora do projeto lê só a raiz (não sobe para fora)", async () => {
  const d = projeto();
  writeFileSync(join(d, "AGENTS.md"), "regra da raiz");
  const fora = mkdtempSync(join(tmpdir(), "hx-fora-"));
  writeFileSync(join(fora, "AGENTS.md"), "regra de fora");
  const spy = await runWith(d, fora);
  expect(spy.text).toContain("regra da raiz");
  expect(spy.text).not.toContain("regra de fora");
}, 15_000);

test("Q37.1: > 32 KiB emite instructions_truncated e corta no teto", async () => {
  const d = projeto({ agents: "a".repeat(30 * 1024) });
  writeFileSync(join(d, "AGENTS.md"), `${"b".repeat(8 * 1024)}FIMDARAIZ`);
  const spy = await runWith(d);
  const ev = spy.events
    .split("\n")
    .filter((l) => l.includes('"kind":"instructions_truncated"'))
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  expect(ev.length).toBe(1);
  expect(ev[0]?.limit).toBe(32 * 1024);
  expect(ev[0]?.bytes as number).toBeGreaterThan(32 * 1024);
  expect(spy.text).toContain("project_instructions");
}, 15_000);

test("Q37.2: acima do teto o corte sai do mais GERAL; o AGENTS.md mais específico fica inteiro", async () => {
  // .ai/AGENTS.md (mais geral) 30 KiB + raiz 8 KiB + packages/web (mais específico).
  const d = projeto({ agents: `INICIODOAI${"a".repeat(30 * 1024)}FIMDOAI` });
  writeFileSync(join(d, "AGENTS.md"), `INICIODARAIZ${"b".repeat(8 * 1024)}FIMDARAIZ`);
  const web = subdir(d, "packages", "web");
  writeFileSync(join(web, "AGENTS.md"), `INICIODOWEB${"w".repeat(4 * 1024)}FIMDOWEB`);
  const spy = await runWith(d, web);
  const t = spy.text;
  // o mais específico chega inteiro, e o seguinte (raiz) também cabe inteiro
  expect(t).toContain("INICIODOWEB");
  expect(t).toContain("FIMDOWEB");
  expect(t).toContain("INICIODARAIZ");
  expect(t).toContain("FIMDARAIZ");
  // o mais geral é o que perde texto (mantém o começo dele, perde o fim)
  expect(t).toContain("INICIODOAI");
  expect(t).not.toContain("FIMDOAI");
  expect(t).toContain("truncated");
  // ordem geral → específico preservada
  expect(t.indexOf("FIMDARAIZ")).toBeLessThan(t.indexOf("INICIODOWEB"));
  const ev = spy.events
    .split("\n")
    .filter((l) => l.includes('"kind":"instructions_truncated"'))
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  expect(ev.length).toBe(1);
  expect(ev[0]?.truncated).toBe(join(".ai", "AGENTS.md"));
  expect(ev[0]?.omitted).toEqual([]);
}, 15_000);

test("Q37.2: mais específico sozinho acima do teto é mantido no teto (os gerais saem)", async () => {
  const d = projeto({ agents: "REGRAGERALDOAI" });
  writeFileSync(join(d, "AGENTS.md"), `INICIODARAIZ${"r".repeat(40 * 1024)}FIMDARAIZ`);
  const spy = await runWith(d);
  expect(spy.text).toContain("INICIODARAIZ");
  expect(spy.text).not.toContain("REGRAGERALDOAI");
  expect(spy.text).toContain("truncated");
  const ev = spy.events
    .split("\n")
    .filter((l) => l.includes('"kind":"instructions_truncated"'))
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  expect(ev.length).toBe(1);
  expect(ev[0]?.truncated).toBe("AGENTS.md");
  expect(ev[0]?.omitted).toEqual([join(".ai", "AGENTS.md")]);
}, 15_000);

/** Blocos <project_instructions> que chegaram ao modelo, como texto cru (sem escape JSON). */
function instructionBlocks(spy: SpyLLM): string[] {
  const out: string[] = [];
  for (const m of spy.seen.flat()) {
    const found = contentText(m.content).match(
      /<project_instructions>[\s\S]*?<\/project_instructions>/g,
    );
    if (found) out.push(...found);
  }
  return out;
}

test("S5.2: bloco de instruções truncado, com a nota e as tags, fica ≤ 32 KiB no total", async () => {
  // multibyte de propósito: o teto é em bytes, não em chars.
  const d = projeto({ agents: "ação ".repeat(10 * 1024) });
  writeFileSync(join(d, "AGENTS.md"), "regra ".repeat(8 * 1024));
  const web = subdir(d, "packages", "web");
  writeFileSync(join(web, "AGENTS.md"), "específico ".repeat(2 * 1024));
  const spy = await runWith(d, web);
  const blocks = instructionBlocks(spy);
  expect(blocks.length).toBeGreaterThan(0);
  for (const b of blocks) {
    expect(b).toContain("truncated");
    expect(Buffer.byteLength(b)).toBeLessThanOrEqual(32 * 1024);
  }
}, 15_000);

test("S5.2: um único AGENTS.md acima do teto também respeita os 32 KiB com a nota", async () => {
  const d = projeto({ agents: "x".repeat(64 * 1024) });
  const spy = await runWith(d);
  const blocks = instructionBlocks(spy);
  expect(blocks.length).toBeGreaterThan(0);
  for (const b of blocks) expect(Buffer.byteLength(b)).toBeLessThanOrEqual(32 * 1024);
}, 15_000);

test("Q37.1: exatamente no teto não emite instructions_truncated", async () => {
  const d = projeto({ agents: "c".repeat(1024) });
  const spy = await runWith(d);
  expect(spy.events).not.toContain("instructions_truncated");
}, 15_000);

// ADR-0027 / SPEC-0014 W6: symlinks need admin or developer mode on Windows.
test.skipIf(process.platform === "win32")(
  "R7.4: AGENTS.md symlink para fora da raiz não entra no prompt e emite instructions_skipped",
  async () => {
    const d = projeto({ agents: "regra do .ai" });
    const fora = mkdtempSync(join(tmpdir(), "hx-ctx-fora-"));
    writeFileSync(join(fora, "segredo.md"), "CONTEUDO-DE-FORA");
    symlinkSync(join(fora, "segredo.md"), join(d, "AGENTS.md"));
    const spy = await runWith(d);
    expect(spy.text).not.toContain("CONTEUDO-DE-FORA");
    expect(spy.text).toContain("regra do .ai");
    const ev = spy.events
      .split("\n")
      .filter((l) => l.includes('"kind":"instructions_skipped"'))
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(ev.length).toBe(1);
    expect(String(ev[0]?.path)).toBe("AGENTS.md");
    expect(String(ev[0]?.reason)).toContain("fora da raiz");
  },
  15_000,
);

// ADR-0027 / SPEC-0014 W6: symlinks need admin or developer mode on Windows.
test.skipIf(process.platform === "win32")(
  "R7.4: AGENTS.md symlink para arquivo dentro da raiz continua aceito",
  async () => {
    const d = projeto();
    mkdirSync(join(d, "docs"));
    writeFileSync(join(d, "docs", "regras.md"), "regra por symlink interno");
    symlinkSync(join(d, "docs", "regras.md"), join(d, "AGENTS.md"));
    const spy = await runWith(d);
    expect(spy.text).toContain("regra por symlink interno");
    expect(spy.events).not.toContain("instructions_skipped");
  },
  15_000,
);

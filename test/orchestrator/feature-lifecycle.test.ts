// SPEC-0016 L1 e L4: o report.json guarda spec e commit de base; `implement --spec` com
// revisão aprovada passa por DOCUMENT e ARCHIVE (página da feature, status da spec,
// CHANGELOG e log da wiki), de ponta a ponta com LLM falso e um repositório git real.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { checkFeature } from "../../src/wiki/feature.ts";
import { lintWiki } from "../../src/wiki/lint.ts";
import { type Fixture, healthy, makeFixture, syncIndex } from "../wiki/fixture.ts";

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 1000, outputTokens: 200, costUsd: 0.001 },
  provider: null,
  ...o,
});
const write = (id: string, path: string, content: string) => ({
  id,
  name: "write_file",
  arguments: JSON.stringify({ path, content }),
});

class FakeLLM {
  calls: { model: string; text: string }[] = [];
  constructor(private script: LLMReply[]) {}
  async complete(m: Message[], _t: unknown, model: string | null) {
    this.calls.push({ model: model ?? "fake/coder", text: JSON.stringify(m) });
    return this.script.shift() as LLMReply;
  }
}

function git(dir: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", ...args], {
    cwd: dir,
  });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

const SPEC = (status: string) => `# SPEC-0001 — Fiação

- **Status:** ${status}
- **Data:** 2026-09-01
- **Depende de:** ADR-0001

## 3. Critérios de aceite
| # | Critério | Como se verifica | Estado | Evidência |
|---|---|---|---|---|
| F1 | o fio existe | leitura | ok | \`src/fio.ts:1\` |
`;

const SECTIONS =
  "## Resumo\nA SPEC-0001 liga o fio.\n\n## Entrada de changelog\nAdicionado: fio de ponta a ponta.\n\n## Pendências\nNenhuma.";

describe("ciclo de vida da feature (SPEC-0016 L1/L4)", () => {
  let fx: Fixture;

  beforeEach(() => {
    fx = makeFixture();
    fx.write(
      ".ai/agents/main.md",
      "---\nname: main\ndescription: d. Use when testing.\ntools: write_file, read_file\n---\nprompt de main\n",
    );
    fx.write(
      ".ai/agents/reviewer.md",
      "---\nname: reviewer\ndescription: d. Use when testing.\ntools: read_file\n---\nprompt de reviewer\n",
    );
    fx.write(".gitignore", ".ai/runs/\n");
    healthy(fx);
    fx.write("docs/spec/SPEC-0001-fiacao.md", SPEC("proposta"));
    syncIndex(fx);
    fx.write(
      "config.toml",
      '[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n[validation]\nreview_enabled = true\n[[validation.gates]]\nname = "testes"\ncmd = "true"\n',
    );
    git(fx.root, "init", "-q");
    git(fx.root, "add", "-A");
    git(fx.root, "commit", "-q", "-m", "base");
  });
  afterEach(() => fx.cleanup());

  async function orch(fake: FakeLLM): Promise<Orchestrator> {
    const o = new Orchestrator(await loadConfig(fx.root), { echo: false });
    o.llm = fake as never;
    o.rebuildRegistry();
    return o;
  }

  const read = (rel: string) => readFileSync(join(fx.root, rel), "utf-8");

  test("implement --spec: report com spec/baseCommit; DOCUMENT e ARCHIVE fecham a feature", async () => {
    const base = git(fx.root, "rev-parse", "HEAD");
    const fake = new FakeLLM([
      reply({
        toolCalls: [
          write("1", "src/fio.ts", "export const fio = true;\n"),
          write("2", "docs/spec/SPEC-0001-fiacao.md", SPEC("implementada")),
        ],
      }),
      reply({ content: "implementei" }),
      reply({ content: "APPROVED\nok" }),
      reply({ content: SECTIONS }),
    ]);
    const s = await (await orch(fake)).run("implemente a spec", { spec: "SPEC-0001" });
    expect(s.outcome).toBe("completed");
    expect(s.phases).toEqual(["IMPLEMENT", "VALIDATE", "REVIEW", "DOCUMENT", "ARCHIVE"]);

    // L1
    const report = JSON.parse(read(join(".ai/runs", s.runId, "report.json")));
    expect(report.spec).toBe("SPEC-0001");
    expect(report.baseCommit).toBe(base);

    // L4: a instrução do DOCUMENT traz a página gerada; as três seções vão para a página.
    const document = fake.calls.at(-1)?.text ?? "";
    expect(document).toContain("DOCUMENT phase");
    expect(document).toContain("feature_page path=");
    const page = read("docs/features/SPEC-0001-fiacao.md");
    // a resposta veio com os títulos antigos em português: a página sai com os ingleses
    expect(page).toContain("## Summary\n\nA SPEC-0001 liga o fio.");
    expect(page).toContain("## Changelog entry\n\nAdicionado: fio de ponta a ponta.");
    expect(page).toContain("## Open items\n\nNenhuma.");
    expect(page).toContain("`src/fio.ts` | A | 1 | 0");

    const short = git(fx.root, "rev-parse", "--short", "HEAD");
    expect(read("docs/spec/SPEC-0001-fiacao.md")).toContain(
      `- **Status:** implemented (feature: docs/features/SPEC-0001-fiacao.md; commit ${short})`,
    );
    expect(read("CHANGELOG.md")).toContain(
      "## [Unreleased]\n\n### Adicionado\n- fio de ponta a ponta (SPEC-0001).",
    );
    const log = read("docs/log.md");
    expect(log).toMatch(/spec \| SPEC-0001 archived: docs\/features\/SPEC-0001-fiacao\.md/);
    expect(log).toMatch(/spec \| SPEC-0001 implemented \(run /);
    expect(read("docs/index.md")).toContain("## Features");

    // A página prevê o report final: `--check` aprova logo depois do run, e o lint fica limpo.
    const runsDir = join(fx.root, ".ai/runs");
    expect(checkFeature(fx.root, "SPEC-0001", { runsDir })).toMatchObject({ ok: true });
    const findings = lintWiki({ root: fx.root });
    expect(findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(findings.filter((f) => f.rule === "feature-vinculo")).toEqual([]);
  });

  test("sem --spec: nada de DOCUMENT/ARCHIVE; o report leva baseCommit e não spec", async () => {
    const fake = new FakeLLM([reply({ content: "feito" }), reply({ content: "APPROVED\nok" })]);
    const s = await (await orch(fake)).run("tarefa sem spec");
    expect(s.outcome).toBe("completed");
    expect(s.phases).toEqual(["IMPLEMENT", "VALIDATE", "REVIEW"]);
    const report = JSON.parse(read(join(".ai/runs", s.runId, "report.json")));
    expect(report.spec).toBeUndefined();
    expect(report.baseCommit).toBe(git(fx.root, "rev-parse", "HEAD"));
  });

  test("workflow genérico (MCP): o report também leva spec e baseCommit", async () => {
    const fake = new FakeLLM([
      reply({
        toolCalls: [
          write("1", "src/fio.ts", "export const fio = true;\n"),
          write("2", "docs/spec/SPEC-0001-fiacao.md", SPEC("implementada")),
        ],
      }),
      reply({ content: "implementei" }),
      reply({ content: "APPROVED\nok" }),
      reply({ content: SECTIONS }),
    ]);
    const o = await orch(fake);
    const s = await o.runWorkflow("implement", { task: "implemente", spec: "SPEC-0001" });
    expect(s.outcome).toBe("completed");
    const report = JSON.parse(readFileSync(join(s.runDir, "report.json"), "utf-8"));
    expect(report.spec).toBe("SPEC-0001");
    expect(report.baseCommit).toMatch(/^[0-9a-f]{40}$/);
  });

  test("ADR-0031: revisão sem veredito para em halted_unreviewed, sem DOCUMENT e sem fechar a wiki", async () => {
    const fake = new FakeLLM([
      reply({
        toolCalls: [
          write("1", "src/fio.ts", "export const fio = true;\n"),
          write("2", "docs/spec/SPEC-0001-fiacao.md", SPEC("implementada")),
        ],
      }),
      reply({ content: "implementei" }),
      reply({ content: "talvez" }),
    ]);
    const s = await (await orch(fake)).run("implemente a spec", { spec: "SPEC-0001" });
    expect(s.outcome).toBe("halted_unreviewed");
    expect(s.phases).not.toContain("DOCUMENT");
    // o fechamento da wiki só vem com aprovação: nada registrado no log
    expect(read("docs/log.md")).not.toMatch(/spec \| SPEC-0001 implementada \(run /);
  });
});

// Emenda ADR-0024 (runs finance-plan 02bffc/0cf6b3): a tarefa exige um caminho protegido, o
// revisor reprova sempre o mesmo ponto e a edição do agente é BLOCKED. O CORRECT recebe a lista
// do que já foi bloqueado e o run para em `halted_needs_authority` na 1ª rodada inútil.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const hasGit = Bun.which("git") !== null;
const ADR = "docs/adr/ADR-0001-decisao.md";

function projeto(
  o: { mode?: "auto" | "strict"; loops?: number; mainAuthority?: boolean; tools?: string } = {},
) {
  const d = mkdtempSync(join(tmpdir(), "hx-auth-e2e-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  mkdirSync(join(d, "docs", "adr"), { recursive: true });
  writeFileSync(join(d, ADR), "# ADR-0001\nvelho\n");
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    `---\nname: main\ndescription: d\ntools: ${o.tools ?? "write_file, read_file"}\n${o.mainAuthority ? "authority: true\n" : ""}---\nprompt de main\n`,
  );
  writeFileSync(
    join(d, ".ai", "agents", "reviewer.md"),
    "---\nname: reviewer\ndescription: d\ntools: read_file\n---\nprompt de reviewer\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n[budget]\nmax_correction_loops = ${o.loops ?? 3}\n[validation]\nreview_enabled = true\n[[validation.gates]]\nname = "ok"\ncmd = "true"\n[permissions]\nmode = "${o.mode ?? "auto"}"\n`,
  );
  Bun.spawnSync(["git", "init", "-q"], { cwd: d });
  return d;
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 10, costUsd: 0 },
  provider: null,
  ...o,
});
const write = (id: string, path: string) =>
  reply({
    toolCalls: [{ id, name: "write_file", arguments: JSON.stringify({ path, content: id }) }],
  });

/** LLM por agente: o revisor sempre reprova o ADR; o `main` segue o roteiro de cada rodada. */
class PorAgente {
  defaultModel = "fake/coder";
  mainCalls: Message[][] = [];
  reviews = 0;
  constructor(private main: LLMReply[]) {}
  async complete(m: Message[]): Promise<LLMReply> {
    const system = String(m.find((x) => x.role === "system")?.content ?? "");
    if (system.includes("prompt de reviewer")) {
      this.reviews++;
      return reply({
        content: "REJECTED\nC1: ADR-0001 desatualizado (docs/adr/ADR-0001-decisao.md)",
      });
    }
    this.mainCalls.push(structuredClone(m));
    return this.main.shift() ?? reply({ content: "fim" });
  }
}

async function orch(dir: string, llm: PorAgente) {
  const o = new Orchestrator(await loadConfig(dir), { echo: false });
  o.llm = llm as never;
  o.rebuildRegistry();
  const events: Record<string, unknown>[] = [];
  o.log.subscribers.push((r) => events.push(r));
  return { o, events };
}

const sh = (id: string, command: string) =>
  reply({
    toolCalls: [{ id, name: "run_command", arguments: JSON.stringify({ command }) }],
  });

const TASK = `Implemente feito.txt e atualize ${ADR} com a decisão nova.`;

test.skipIf(!hasGit)(
  "bloqueio repetido sem mudança: handoff lista o bloqueado e o run para em halted_needs_authority",
  async () => {
    const dir = projeto();
    const llm = new PorAgente([
      // IMPLEMENT: tenta o ADR (BLOCKED) e entrega o código
      write("i1", ADR),
      write("i2", "feito.txt"),
      reply({ content: "implementei; o ADR foi bloqueado" }),
      // CORRECT 1: tenta o ADR de novo e não muda nada
      write("c1", ADR),
      reply({ content: "não consegui alterar o ADR" }),
      // CORRECT 2 nunca deveria acontecer
      write("c2", "outro.txt"),
      reply({ content: "x" }),
    ]);
    const { o, events } = await orch(dir, llm);
    const s = await o.run(TASK);

    expect(s.outcome).toBe("halted_needs_authority");
    expect(s.failureClass).toBe("config");
    // parou depois da 1ª rodada inútil, não no teto (3)
    expect(s.correctionLoops).toBe(1);
    expect(llm.reviews).toBe(2);
    // a 2ª rodada (o CORRECT) recebeu a lista do que foi bloqueado no IMPLEMENT
    const correctTurn = llm.mainCalls.find((m) => JSON.stringify(m).includes("Correction steps"));
    const text = JSON.stringify(correctTurn ?? []);
    expect(text).toContain("## Already tried and blocked");
    expect(text).toContain(`write_file ${ADR}`);
    // o motivo nomeia o caminho: evento, report.json e resumo
    expect(s.needsAuthority?.targets).toEqual([ADR]);
    expect(s.needsAuthority?.reason).toContain(ADR);
    const report = JSON.parse(readFileSync(join(s.runDir, "report.json"), "utf8"));
    expect(report.outcome).toBe("halted_needs_authority");
    expect(report.needsAuthority.reason).toContain(ADR);
    expect(events.find((e) => e.kind === "correction_needs_authority")).toMatchObject({
      targets: [ADR],
      why: "unchanged",
    });
    expect(events.find((e) => e.kind === "tool_call_blocked")).toMatchObject({
      tool: "write_file",
      target: ADR,
    });
    // o ADR não foi tocado
    expect(readFileSync(join(dir, ADR), "utf8")).toBe("# ADR-0001\nvelho\n");
  },
  30_000,
);

test.skipIf(!hasGit)(
  "controle: reprovação sem bloqueio mantém o laço normal até halted_max_corrections",
  async () => {
    const dir = projeto({ loops: 2 });
    const llm = new PorAgente([
      write("i1", "feito.txt"),
      reply({ content: "impl" }),
      write("c1", "a.txt"),
      reply({ content: "c1" }),
      write("c2", "b.txt"),
      reply({ content: "c2" }),
    ]);
    const { o, events } = await orch(dir, llm);
    const s = await o.run("Implemente feito.txt.");
    expect(s.outcome).toBe("halted_max_corrections");
    expect(s.correctionLoops).toBe(2);
    expect(events.some((e) => e.kind === "correction_needs_authority")).toBe(false);
    const correctTurn = llm.mainCalls.find((m) => JSON.stringify(m).includes("Correction steps"));
    expect(JSON.stringify(correctTurn ?? [])).not.toContain("Already tried and blocked");
  },
  30_000,
);

test.skipIf(!hasGit)(
  "preflight: tarefa que cita caminho protegido sem autoridade emite task_needs_authority e vai aos avisos",
  async () => {
    const dir = projeto({ loops: 0 });
    const llm = new PorAgente([write("i1", "feito.txt"), reply({ content: "impl" })]);
    const { o, events } = await orch(dir, llm);
    const s = await o.run(TASK);
    const ev = events.find((e) => e.kind === "task_needs_authority");
    expect(ev).toMatchObject({ paths: [ADR] });
    // emitido na partida: antes da 1ª chamada de LLM
    const at = events.indexOf(ev as Record<string, unknown>);
    expect(events.findIndex((e) => e.kind === "llm_call")).toBeGreaterThan(at);
    expect(s.warnings?.some((w) => w.startsWith("task_needs_authority") && w.includes(ADR))).toBe(
      true,
    );
  },
  30_000,
);

for (const caso of ["strict", "authority"] as const) {
  test.skipIf(!hasGit)(
    `preflight: sem aviso com ${caso}`,
    async () => {
      const dir =
        caso === "strict"
          ? projeto({ mode: "strict", loops: 0 })
          : projeto({ loops: 0, mainAuthority: true });
      const llm = new PorAgente([write("i1", "feito.txt"), reply({ content: "impl" })]);
      const { o, events } = await orch(dir, llm);
      const s = await o.run(TASK);
      expect(events.some((e) => e.kind === "task_needs_authority")).toBe(false);
      expect(s.warnings?.some((w) => w.startsWith("task_needs_authority")) ?? false).toBe(false);
    },
    30_000,
  );
}

test.skipIf(!hasGit || Bun.which("sed") === null)(
  "bloqueio pelo shell (emenda 2026-10-13): o aviso de partida, a lista no handoff e a regra de parada valem igual",
  async () => {
    const dir = projeto({ tools: "write_file, read_file, run_command" });
    const llm = new PorAgente([
      // IMPLEMENT: muda o ADR pelo shell (desfeito, BLOCKED) e entrega o código
      sh("i1", `sed -i s/velho/novo/ ${ADR}`),
      write("i2", "feito.txt"),
      reply({ content: "implementei" }),
      // CORRECT 1: insiste pelo shell e não muda nada
      sh("c1", `sed -i s/velho/novo/ ${ADR}`),
      reply({ content: "não consegui" }),
      write("c2", "outro.txt"),
      reply({ content: "x" }),
    ]);
    const { o, events } = await orch(dir, llm);
    const s = await o.run(TASK);

    expect(events.find((e) => e.kind === "task_needs_authority")).toMatchObject({ paths: [ADR] });
    expect(s.outcome).toBe("halted_needs_authority");
    expect(s.correctionLoops).toBe(1);
    expect(s.needsAuthority?.targets).toEqual([ADR]);
    const correctTurn = llm.mainCalls.find((m) => JSON.stringify(m).includes("Correction steps"));
    const text = JSON.stringify(correctTurn ?? []);
    expect(text).toContain("## Already tried and blocked");
    expect(text).toContain(`run_command ${ADR}`);
    expect(readFileSync(join(dir, ADR), "utf8")).toBe("# ADR-0001\nvelho\n");
  },
  30_000,
);

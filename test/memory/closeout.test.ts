import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type MemoryClient,
  type MemoryHandoff,
  type MemoryHandoffRow,
  type MemoryObservation,
  sessionUuid,
} from "../../src/memory/client.ts";
import { MemoryExporter, readSessionRecords } from "../../src/memory/exporter.ts";

// SPEC-0013 Q49 (ADR-0022, requisito do operador de 2026-10-05): o fim da run fecha a sessão do
// ai-memory, a run concluída aceita o próprio handoff (halted_* o deixa aberto), fica um registro
// pequeno da sessão e nenhum caminho automático apaga memória.

class RecordingClient implements MemoryClient {
  readonly calls: string[] = [];
  readonly observations: MemoryObservation[] = [];
  readonly claimed: string[] = [];
  readonly pages: { path: string; body: string; tags: string[]; pinned: boolean }[] = [];
  handoffs: MemoryHandoffRow[] = [];
  /** O servidor processa o session-end em fila: o handoff só aparece depois de N listagens. */
  handoffAfterLists = 0;
  fail: Set<string> = new Set();
  private lists = 0;

  async observe(observation: MemoryObservation): Promise<void> {
    this.calls.push(`observe:${observation.kind}`);
    if (this.fail.has("observe")) throw new Error("observe caiu");
    this.observations.push(observation);
  }
  async search() {
    this.calls.push("search");
    return [];
  }
  async handoffCreate() {
    this.calls.push("handoffCreate");
    return { id: "novo" };
  }
  async handoffClaim(args: { project: string; id?: string }): Promise<MemoryHandoff | null> {
    this.calls.push("handoffClaim");
    if (this.fail.has("handoffClaim")) throw new Error("accept caiu");
    if (args.id) this.claimed.push(args.id);
    return null;
  }
  async handoffList(): Promise<MemoryHandoffRow[]> {
    this.calls.push("handoffList");
    if (this.fail.has("handoffList")) throw new Error("list caiu");
    this.lists += 1;
    return this.lists > this.handoffAfterLists ? this.handoffs : [];
  }
  async writePage(args: { path: string; body: string; tags: string[]; pinned: boolean }) {
    this.calls.push("writePage");
    if (this.fail.has("writePage")) throw new Error("write caiu");
    this.pages.push(args);
  }
  async forgetSweep() {
    this.calls.push("forgetSweep");
    return {};
  }
}

function setup(opts: { profile?: "default" | "lean"; records?: boolean } = {}) {
  const client = new RecordingClient();
  const dir = mkdtempSync(join(tmpdir(), "hx-q49-"));
  const recordsPath = join(dir, "memory-sessions.jsonl");
  const exporter = new MemoryExporter(client, {
    project: "hx",
    captureToolIo: false,
    excludeKinds: [],
    ...(opts.profile ? { profile: opts.profile } : {}),
    ...(opts.records === false ? {} : { recordsPath }),
    closeRetry: { attempts: 4, delayMs: 1 },
  });
  const failures: [string, Record<string, unknown>][] = [];
  exporter.onFailure((kind, fields) => failures.push([kind, fields]));
  return { client, exporter, recordsPath, failures };
}

/** Uma run com início, escrita de arquivo e fim no desfecho dado. */
function playRun(exporter: MemoryExporter, runId: string, outcome: string): void {
  exporter.subscriber({
    kind: "run_start",
    runId,
    ts: 100,
    task: "Corrigir o parser de TOML\n\ncom detalhes que não vão ao ai-memory",
  });
  exporter.subscriber({
    kind: "tool_call",
    runId,
    tool: "write_file",
    args: '{"path":"src/config/index.ts","content":"x"}',
    result: "ok",
  });
  exporter.subscriber({
    kind: "tool_call",
    runId,
    tool: "edit_file",
    args: '{"path":"test/config.test.ts","old":"a","new":"b"}',
    result: "ok",
  });
  exporter.subscriber({
    kind: "run_end",
    runId,
    ts: 160,
    outcome,
    phase: "DONE",
    spend: { usdEquivalent: 0.42, inputTokens: 10 },
    runDir: `/proj/.ai/runs/${runId}`,
  });
}

function ownHandoff(runId: string): MemoryHandoffRow {
  return { id: `h-${runId}`, fromSessionId: sessionUuid(runId), state: "open" };
}

test("Q49.1 a run concluída emite o fim de sessão exatamente uma vez", async () => {
  const { client, exporter } = setup();
  playRun(exporter, "r1", "completed");
  await exporter.waitForPending();
  expect(client.observations.filter((o) => o.kind === "run_end").length).toBe(1);
});

test("Q49.2 a run concluída aceita o handoff da própria sessão, mesmo que ele chegue atrasado", async () => {
  const { client, exporter } = setup();
  client.handoffs = [
    { id: "h-alheio", fromSessionId: sessionUuid("outra-run"), state: "open" },
    ownHandoff("r1"),
  ];
  client.handoffAfterLists = 2;
  playRun(exporter, "r1", "completed");
  await exporter.waitForPending();
  expect(client.claimed).toEqual(["h-r1"]);
});

test("Q49.2 completed_unreviewed também conclui e fecha o handoff", async () => {
  const { client, exporter } = setup();
  client.handoffs = [ownHandoff("r1")];
  playRun(exporter, "r1", "completed_unreviewed");
  await exporter.waitForPending();
  expect(client.claimed).toEqual(["h-r1"]);
});

test("Q49.2 halted_* e failed_* deixam o handoff aberto de propósito (trabalho pendente)", async () => {
  for (const outcome of ["halted_no_progress", "halted_max_corrections", "failed_exception"]) {
    const { client, exporter } = setup();
    client.handoffs = [ownHandoff("r1")];
    playRun(exporter, "r1", outcome);
    await exporter.waitForPending();
    expect(client.calls).not.toContain("handoffClaim");
    expect(client.calls).not.toContain("handoffList");
  }
});

test("Q49.2 sem handoff da sessão, nada é aceito (nunca o de outra sessão)", async () => {
  const { client, exporter } = setup();
  client.handoffs = [{ id: "h-alheio", fromSessionId: sessionUuid("outra"), state: "open" }];
  playRun(exporter, "r1", "completed");
  await exporter.waitForPending();
  expect(client.calls).not.toContain("handoffClaim");
});

test("Q49.3 perfil lean não exporta tool_call; o perfil padrão continua exportando", async () => {
  const lean = setup({ profile: "lean" });
  playRun(lean.exporter, "r1", "completed");
  await lean.exporter.waitForPending();
  expect(lean.client.observations.map((o) => o.kind)).toEqual(["run_start", "run_end"]);

  const padrao = setup();
  playRun(padrao.exporter, "r1", "completed");
  await padrao.exporter.waitForPending();
  expect(padrao.client.observations.map((o) => o.kind)).toEqual([
    "run_start",
    "tool_call",
    "tool_call",
    "run_end",
  ]);
});

test("Q49.4 falha do ai-memory em cada passo do fechamento vira memory_export_failed e não propaga", async () => {
  for (const step of ["observe", "handoffList", "handoffClaim", "writePage"]) {
    const { client, exporter, failures, recordsPath } = setup();
    client.handoffs = [ownHandoff("r1")];
    client.fail.add(step);
    playRun(exporter, "r1", "completed");
    await exporter.waitForPending();
    expect(failures.length).toBe(1);
    expect(failures[0]?.[0]).toBe("memory_export_failed");
    // O registro local existe mesmo com o ai-memory fora (nunca rastro zero).
    expect(readSessionRecords(recordsPath).length).toBe(1);
  }
});

test("Q49.8 o fechamento deixa um registro pequeno da sessão, local e no ai-memory", async () => {
  const { client, exporter, recordsPath } = setup();
  client.handoffs = [ownHandoff("r1")];
  playRun(exporter, "r1", "completed");
  await exporter.waitForPending();

  const [local] = readSessionRecords(recordsPath);
  expect(local).toEqual({
    runId: "r1",
    session: sessionUuid("r1"),
    project: "hx",
    title: "Corrigir o parser de TOML",
    outcome: "completed",
    startedAt: new Date(100_000).toISOString(),
    endedAt: new Date(160_000).toISOString(),
    costUsd: 0.42,
    files: ["src/config/index.ts", "test/config.test.ts"],
    report: "/proj/.ai/runs/r1/report.json",
    handoff: "h-r1",
  });

  // Página fixada (o decaimento não a remove) e sem o título livre da tarefa (M2).
  expect(client.pages.length).toBe(1);
  const page = client.pages[0];
  expect(page?.path).toBe("hx-sessions/r1.md");
  expect(page?.pinned).toBe(true);
  expect(page?.tags).toContain("hx-session");
  expect(page?.body).toContain("completed");
  expect(page?.body).toContain("src/config/index.ts");
  expect(page?.body).toContain(sessionUuid("r1"));
  expect(page?.body).not.toContain("parser de TOML");
});

test("Q49.8 a run interrompida também deixa registro, sem handoff aceito", async () => {
  const { exporter, recordsPath } = setup();
  playRun(exporter, "r1", "halted_user");
  await exporter.waitForPending();
  const [local] = readSessionRecords(recordsPath);
  expect(local?.outcome).toBe("halted_user");
  expect(local?.handoff).toBeNull();
});

test("Q49.8 registros acumulam: uma linha por run, nunca reescritos", async () => {
  const { exporter, recordsPath } = setup();
  playRun(exporter, "r1", "completed");
  playRun(exporter, "r2", "halted_user");
  await exporter.waitForPending();
  const lines = readFileSync(recordsPath, "utf8").trim().split("\n");
  expect(lines.length).toBe(2);
  expect(
    readSessionRecords(recordsPath)
      .map((r) => r.runId)
      .sort(),
  ).toEqual(["r1", "r2"]);
});

test("Q49.9 a run e o fechamento nunca chamam caminho que apaga memória", async () => {
  for (const outcome of ["completed", "halted_user"]) {
    for (const profile of ["default", "lean"] as const) {
      const { client, exporter } = setup({ profile });
      client.handoffs = [ownHandoff("r1")];
      playRun(exporter, "r1", outcome);
      await exporter.waitForPending();
      expect(client.calls).not.toContain("forgetSweep");
    }
  }
});

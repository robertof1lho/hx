// ADR-0040: retrato da sessão do Claude Code (statusline/hooks) e a ligação run ↔ sessão.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../../src/kernel/events.ts";
import { RunControl } from "../../src/mcp/control.ts";
import {
  CC_SESSION_FILE,
  SERIES_MAX,
  attachCcSession,
  findRunRef,
  isRunStartingTool,
  readCcSessionBlock,
  readSnapshot,
  recordHook,
  recordStatusline,
} from "../../src/observability/cc-session.ts";
import { readRunIndex, runIndexPath } from "../../src/observability/run-index.ts";
import { inspectRun } from "../../src/observability/run-inspect.ts";

import { statusJson } from "./cc-fixtures.ts";

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), p));

/** Projeto com um run (pasta .ai/runs/<id>) e eventos opcionais. */
function projectWithRun(runId: string, ended = false): { project: string; runDir: string } {
  const project = tmp("hx-cc-proj-");
  mkdirSync(join(project, ".git"));
  const runDir = join(project, ".ai", "runs", runId);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    join(runDir, "events.jsonl"),
    `${JSON.stringify({ seq: 1, ts: Date.now() / 1000, kind: "agentic_run_start", task: "t" })}\n`,
  );
  if (ended) writeFileSync(join(runDir, "report.json"), JSON.stringify({ outcome: "completed" }));
  return { project, runDir };
}

describe("retrato da statusline (C1)", () => {
  test("normaliza os campos, guarda só escalares curtos e marca primeira/última vez", () => {
    const home = tmp("hx-cc-home-");
    const t0 = new Date("2026-10-08T10:00:00Z");
    recordStatusline(home, statusJson(), t0);
    const t1 = new Date("2026-10-08T10:00:05Z");
    recordStatusline(home, statusJson({ cost: { total_cost_usd: 2 } }), t1);
    const s = readSnapshot(home, "sess-1");
    expect(s).not.toBeNull();
    if (!s) return;
    expect(s.sessionName).toBe("refatora o login");
    expect(s.model).toEqual({ id: "claude-opus-4-1", displayName: "Opus" });
    expect(s.effort).toBe("high");
    expect(s.thinking).toBe(true);
    expect(s.permissionMode).toBe("auto");
    expect(s.projectDir).toBe("/p/app");
    expect(s.version).toBe("2.1.0");
    expect(s.cost.totalUsd).toBe(2);
    expect(s.tokens.cacheRead).toBe(900);
    expect(s.firstSeenAt).toBe(t0.toISOString());
    expect(s.lastSeenAt).toBe(t1.toISOString());
    expect(s.promptCache).toEqual({ hit_rate: 0.9 }); // texto longo fica de fora
    expect(s.rateLimits).toEqual({
      five_hour: { used_percentage: 30, resets_at: "2026-10-08T12:00:00Z" },
    });
    expect(s.series.map((p) => p.usd)).toEqual([1.5, 2]);
  });

  test("série só cresce quando custo ou tokens mudam, e tem teto", () => {
    const home = tmp("hx-cc-home-");
    recordStatusline(home, statusJson());
    recordStatusline(home, statusJson());
    expect(readSnapshot(home, "sess-1")?.series.length).toBe(1);
    for (let i = 0; i < SERIES_MAX + 20; i++)
      recordStatusline(home, statusJson({ cost: { total_cost_usd: i } }));
    const s = readSnapshot(home, "sess-1");
    expect(s?.series.length).toBe(SERIES_MAX);
    expect(s?.series.at(-1)?.usd).toBe(SERIES_MAX + 19);
  });

  test("session_id inválido não grava nada (sem path traversal)", () => {
    const home = tmp("hx-cc-home-");
    expect(recordStatusline(home, statusJson({ session_id: "../x" }))).toBeNull();
    expect(existsSync(join(home, "cc-sessions"))).toBe(false);
  });
});

describe("hooks (C2)", () => {
  test("ferramentas que começam run", () => {
    expect(isRunStartingTool("mcp__hx__hx_start")).toBe(true);
    expect(isRunStartingTool("mcp__hx__hx__implement")).toBe(true);
    expect(isRunStartingTool("mcp__hx__hx_status")).toBe(false);
    expect(isRunStartingTool("Bash")).toBe(false);
  });

  test("acha o run no resultado do MCP em qualquer forma", () => {
    const body = {
      ok: true,
      runId: "20261008T100000-abc123",
      runDir: "/p/.ai/runs/20261008T100000-abc123",
    };
    expect(findRunRef({ content: [{ type: "text", text: JSON.stringify(body) }] })?.runId).toBe(
      "20261008T100000-abc123",
    );
    expect(findRunRef([{ type: "text", text: JSON.stringify(body) }])?.runDir).toBe(body.runDir);
    expect(findRunRef(JSON.stringify(body))?.runId).toBe(body.runId);
    expect(findRunRef({ outcome: "completed", runDir: "/p/.ai/runs/r-9" })?.runId).toBe("r-9");
    expect(findRunRef({ ok: false, error: "x" })).toBeNull();
  });

  test("PostToolUse de hx_start liga o run: cc-session.json e linha cc_session no índice", () => {
    const home = tmp("hx-cc-home-");
    const runId = "20261008T100000-abc123";
    const { project, runDir } = projectWithRun(runId);
    recordStatusline(home, statusJson());
    const out = recordHook(
      home,
      {
        session_id: "sess-1",
        hook_event_name: "PostToolUse",
        tool_name: "mcp__hx__hx_start",
        tool_use_id: "toolu_01",
        tool_input: { project_dir: project, task: "SEGREDO da tarefa" },
        tool_response: [{ type: "text", text: JSON.stringify({ ok: true, runId, runDir }) }],
      },
      new Date("2026-10-08T10:01:00Z"),
    );
    expect(out).toEqual({ action: "linked", runId, runDir });
    const link = JSON.parse(readFileSync(join(runDir, CC_SESSION_FILE), "utf8"));
    expect(link).toMatchObject({
      sessionId: "sess-1",
      toolUseId: "toolu_01",
      linkedAt: "2026-10-08T10:01:00.000Z",
      atLink: { costUsd: 1.5, model: "claude-opus-4-1", effort: "high" },
    });
    expect(JSON.stringify(link)).not.toContain("SEGREDO");
    const lines = readFileSync(runIndexPath(home), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.at(-1)).toMatchObject({ event: "cc_session", runId, sessionId: "sess-1" });
  });

  test("sem runDir no resultado, usa project_dir da entrada", () => {
    const home = tmp("hx-cc-home-");
    const runId = "20261008T100000-def456";
    const { project, runDir } = projectWithRun(runId);
    const out = recordHook(home, {
      session_id: "sess-2",
      hook_event_name: "PostToolUse",
      tool_name: "mcp__hx__hx_start",
      tool_input: { project_dir: project },
      tool_response: { runId },
    });
    expect(out.runDir).toBe(runDir);
  });

  test("ferramenta que não começa run e resultado com erro são ignorados", () => {
    const home = tmp("hx-cc-home-");
    expect(
      recordHook(home, {
        session_id: "s",
        hook_event_name: "PostToolUse",
        tool_name: "mcp__hx__hx_status",
        tool_response: { runId: "x" },
      }).action,
    ).toBe("ignored");
    expect(
      recordHook(home, {
        session_id: "s",
        hook_event_name: "PostToolUse",
        tool_name: "mcp__hx__hx_start",
        tool_response: { ok: false, error: "não é git" },
      }).action,
    ).toBe("ignored");
  });

  test("SessionStart e SessionEnd atualizam o retrato", () => {
    const home = tmp("hx-cc-home-");
    recordHook(
      home,
      {
        session_id: "sess-3",
        hook_event_name: "SessionStart",
        model: "claude-sonnet-4-5",
        effort: { level: "medium" },
        permission_mode: "default",
        cwd: "/p",
      },
      new Date("2026-10-08T09:00:00Z"),
    );
    recordHook(
      home,
      { session_id: "sess-3", hook_event_name: "SessionEnd", reason: "logout" },
      new Date("2026-10-08T11:00:00Z"),
    );
    const s = readSnapshot(home, "sess-3");
    expect(s).toMatchObject({
      startedAt: "2026-10-08T09:00:00.000Z",
      endedAt: "2026-10-08T11:00:00.000Z",
      endReason: "logout",
      effort: "medium",
      permissionMode: "default",
    });
    expect(s?.model.id).toBe("claude-sonnet-4-5");
  });
});

describe("bloco ccSession no run (C4)", () => {
  function linked(): { home: string; project: string; runDir: string; runId: string } {
    const home = tmp("hx-cc-home-");
    const runId = "20261008T100000-aaa111";
    const { project, runDir } = projectWithRun(runId);
    recordStatusline(home, statusJson(), new Date("2026-10-08T10:00:00Z"));
    recordHook(home, {
      session_id: "sess-1",
      hook_event_name: "PostToolUse",
      tool_name: "mcp__hx__hx_start",
      tool_response: { ok: true, runId, runDir },
    });
    return { home, project, runDir, runId };
  }

  test("run rodando: atEnd é o retrato atual (live) e o delta é o custo do CC desde a ligação", () => {
    const { home, runDir } = linked();
    recordStatusline(
      home,
      statusJson({ cost: { total_cost_usd: 2.25, total_duration_ms: 90_000 } }),
    );
    const b = readCcSessionBlock(runDir, home);
    expect(b).toMatchObject({
      sessionId: "sess-1",
      live: true,
      deltaUsd: 0.75,
      deltaDurationMs: 30_000,
    });
    expect(b?.atLink?.costUsd).toBe(1.5);
    expect(b?.sessionName).toBe("refatora o login");
  });

  test("o fim do run grava o retrato daquele momento; gasto depois não entra", () => {
    const { home, runDir, runId } = linked();
    recordStatusline(home, statusJson({ cost: { total_cost_usd: 3 } }));
    const log = new EventLog(runDir, { echo: false });
    attachCcSession(log, { home });
    log.emit("agentic_run_end", { runId, outcome: "completed" });
    writeFileSync(join(runDir, "report.json"), JSON.stringify({ outcome: "completed" }));
    recordStatusline(home, statusJson({ cost: { total_cost_usd: 9 } }));
    const b = readCcSessionBlock(runDir, home);
    expect(b).toMatchObject({ live: false, deltaUsd: 1.5 });
    expect(b?.atEnd?.costUsd).toBe(3);
    expect(b?.sessionCostUsd).toBe(9);
  });

  test("sem retrato nem ligação: nada, e nunca lança", () => {
    const { runDir } = projectWithRun("r-sem");
    expect(readCcSessionBlock(runDir, tmp("hx-cc-home-"))).toBeNull();
    writeFileSync(join(runDir, CC_SESSION_FILE), "{quebrado");
    expect(readCcSessionBlock(runDir, tmp("hx-cc-home-"))).toBeNull();
  });

  test("hx_status, hx_report e hx_inspect trazem o bloco; o índice traz ccSessionId", () => {
    const { home, project, runDir, runId } = linked();
    writeFileSync(
      join(runDir, "report.json"),
      JSON.stringify({ outcome: "completed", spend: { usd: 0.1 } }),
    );
    const control = new RunControl({ admin: { home } });
    const ref = { run_id: runId, project_dir: project };
    expect(control.status(ref).ccSession?.sessionId).toBe("sess-1");
    const rep = control.report(ref);
    expect(rep.ccSession?.atLink?.costUsd).toBe(1.5);
    expect(control.inspect(ref).ccSession?.sessionId).toBe("sess-1");
    expect(inspectRun(runDir).ccSession).toBeUndefined();
    // o índice só tem a linha cc_session (sem start): readRunIndex ignora o run sem início
    expect(readRunIndex(home).find((r) => r.runId === runId)).toBeUndefined();
  });
});

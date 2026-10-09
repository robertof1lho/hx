// Fixtures do ADR-0040 do hx: HX_HOME com retrato de sessão do Claude Code e um run ligado.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), p));

export interface CcFixture {
  home: string;
  proj: string;
  runDir: string;
  runId: string;
}

export function snapshot(id: string, usd: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    sessionId: id,
    sessionName: "refatora o login",
    transcriptPath: "/home/u/.claude/projects/x/s.jsonl",
    cwd: "/p",
    projectDir: "/p",
    version: "2.1.0",
    model: { id: "claude-opus-4-1", displayName: "Opus" },
    effort: "high",
    thinking: true,
    permissionMode: "auto",
    cost: { totalUsd: usd, totalDurationMs: 600_000, totalApiDurationMs: 120_000, linesAdded: 40, linesRemoved: 3 },
    tokens: { totalInput: 50_000, totalOutput: 4000, currentInput: 1, currentOutput: 1, cacheRead: 30_000, cacheCreation: 500, contextWindowSize: 200000, usedPercentage: 25 },
    promptCache: null,
    rateLimits: null,
    firstSeenAt: "2026-10-08T09:00:00.000Z",
    lastSeenAt: "2026-10-08T10:30:00.000Z",
    updatedAt: "2026-10-08T10:30:00.000Z",
    startedAt: "2026-10-08T09:00:00.000Z",
    endedAt: null,
    endReason: null,
    series: [
      { t: "2026-10-08T09:30:00.000Z", usd: 1, inTokens: 1, outTokens: 1, durationMs: 1, apiDurationMs: 1 },
      { t: "2026-10-08T10:30:00.000Z", usd, inTokens: 2, outTokens: 2, durationMs: 2, apiDurationMs: 2 },
    ],
    ...over,
  };
}

/** HX_HOME com o retrato `sess-1`, um projeto com um run ligado a ele (report com spend). */
export function ccFixture(): CcFixture {
  const home = tmp("obs-cc-home-");
  const proj = tmp("obs-cc-proj-");
  const runId = "20261008T093000-abc123";
  const runDir = join(proj, ".ai", "runs", runId);
  mkdirSync(runDir, { recursive: true });
  mkdirSync(join(home, "cc-sessions"), { recursive: true });
  mkdirSync(join(home, "runs"), { recursive: true });
  writeFileSync(join(home, "cc-sessions", "sess-1.json"), JSON.stringify(snapshot("sess-1", 2.5)));
  writeFileSync(
    join(runDir, "events.jsonl"),
    [
      { seq: 1, ts: Date.parse("2026-10-08T09:30:00Z") / 1000, kind: "agentic_run_start", task: "SEGREDO da tarefa" },
      { seq: 2, ts: Date.parse("2026-10-08T09:40:00Z") / 1000, kind: "agentic_run_end", outcome: "completed" },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n") + "\n",
  );
  writeFileSync(join(runDir, "report.json"), JSON.stringify({ outcome: "completed", spend: { usdEquivalent: 0.75, tokens: 1000 } }));
  writeFileSync(
    join(runDir, "cc-session.json"),
    JSON.stringify({
      v: 1,
      sessionId: "sess-1",
      toolUseId: "toolu_1",
      toolName: "mcp__hx__hx_start",
      linkedAt: "2026-10-08T09:30:00.000Z",
      atLink: { at: "2026-10-08T09:30:00.000Z", costUsd: 1, durationMs: 1, apiDurationMs: 1, inTokens: 1, outTokens: 1, model: "claude-opus-4-1", effort: "high" },
      atEnd: { at: "2026-10-08T09:40:00.000Z", costUsd: 1.4, durationMs: 61, apiDurationMs: 1, inTokens: 1, outTokens: 1, model: "claude-opus-4-1", effort: "high" },
    }),
  );
  const lines = [
    { v: 1, event: "start", runId, projectRoot: proj, runDir, mode: "agentic", task: "x", startedAt: "2026-10-08T09:30:00Z" },
    { v: 1, event: "cc_session", runId, runDir, sessionId: "sess-1", toolUseId: "toolu_1", linkedAt: "2026-10-08T09:30:00.000Z" },
    { v: 1, event: "end", runId, outcome: "completed", endedAt: "2026-10-08T09:40:00Z" },
  ];
  writeFileSync(join(home, "runs", "index.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return { home, proj, runDir, runId };
}


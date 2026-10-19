// ADR-0045 (emenda à ADR-0040): a statusline do usuário só muda com consentimento; o original fica
// guardado e continua aparecendo; o hx acrescenta uma linha por run ativo do projeto da sessão.
import { expect, test } from "bun:test";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  installUserStatusline,
  projectBase,
  removeUserStatusline,
  runLines,
} from "../../src/cli-commands/cc-user-statusline.ts";
import { ccStatusline } from "../../src/cli-commands/cc.ts";

function home(): { hxHome: string; settings: string } {
  const dir = mkdtempSync(join(tmpdir(), "hx-usl-"));
  mkdirSync(join(dir, ".claude"), { recursive: true });
  return { hxHome: join(dir, ".hx"), settings: join(dir, ".claude", "settings.json") };
}

test("instalar e remover devolve exatamente o statusLine original", () => {
  const h = home();
  const original = { type: "command", command: "~/sl.sh", padding: 0, refreshInterval: 7 };
  writeFileSync(h.settings, JSON.stringify({ theme: "dark", statusLine: original }));
  expect(installUserStatusline(h.settings, h.hxHome, "hx cc statusline").status).toBe("installed");
  const during = JSON.parse(readFileSync(h.settings, "utf8"));
  expect(during.statusLine).toEqual({
    type: "command",
    command: "hx cc statusline",
    padding: 0,
    refreshInterval: 7,
  });
  expect(installUserStatusline(h.settings, h.hxHome, "hx cc statusline").status).toBe("unchanged");
  expect(removeUserStatusline(h.settings, h.hxHome).status).toBe("removed");
  expect(JSON.parse(readFileSync(h.settings, "utf8"))).toEqual({
    theme: "dark",
    statusLine: original,
  });
});

test("sem statusline antes: remover tira a do hx", () => {
  const h = home();
  installUserStatusline(h.settings, h.hxHome, "hx cc statusline");
  removeUserStatusline(h.settings, h.hxHome);
  expect(JSON.parse(readFileSync(h.settings, "utf8")).statusLine).toBeUndefined();
});

test("settings que não é JSON: não mexe", () => {
  const h = home();
  writeFileSync(h.settings, "{ quebrado");
  expect(installUserStatusline(h.settings, h.hxHome, "hx cc statusline").status).toBe("invalid");
  expect(readFileSync(h.settings, "utf8")).toBe("{ quebrado");
});

test("worktree conta como o projeto", () => {
  expect(projectBase("/p/repo/.claude/worktrees/feat")).toBe("/p/repo");
  expect(projectBase("/p/repo/src")).toBe("/p/repo/src");
});

function run(
  hxHome: string,
  project: string,
  id: string,
  opts: { ended?: boolean; ageMin?: number } = {},
) {
  const runDir = join(project, ".ai", "runs", id);
  mkdirSync(runDir, { recursive: true });
  const events = join(runDir, "events.jsonl");
  const t0 = Date.parse("2026-10-19T12:00:00Z") / 1000;
  writeFileSync(
    events,
    [
      { ts: t0, kind: "run_start" },
      { ts: t0 + 1, kind: "agent_start", agent: "main" },
      { ts: t0 + 2, kind: "llm_call", agent: "main", usd: 0.25 },
      { ts: t0 + 3, kind: "llm_call", agent: "reviewer", usd: 0.5 },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n"),
  );
  writeFileSync(join(runDir, "state.json"), JSON.stringify({ phase: "VALIDATE" }));
  const last = new Date(Date.parse("2026-10-19T12:10:00Z") - (opts.ageMin ?? 0) * 60_000);
  utimesSync(events, last, last);
  mkdirSync(join(hxHome, "runs"), { recursive: true });
  const idx = join(hxHome, "runs", "index.jsonl");
  appendFileSync(
    idx,
    `${JSON.stringify({ v: 1, event: "start", runId: id, projectRoot: project, runDir, mode: "workflow", task: `tarefa ${id}`, startedAt: "2026-10-19T12:00:00.000Z" })}\n`,
  );
  if (opts.ended)
    appendFileSync(
      idx,
      `${JSON.stringify({ v: 1, event: "end", runId: id, endedAt: "x", outcome: "completed" })}\n`,
    );
}

test("linhas de runs: só os ativos do projeto, com fase, agente, custo e tempo", () => {
  const h = home();
  const project = mkdtempSync(join(tmpdir(), "hx-usl-proj-"));
  const other = mkdtempSync(join(tmpdir(), "hx-usl-outro-"));
  run(h.hxHome, project, "r-ativo");
  run(h.hxHome, project, "r-fim", { ended: true });
  run(h.hxHome, project, "r-morto", { ageMin: 30 });
  run(h.hxHome, other, "r-outro");
  run(h.hxHome, project, "r-parado", { ageMin: 5 });
  const now = new Date("2026-10-19T12:10:00Z");
  const lines = runLines(h.hxHome, join(project, ".claude", "worktrees", "x"), now);
  expect(lines).toHaveLength(2);
  expect(lines).toContain("hx ▶ tarefa r-ativo · VALIDATE (reviewer) · US$ 0.75 · 10m");
  expect(lines.find((l) => l.includes("r-parado"))).toContain("⏸ parado");
});

test("ccStatusline: sem consentimento, só a do usuário; com, a do usuário + runs", async () => {
  const h = home();
  const project = mkdtempSync(join(tmpdir(), "hx-usl-cc-"));
  run(h.hxHome, project, "r1");
  writeFileSync(h.settings, JSON.stringify({ statusLine: { type: "command", command: "minha" } }));
  const stdin = JSON.stringify({ workspace: { project_dir: project } });
  const runner = async (cmd: string) => (cmd === "minha" ? "linha do usuário\n" : null);
  const now = new Date("2026-10-19T12:10:00Z");
  const sem = await ccStatusline(stdin, {
    home: h.hxHome,
    userSettings: h.settings,
    run: runner,
    now,
  });
  expect(sem).toBe("linha do usuário\n");
  installUserStatusline(h.settings, h.hxHome, "hx cc statusline");
  const com = await ccStatusline(stdin, {
    home: h.hxHome,
    userSettings: h.settings,
    run: runner,
    now,
  });
  expect(com.split("\n")[0]).toBe("linha do usuário");
  expect(com).toContain("hx ▶ tarefa r1");
});

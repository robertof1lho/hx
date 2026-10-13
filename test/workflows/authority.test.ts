// Emenda ADR-0024 / SPEC-0013 (2026-10-13): o laço de correção lembra o que foi BLOCKED e para
// quando não há progresso possível sem autoridade.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventLog } from "../../src/kernel/events.ts";
import {
  HALTED_NEEDS_AUTHORITY,
  authorityStop,
  blockedSection,
  collectBlocked,
  recordRound,
  shortReason,
  taskProtectedPaths,
} from "../../src/workflows/authority.ts";
import { createRunState } from "../../src/workflows/runner.ts";

const ADR = "docs/adr/ADR-0008-x.md";
const BLOCK = `BLOCKED: '${ADR}' is a protected path (docs/adr/**). In auto mode only an agent with authority runs this, and this run has no manager to authorize it.`;
const hit = (tool = "edit_file", target = ADR) => ({ tool, target, reason: shortReason(BLOCK) });

const log = () => new EventLog(mkdtempSync(join(tmpdir(), "hx-auth-")), { echo: false });

test("shortReason: tira o prefixo BLOCKED e fica na 1ª frase", () => {
  expect(shortReason(BLOCK)).toBe(`'${ADR}' is a protected path (docs/adr/**)`);
});

test("collectBlocked: junta os tool_call_blocked da fase, sem repetir (ferramenta, alvo, motivo)", async () => {
  const l = log();
  const { result, blocked } = await collectBlocked(l, async () => {
    l.emit("tool_call_blocked", { agent: "main", tool: "edit_file", reason: BLOCK, target: ADR });
    l.emit("tool_call_blocked", {
      agent: "curator",
      tool: "edit_file",
      reason: BLOCK,
      target: ADR,
    });
    l.emit("tool_call_blocked", { agent: "main", tool: "write_file", reason: BLOCK, target: ADR });
    // sem `target` (evento antigo): o caminho entre aspas do motivo serve
    l.emit("tool_call_blocked", { agent: "main", tool: "write_file", reason: BLOCK });
    return 7;
  });
  expect(result).toBe(7);
  expect(blocked).toEqual([hit("edit_file"), hit("write_file")]);
  // depois da fase, nada mais é coletado
  l.emit("tool_call_blocked", { agent: "main", tool: "edit_file", reason: BLOCK, target: "x" });
  expect(blocked).toHaveLength(2);
});

test("blockedSection: vazia sem bloqueio; lista o que foi tentado e manda não repetir", () => {
  const st = createRunState("r", "IMPLEMENT");
  expect(blockedSection(st)).toBe("");
  recordRound(st, "IMPLEMENT", [hit()], true);
  const s = blockedSection(st);
  expect(s).toStartWith("## Already tried and blocked");
  expect(s).toContain(`edit_file ${ADR}`);
  expect(s).toContain("protected path");
  expect(s).toMatch(/do not repeat/i);
  expect(s).toMatch(/report/);
});

test("authorityStop: sem rodada de CORRECT (só IMPLEMENT) não para", () => {
  const st = createRunState("r", "IMPLEMENT");
  recordRound(st, "IMPLEMENT", [hit()], false);
  expect(authorityStop(st)).toBeNull();
});

test("authorityStop: CORRECT bloqueado que não mudou nada para e nomeia o alvo", () => {
  const st = createRunState("r", "IMPLEMENT");
  recordRound(st, "IMPLEMENT", [], true);
  recordRound(st, "CORRECT", [hit()], false);
  const stop = authorityStop(st);
  expect(stop?.targets).toEqual([ADR]);
  expect(stop?.why).toBe("unchanged");
  expect(stop?.reason).toContain(ADR);
});

test("authorityStop: CORRECT que mudou algo mas repetiu o mesmo bloqueio de uma rodada anterior para", () => {
  const st = createRunState("r", "IMPLEMENT");
  recordRound(st, "IMPLEMENT", [hit()], true);
  recordRound(st, "CORRECT", [hit()], true);
  expect(authorityStop(st)?.why).toBe("repeated");
});

test("authorityStop: CORRECT que mudou algo e bateu num bloqueio novo segue o laço", () => {
  const st = createRunState("r", "IMPLEMENT");
  recordRound(st, "IMPLEMENT", [], true);
  recordRound(st, "CORRECT", [hit()], true);
  expect(authorityStop(st)).toBeNull();
});

test("authorityStop: CORRECT sem bloqueio nunca para, mesmo sem mudança (o laço normal decide)", () => {
  const st = createRunState("r", "IMPLEMENT");
  recordRound(st, "IMPLEMENT", [hit()], true);
  recordRound(st, "CORRECT", [], false);
  expect(authorityStop(st)).toBeNull();
});

test("authorityStop: diff indisponível (changed null) só para pela repetição", () => {
  const st = createRunState("r", "IMPLEMENT");
  recordRound(st, "IMPLEMENT", [], null);
  recordRound(st, "CORRECT", [hit()], null);
  expect(authorityStop(st)).toBeNull();
  recordRound(st, "CORRECT", [hit()], null);
  expect(authorityStop(st)?.why).toBe("repeated");
});

test("o estado sobrevive ao JSON do state.json (hx resume)", () => {
  const st = createRunState("r", "IMPLEMENT");
  recordRound(st, "IMPLEMENT", [hit()], true);
  recordRound(st, "CORRECT", [hit()], false);
  const back = JSON.parse(JSON.stringify(st));
  expect(blockedSection(back)).toContain(ADR);
  expect(authorityStop(back)?.targets).toEqual([ADR]);
  expect(HALTED_NEEDS_AUTHORITY).toBe("halted_needs_authority");
});

test("taskProtectedPaths: caminhos protegidos citados na tarefa, sem repetir", () => {
  const task = [
    "Atualize `docs/adr/ADR-0008-…md` com a decisão nova.",
    "Ajuste .hx/config.toml e src/app.ts.",
    "Veja docs/adr/ para o histórico; docs/adr/ADR-0008-…md de novo.",
  ].join("\n");
  expect(taskProtectedPaths(task)).toEqual([
    "docs/adr/ADR-0008-…md",
    ".hx/config.toml",
    "docs/adr/",
  ]);
  expect(taskProtectedPaths("mude src/a.ts e docs/spec/SPEC-1.md")).toEqual([]);
});

import { expect, test } from "bun:test";
// paridade: reference/tests/test_session.py (fiação do open_session)
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { AgentSession, Channel } from "../../src/orchestrator/session.ts";

function projetoManager(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-os-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: gerente\ntools: read_file\n---\nvoce e o gerente\n",
  );
  writeFileSync(join(d, "config.toml"), '[models]\nmain = "fake/m"\n');
  return d;
}

test("openSession devolve AgentSession + Channel e emite session_open", async () => {
  const orch = await Orchestrator.create(await loadConfig(projetoManager()), { echo: false });
  const { session, channel } = orch.openSession();
  expect(session).toBeInstanceOf(AgentSession);
  expect(channel).toBeInstanceOf(Channel);
  const opened = channel
    .drain()
    .find((it) => it.kind === "event" && it.rec.kind === "session_open");
  expect(opened).toBeDefined();
});

test("openSession: eventos do EventLog chegam no Channel", async () => {
  const orch = await Orchestrator.create(await loadConfig(projetoManager()), { echo: false });
  const { channel } = orch.openSession();
  const seen: string[] = [];
  channel.subscribe((it) => {
    if (it.kind === "event") seen.push(String(it.rec.kind));
  });
  orch.log.emit("teste_evento", { x: 1 });
  expect(seen).toContain("teste_evento");
});

test("openSession sem manager.md → erro claro", async () => {
  const d = mkdtempSync(join(tmpdir(), "hx-os2-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(join(d, "config.toml"), '[models]\nmain = "m"\n');
  const orch = await Orchestrator.create(await loadConfig(d), { echo: false });
  expect(() => orch.openSession()).toThrow(/perfil 'manager' não encontrado/);
});

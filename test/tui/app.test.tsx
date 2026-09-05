import { expect, test } from "bun:test";
// paridade: reference/tests/test_tui_app.py
import { render } from "ink-testing-library";
import {
  AgentSession,
  type Cancel,
  Channel,
  type LoopLike,
  type Steering,
} from "../../src/orchestrator/session.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { App } from "../../src/tui/app.tsx";

const profile = (): AgentProfile => ({
  name: "manager",
  description: "d",
  model: null,
  tools: [],
  systemPrompt: "s",
  maxIterations: 5,
  runtime: "model",
  eagerSkills: [],
});

class FakeLoop implements LoopLike {
  messages = [];
  mutated = false;
  constructor(
    readonly cancel: Cancel,
    readonly steering: Steering,
    private onRun: () => void,
  ) {}
  async run() {
    this.onRun();
    return { ok: true, output: "ok", iterations: 1, reason: "completed" };
  }
}

function makeSession(onRun: () => void = () => {}) {
  const channel = new Channel();
  const s = new AgentSession({
    loopFactory: (cancel, _oc, steering) => new FakeLoop(cancel, steering, onRun),
    gates: [],
    projectRoot: process.cwd(),
    channel,
    profile: profile(),
    tools: new ToolRegistry(),
    systemPrompt: "s",
  });
  return { s, channel };
}

const tick = () => new Promise((r) => setTimeout(r, 20));

test("digitar texto e Enter chama session.send (loop roda)", async () => {
  let ran = 0;
  const { s, channel } = makeSession(() => {
    ran += 1;
  });
  const { stdin, lastFrame, unmount } = render(
    <App session={s} channel={channel} onExit={() => {}} />,
  );
  await tick();
  stdin.write("oi mundo");
  await tick();
  expect(lastFrame()).toContain("oi mundo");
  stdin.write("\r");
  await tick();
  expect(ran).toBe(1);
  unmount();
});

test("Ctrl+C com a sessão ocupada aborta o cancel (não sai)", async () => {
  const gate = { resolve: () => {} };
  const blocker = new Promise<void>((res) => {
    gate.resolve = res;
  });
  const channel = new Channel();
  const s = new AgentSession({
    loopFactory: (cancel, _oc, steering) => ({
      cancel,
      steering,
      messages: [],
      mutated: false,
      async run() {
        await blocker;
        return { ok: false, output: "", iterations: 1, reason: "interrupted" };
      },
    }),
    gates: [],
    projectRoot: process.cwd(),
    channel,
    profile: profile(),
    tools: new ToolRegistry(),
  });
  const { stdin, unmount } = render(<App session={s} channel={channel} onExit={() => {}} />);
  await tick();
  stdin.write("trabalho");
  stdin.write("\r");
  await tick();
  stdin.write("\x03"); // Ctrl+C
  await tick();
  expect(s.cancel.aborted).toBe(true);
  gate.resolve();
  await tick();
  unmount();
});

test("digitar com a sessão ocupada enfileira steering", async () => {
  const blocker = new Promise<void>(() => {});
  const channel = new Channel();
  const s = new AgentSession({
    loopFactory: (cancel, _oc, steering) => ({
      cancel,
      steering,
      messages: [],
      mutated: false,
      async run() {
        await blocker;
        return { ok: true, output: "", iterations: 1, reason: "completed" };
      },
    }),
    gates: [],
    projectRoot: process.cwd(),
    channel,
    profile: profile(),
    tools: new ToolRegistry(),
  });
  const { stdin, lastFrame, unmount } = render(
    <App session={s} channel={channel} onExit={() => {}} />,
  );
  await tick();
  stdin.write("primeiro");
  stdin.write("\r");
  await tick();
  stdin.write("segundo");
  stdin.write("\r");
  await tick();
  expect(s.steering.length).toBe(1);
  expect(lastFrame()).toContain("na fila: segundo");
  unmount();
});

test("evento do Channel aparece no frame via eventToLine", async () => {
  const { s, channel } = makeSession();
  const { lastFrame, unmount } = render(<App session={s} channel={channel} onExit={() => {}} />);
  await tick();
  channel.putEvent({ kind: "tool_call", tool: "read_file", args: "{}" });
  await tick();
  expect(lastFrame()).toContain("• Read arquivo");
  unmount();
});

test("seed dispara um send automático no mount", async () => {
  let ran = 0;
  const { s, channel } = makeSession(() => {
    ran += 1;
  });
  const { unmount } = render(
    <App session={s} channel={channel} seed="tarefa inicial" onExit={() => {}} />,
  );
  await tick();
  expect(ran).toBe(1);
  unmount();
});

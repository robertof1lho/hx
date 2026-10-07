import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render as inkRender } from "ink";
import { render } from "ink-testing-library";
import { loadConfig } from "../../src/config/index.ts";
import type { Orchestrator } from "../../src/orchestrator/machine.ts";
import { Channel, type SendResult, Steering } from "../../src/orchestrator/session.ts";
import { ControlCenter } from "../../src/tui/control-center.tsx";
import { withoutAnsi } from "../../src/tui/render.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 35));

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "hx-cc-"));
  mkdirSync(join(root, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(root, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: agente principal\n---\nvoce e o agente principal\n",
  );
  writeFileSync(
    join(root, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: gerente\n---\nvoce e o gerente\n",
  );
  writeFileSync(
    join(root, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n',
  );
  return root;
}

test("control center navega dashboard, métricas e ajuda sem mascote", async () => {
  const root = makeRoot();
  try {
    const cfg = await loadConfig(root);
    const { stdin, lastFrame, unmount } = render(
      <ControlCenter cfg={cfg} orch={{} as Orchestrator} onExit={() => {}} />,
    );
    await tick();
    expect(lastFrame()).toContain("meu-harness v");
    expect(lastFrame()).not.toContain("▐▛███▛█");
    expect(lastFrame()).not.toContain("▝▝ ▝▝");
    stdin.write("\u001B[B");
    await tick();
    stdin.write("\r");
    await tick();
    expect(lastFrame()).toContain("Metrics Dashboard");
    stdin.write("\u001B");
    await tick();
    stdin.write("?");
    await tick();
    expect(lastFrame()).toContain("Atalhos de teclado");
    unmount();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("dashboard mostra métricas de compactação, memória, tokenizer e cache do shim", async () => {
  const root = makeRoot();
  const previous = process.env.ANTHROPIC_BASE_URL;
  const server = Bun.serve({
    port: 0,
    fetch: () =>
      Response.json({
        requests: 2,
        estimatedTokensBefore: 10_000,
        estimatedTokensAfter: 4_000,
        estimatedTokensSaved: 6_000,
        lastEstimatedTokensBefore: 7_000,
        lastEstimatedTokensAfter: 3_500,
        lastEstimatedTokensSaved: 3_500,
        peakEstimatedTokensBefore: 8_000,
        lastModel: "gpt-5.5",
        toolOutputsElided: 3,
        messagesRemoved: 8,
        microcompactions: 1,
        fullcompactions: 1,
        memoryQueries: 2,
        memoryHits: 1,
        memoryTokensInjected: 120,
        exactTokenCounts: 1,
        tokenCountFallbacks: 1,
        cacheHits: 1,
        cacheReadTokens: 2_000,
        cacheWrites: 1,
        cacheWriteTokens: 500,
        cacheStrategies: {},
      }),
  });
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.port}`;
  try {
    const cfg = await loadConfig(root);
    const { stdin, lastFrame, unmount } = render(
      <ControlCenter cfg={cfg} orch={{} as Orchestrator} onExit={() => {}} />,
    );
    await tick();
    stdin.write("\u001B[B");
    await tick();
    stdin.write("\r");
    await tick();
    const frame = lastFrame() ?? "";
    expect(frame).toContain("última 7.000 → 3.500 · pico 8.000");
    expect(frame).toContain("memória 1/2");
    expect(frame).toContain("tokenizer real 1");
    expect(frame).toContain("cache 1 hit");
    expect(frame).toContain("2.000 lidos / 500 escritos");
    unmount();
  } finally {
    server.stop(true);
    if (previous === undefined) process.env.ANTHROPIC_BASE_URL = undefined;
    else process.env.ANTHROPIC_BASE_URL = previous;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Ctrl+C exige duas teclas e encerra na segunda dentro da janela", async () => {
  const root = makeRoot();
  try {
    const cfg = await loadConfig(root);
    let exits = 0;
    const { stdin, lastFrame, unmount } = render(
      <ControlCenter
        cfg={cfg}
        orch={{} as Orchestrator}
        onExit={() => {
          exits += 1;
        }}
      />,
    );
    await tick();
    stdin.write("\x03");
    await tick();
    expect(lastFrame()).toContain("Ctrl+C novamente para sair");
    expect(exits).toBe(0);
    stdin.write("\x03");
    await tick();
    expect(exits).toBe(1);
    unmount();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("seed dispara um send automático no mount (portado do App, débito #9)", async () => {
  const root = makeRoot();
  try {
    const cfg = await loadConfig(root);
    const channel = new Channel();
    const sent: string[] = [];
    const session = {
      send: async (text: string) => {
        sent.push(text);
        const r: SendResult = { outcome: "settled", gateSummary: null, text: "ok" };
        channel.putResult(r);
        return r;
      },
    };
    const orch = {
      runId: "sessao-seed",
      runDir: process.cwd(),
      openSession: () => ({ session, channel, unsubscribe: () => {} }),
      log: { emit: () => {} },
    } as unknown as Orchestrator;
    const { unmount } = render(
      <ControlCenter cfg={cfg} orch={orch} seed="tarefa inicial" onExit={() => {}} />,
    );
    await tick();
    await tick();
    expect(sent).toEqual(["tarefa inicial"]);
    unmount();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("texto no dashboard cria sessão e mostra o resultado emitido pelo runtime", async () => {
  const root = makeRoot();
  try {
    const cfg = await loadConfig(root);
    const channel = new Channel();
    const result: SendResult = { outcome: "settled", gateSummary: null, text: "tarefa concluída" };
    const session = {
      send: async () => {
        channel.putEvent({ kind: "agent_start", agent: "manager", model: "fake" });
        channel.putEvent({
          kind: "llm_call",
          agent: "manager",
          iteration: 1,
          model: "fake",
          inTokens: 10,
          outTokens: 5,
          usd: 0,
        });
        channel.putResult(result);
        return result;
      },
    };
    const orch = {
      runId: "sessao-teste",
      runDir: process.cwd(),
      openSession: () => ({ session, channel, unsubscribe: () => {} }),
      log: {
        emit: (kind: string, fields: Record<string, unknown>) =>
          channel.putEvent({ kind, ...fields }),
      },
    } as unknown as Orchestrator;
    const { stdin, lastFrame, unmount } = render(
      <ControlCenter cfg={cfg} orch={orch} onExit={() => {}} />,
    );
    await tick();
    stdin.write("criar sessao");
    stdin.write("\r");
    await tick();
    expect(lastFrame()).toContain("sessão: sessao-teste");
    expect(lastFrame()).toContain("tarefa concluída");
    expect(lastFrame()).toContain("199.990/200.000 restantes");
    unmount();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("stream usa Working e a resposta final completa pode ser rolada", async () => {
  const root = makeRoot();
  try {
    const cfg = await loadConfig(root);
    const channel = new Channel();
    let finish: ((result: SendResult) => void) | undefined;
    const session = {
      send: () =>
        new Promise<SendResult>((resolve) => {
          finish = (result) => {
            channel.putResult(result);
            resolve(result);
          };
        }),
    };
    const orch = {
      runId: "sessao-stream",
      runDir: process.cwd(),
      openSession: () => ({ session, channel, unsubscribe: () => {} }),
      log: {
        emit: (kind: string, fields: Record<string, unknown>) =>
          channel.putEvent({ kind, ...fields }),
      },
    } as unknown as Orchestrator;
    const { stdin, lastFrame, unmount } = render(
      <ControlCenter cfg={cfg} orch={orch} onExit={() => {}} />,
    );
    await tick();
    stdin.write("responda por linhas");
    stdin.write("\r");
    await tick();
    channel.putChunk("fragmento parcial que não deve aparecer");
    await tick();
    expect(lastFrame()).toContain("Working…");
    expect(lastFrame()).not.toContain("fragmento parcial");

    const complete = Array.from({ length: 12 }, (_, index) => `linha completa ${index + 1}`).join(
      "\n",
    );
    finish?.({ outcome: "settled", gateSummary: null, text: complete });
    await tick();
    expect(lastFrame()).not.toContain("Working…");
    expect(lastFrame()).toContain("linha completa 12");
    expect(lastFrame()).toContain("PgUp/PgDn");
    for (let index = 0; index < 4; index += 1) {
      stdin.write("\u001B[5~");
      await tick();
    }
    expect(lastFrame()).toContain("linha completa 1");
    unmount();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("rejeição 429 não derruba a TUI e mostra indisponibilidade de créditos", async () => {
  const root = makeRoot();
  try {
    const cfg = await loadConfig(root);
    const channel = new Channel();
    const session = {
      send: async () => {
        throw new Error(
          'HTTP 429: {"code":"model_cooldown","model":"claude-haiku","reset_time":"24m2s"}',
        );
      },
    };
    const orch = {
      runId: "sessao-cooldown",
      runDir: process.cwd(),
      openSession: () => ({ session, channel, unsubscribe: () => {} }),
      log: {
        emit: (kind: string, fields: Record<string, unknown>) =>
          channel.putEvent({ kind, ...fields }),
      },
    } as unknown as Orchestrator;
    const { stdin, lastFrame, unmount } = render(
      <ControlCenter cfg={cfg} orch={orch} onExit={() => {}} />,
    );
    await tick();
    stdin.write("teste de cota");
    stdin.write("\r");
    await tick();
    expect(lastFrame()).toContain("⚠ Sem créditos disponíveis para claude-haiku");
    expect(lastFrame()).toContain("Tente novamente em 24m2s");
    expect(lastFrame()).not.toContain("at complete (");
    unmount();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("/model troca o modelo da sessão sem enviar comando ao LLM", async () => {
  const root = makeRoot();
  try {
    const cfg = await loadConfig(root);
    const channel = new Channel();
    let sent = 0;
    let selectedModel = "modelo-inicial";
    const session = {
      model: selectedModel,
      setModel: (model: string) => {
        selectedModel = model;
        session.model = model;
      },
      send: async () => {
        sent += 1;
        return { outcome: "settled", gateSummary: null, text: "ok" } satisfies SendResult;
      },
    };
    const orch = {
      runId: "sessao-modelo",
      runDir: process.cwd(),
      openSession: () => ({ session, channel, unsubscribe: () => {} }),
      log: {
        emit: (kind: string, fields: Record<string, unknown>) =>
          channel.putEvent({ kind, ...fields }),
      },
    } as unknown as Orchestrator;
    const { stdin, lastFrame, unmount } = render(
      <ControlCenter cfg={cfg} orch={orch} onExit={() => {}} />,
    );
    await tick();
    stdin.write("abrir sessao");
    stdin.write("\r");
    await tick();
    stdin.write("/model claude-sonnet-4-5");
    stdin.write("\r");
    await tick();
    expect(selectedModel).toBe("claude-sonnet-4-5");
    expect(sent).toBe(1);
    expect(lastFrame()).toContain("Modelo alterado para claude-sonnet-4-5");
    expect(lastFrame()).toContain("model: claude-sonnet-4-5");
    unmount();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Ctrl+X duas vezes confirma a exclusão da sessão selecionada", async () => {
  const root = mkdtempSync(join(tmpdir(), "hx-delete-"));
  const runDir = join(root, ".ai", "runs", "user-run");
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    join(runDir, "events.jsonl"),
    `${JSON.stringify({ kind: "run_start", task: "sessão descartável", ts: Date.now() / 1000 })}\n`,
  );
  try {
    const cfg = await loadConfig(root);
    const { stdin, lastFrame, unmount } = render(
      <ControlCenter cfg={cfg} orch={{} as Orchestrator} onExit={() => {}} />,
    );
    await tick();
    stdin.write("\u001B[A");
    await tick();
    stdin.write("\x18");
    await tick();
    expect(lastFrame()).toContain("ctrl+x again");
    expect(existsSync(runDir)).toBe(true);
    stdin.write("\x18");
    await tick();
    expect(existsSync(runDir)).toBe(false);
    unmount();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("setas retornam da lista ao compositor fixado no rodapé", async () => {
  const root = mkdtempSync(join(tmpdir(), "hx-focus-"));
  const runDir = join(root, ".ai", "runs", "user-run");
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    join(runDir, "events.jsonl"),
    `${JSON.stringify({ kind: "run_start", task: "sessão visível", ts: Date.now() / 1000 })}\n`,
  );
  try {
    const cfg = await loadConfig(root);
    const { stdin, lastFrame, unmount } = render(
      <ControlCenter cfg={cfg} orch={{} as Orchestrator} onExit={() => {}} />,
    );
    await tick();
    expect(lastFrame()).toContain("❯ descreva uma tarefa");

    stdin.write("\u001B[A");
    await tick();
    expect(withoutAnsi(lastFrame() ?? "")).toContain("› ◌ pausada user-run");

    stdin.write("\u001B[B");
    stdin.write("nova tarefa");
    await tick();
    expect(lastFrame()).toContain("❯ nova tarefa");
    expect(lastFrame()?.trimEnd().split("\n").at(-1)).toContain("[dashboard-metrics]");
    unmount();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function pendingOrch(runId: string) {
  const channel = new Channel();
  let finish: (() => void) | undefined;
  let aborted = false;
  let sends = 0;
  const steering = new Steering();
  const session = {
    model: null,
    steering,
    cancel: {
      abort: () => {
        aborted = true;
      },
    },
    send: () =>
      new Promise<SendResult>((resolve) => {
        sends += 1;
        finish = () => {
          const res: SendResult = { outcome: "interrupted", gateSummary: null, text: "" };
          channel.putResult(res);
          resolve(res);
        };
      }),
  };
  const orch = {
    runId,
    runDir: process.cwd(),
    openSession: () => ({ session, channel, unsubscribe: () => {} }),
    log: {
      emit: (kind: string, fields: Record<string, unknown>) =>
        channel.putEvent({ kind, ...fields }),
    },
  } as unknown as Orchestrator;
  return {
    orch,
    steering,
    finish: () => finish?.(),
    aborted: () => aborted,
    sends: () => sends,
  };
}

async function steeringScenario(
  run: (
    fake: ReturnType<typeof pendingOrch>,
    io: {
      stdin: { write: (s: string) => void };
      lastFrame: () => string | undefined;
    },
  ) => Promise<void>,
): Promise<void> {
  const root = makeRoot();
  try {
    const cfg = await loadConfig(root);
    const fake = pendingOrch("sessao-steering");
    const { stdin, lastFrame, unmount } = render(
      <ControlCenter cfg={cfg} orch={fake.orch} exitTimeoutMs={200} onExit={() => {}} />,
    );
    await tick();
    await run(fake, { stdin, lastFrame });
    unmount();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

test("S11a (#11): com turno em voo, Enter enfileira steering e não chama um segundo send", async () => {
  await steeringScenario(async (fake, { stdin }) => {
    stdin.write("tarefa longa");
    stdin.write("\r");
    await tick();
    expect(fake.sends()).toBe(1);
    stdin.write("use bun");
    stdin.write("\r");
    await tick();
    expect(fake.sends()).toBe(1);
    expect(fake.steering.drain()).toEqual(["use bun"]);
  });
});

test("S11b (#11): o texto enfileirado como steering aparece no frame", async () => {
  await steeringScenario(async (_fake, { stdin, lastFrame }) => {
    stdin.write("tarefa longa");
    stdin.write("\r");
    await tick();
    stdin.write("use bun");
    stdin.write("\r");
    await tick();
    expect(withoutAnsi(lastFrame() ?? "")).toContain("steering enfileirado: use bun");
  });
});

test("S11c (#11): sem turno em voo, Enter continua chamando send", async () => {
  await steeringScenario(async (fake, { stdin }) => {
    stdin.write("primeiro");
    stdin.write("\r");
    await tick();
    fake.finish();
    await tick();
    stdin.write("segundo");
    stdin.write("\r");
    await tick();
    expect(fake.sends()).toBe(2);
    expect(fake.steering.length).toBe(0);
  });
});

test("S11d (#11/D10): cancelamento descarta o steering enfileirado", async () => {
  await steeringScenario(async (fake, { stdin, lastFrame }) => {
    stdin.write("tarefa longa");
    stdin.write("\r");
    await tick();
    stdin.write("use bun");
    stdin.write("\r");
    await tick();
    expect(fake.steering.length).toBe(1);
    stdin.write("\x03");
    await tick();
    expect(fake.aborted()).toBe(true);
    expect(fake.steering.length).toBe(0);
    expect(withoutAnsi(lastFrame() ?? "")).toContain("steering descartado");
  });
});

test("U1 (#7): sair com turno em voo aborta e só completa depois que o send() assenta", async () => {
  const root = makeRoot();
  try {
    const cfg = await loadConfig(root);
    const fake = pendingOrch("sessao-voo");
    let exits = 0;
    const { stdin, unmount } = render(
      <ControlCenter
        cfg={cfg}
        orch={fake.orch}
        exitTimeoutMs={5_000}
        onExit={() => {
          exits += 1;
        }}
      />,
    );
    await tick();
    stdin.write("tarefa longa");
    stdin.write("\r");
    await tick();
    stdin.write("\x03");
    await tick();
    expect(fake.aborted()).toBe(true);
    stdin.write("\x03");
    await tick();
    await tick();
    expect(exits).toBe(0);
    fake.finish();
    await tick();
    expect(exits).toBe(1);
    unmount();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("U1b: saída chama o unsubscribe da sessão viva uma vez, depois do turno assentar", async () => {
  const root = makeRoot();
  try {
    const cfg = await loadConfig(root);
    const fake = pendingOrch("sessao-close");
    let unsubs = 0;
    const orch = {
      ...(fake.orch as unknown as Record<string, unknown>),
      openSession: () => {
        const opened = (
          fake.orch as unknown as { openSession: () => Record<string, unknown> }
        ).openSession();
        return {
          ...opened,
          unsubscribe: () => {
            unsubs += 1;
          },
        };
      },
    } as unknown as Orchestrator;
    let exits = 0;
    let unsubsAtExit = -1;
    const { stdin, unmount } = render(
      <ControlCenter
        cfg={cfg}
        orch={orch}
        exitTimeoutMs={5_000}
        onExit={() => {
          exits += 1;
          unsubsAtExit = unsubs;
        }}
      />,
    );
    await tick();
    stdin.write("tarefa");
    stdin.write("\r");
    await tick();
    stdin.write("\x03");
    stdin.write("\x03");
    await tick();
    expect(unsubs).toBe(0);
    fake.finish();
    await tick();
    expect(exits).toBe(1);
    expect(unsubs).toBe(1);
    expect(unsubsAtExit).toBe(1);
    unmount();
    await tick();
    expect(unsubs).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("U1 (#7): saída com turno que nunca assenta respeita o teto de tempo", async () => {
  const root = makeRoot();
  try {
    const cfg = await loadConfig(root);
    const fake = pendingOrch("sessao-presa");
    let exits = 0;
    const { stdin, unmount } = render(
      <ControlCenter
        cfg={cfg}
        orch={fake.orch}
        exitTimeoutMs={60}
        onExit={() => {
          exits += 1;
        }}
      />,
    );
    await tick();
    stdin.write("tarefa presa");
    stdin.write("\r");
    await tick();
    stdin.write("\x03");
    stdin.write("\x03");
    await tick();
    expect(exits).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(exits).toBe(1);
    unmount();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("U4 (D12): exceção no send vira linha de erro e a sessão aceita o próximo turno", async () => {
  const root = makeRoot();
  try {
    const cfg = await loadConfig(root);
    const channel = new Channel();
    let calls = 0;
    const session = {
      model: null,
      cancel: { abort: () => {} },
      send: async () => {
        calls += 1;
        if (calls === 1) throw new Error("HTTP 401 do proxy");
        const res: SendResult = { outcome: "settled", gateSummary: null, text: "de volta" };
        channel.putResult(res);
        return res;
      },
    };
    const orch = {
      runId: "sessao-erro",
      runDir: process.cwd(),
      openSession: () => ({ session, channel, unsubscribe: () => {} }),
      log: {
        emit: (kind: string, fields: Record<string, unknown>) =>
          channel.putEvent({ kind, ...fields }),
      },
    } as unknown as Orchestrator;
    const { stdin, lastFrame, unmount } = render(
      <ControlCenter cfg={cfg} orch={orch} onExit={() => {}} />,
    );
    await tick();
    stdin.write("primeiro");
    stdin.write("\r");
    await tick();
    const frame = withoutAnsi(lastFrame() ?? "");
    expect(frame).toContain("HTTP 401 do proxy");
    expect(frame).not.toContain("    at ");
    stdin.write("segundo");
    stdin.write("\r");
    await tick();
    expect(calls).toBe(2);
    expect(lastFrame()).toContain("de volta");
    unmount();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

class TtyStdout extends EventEmitter {
  isTTY = true;
  columns = 100;
  rows = 30;
  writes: string[] = [];
  write = (s: string) => {
    this.writes.push(s);
    return true;
  };
}
class TtyStdin extends EventEmitter {
  isTTY = true;
  private pending: string | null = null;
  write(data: string): void {
    this.pending = data;
    this.emit("readable");
    this.emit("data", data);
  }
  read = () => {
    const d = this.pending;
    this.pending = null;
    return d;
  };
  setEncoding(): void {}
  setRawMode(): void {}
  resume(): void {}
  pause(): void {}
  ref(): void {}
  unref(): void {}
}

test("U2a (#8): modo-mouse é escrito só ao ligar e ao desligar, não a cada mudança de estado", async () => {
  const root = makeRoot();
  try {
    const cfg = await loadConfig(root);
    const stdout = new TtyStdout();
    const stdin = new TtyStdin();
    const inst = inkRender(
      <ControlCenter cfg={cfg} orch={{} as Orchestrator} onExit={() => {}} />,
      {
        stdout: stdout as unknown as NodeJS.WriteStream,
        stdin: stdin as unknown as NodeJS.ReadStream,
        stderr: new TtyStdout() as unknown as NodeJS.WriteStream,
        debug: true,
        exitOnCtrlC: false,
        patchConsole: false,
      },
    );
    await tick();
    const count = (seq: string) => stdout.writes.filter((w) => w.includes(seq)).length;
    expect(count("\u001b[?1000h")).toBe(1);
    // mudanças de estado que antes re-disparavam o effect: tela e altura
    stdin.write("\u001B[B");
    await tick();
    stdin.write("\r");
    await tick();
    stdout.rows = 40;
    stdout.emit("resize");
    await tick();
    stdin.write("\u001B");
    await tick();
    expect(count("\u001b[?1000h")).toBe(1);
    expect(count("\u001b[?1000l")).toBe(0);
    inst.unmount();
    await tick();
    expect(count("\u001b[?1000l")).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { render as inkRender } from "ink-testing-library";
import { App, MARKER, SETUP_MESSAGE } from "../src/tui/App.tsx";
import { truncate, windowStart } from "../src/tui/data.ts";
import { readTimeline } from "../src/sources/timeline.ts";
import { formatTime } from "../public/format.js";

const REAIS = resolve(import.meta.dir, "fixtures", "runs-reais");
const tmp = mkdtempSync(join(tmpdir(), "tui-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function writeConfig(name: string, body: string): string {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "observatorio.toml");
  writeFileSync(path, body);
  return path;
}

const configReais = writeConfig("reais", `[[projects]]\nname = "real"\nroot = ${JSON.stringify(REAIS)}\n`);

// Remove sequências CSI (cor/estilo) para que as asserções não dependam de FORCE_COLOR/NO_COLOR.
const ANSI = /\u001B\[[0-9;?]*[ -/]*[@-~]/g;
const stripAnsi = (s: string): string => s.replace(ANSI, "");

// `lastFrame()` devolve sempre o quadro sem códigos ANSI; `rawFrame()` devolve o quadro cru.
function render(node: Parameters<typeof inkRender>[0]) {
  const r = inkRender(node);
  return { ...r, lastFrame: (): string | undefined => { const f = r.lastFrame(); return f === undefined ? undefined : stripAnsi(f); }, rawFrame: () => r.lastFrame() ?? "" };
}

const tick = (ms = 40): Promise<void> => new Promise((r) => setTimeout(r, ms));
const ENTER = "\r";
const ESC = "\u001B";
const DOWN = "\u001B[B";

async function press(stdin: { write: (s: string) => void }, ...keys: string[]): Promise<void> {
  for (const k of keys) {
    await tick();
    stdin.write(k);
  }
  await tick();
}

describe("TUI: projetos", () => {
  test("lista os projetos do config com a quantidade de runs", () => {
    const { lastFrame, unmount } = render(<App configPath={configReais} height={20} />);
    const frame = lastFrame() ?? "";
    expect(frame).toContain("real");
    expect(frame).toContain("(2 runs)");
    expect(frame).toContain("Enter abrir");
    expect(frame).toContain("q sair");
    unmount();
  });
});

describe("TUI: runs", () => {
  test("Enter abre os runs: run real com desfecho concluído, USD e tokens do report.json", async () => {
    const { stdin, lastFrame, unmount } = render(<App configPath={configReais} height={20} />);
    await press(stdin, ENTER);
    const frame = lastFrame() ?? "";
    const real = frame.split("\n").find((l) => l.includes("concluído")) ?? "";
    expect(real).toContain("04/10/2026");
    expect(real).toContain("US$ 0,4109");
    expect(real).toContain("152.800 tok");
    expect(real).toContain("2 min 57 s");
    // run mais recente primeiro; o vazio (2026-09-20) vem depois e tem rótulo em texto
    expect(frame.indexOf("concluído")).toBeLessThan(frame.indexOf("vazio"));
    expect(frame).toContain("Esc voltar");
    unmount();
  });

  test("tarefa é truncada à largura", async () => {
    const { stdin, lastFrame, unmount } = render(<App configPath={configReais} width={100} height={20} />);
    await press(stdin, ENTER);
    const lines = (lastFrame() ?? "").split("\n");
    const real = lines.find((l) => l.includes("concluído")) ?? "";
    expect(real).toContain("…");
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(100);
    unmount();
  });
});

describe("TUI: linha do tempo e navegação", () => {
  test("Enter abre a linha do tempo, Esc volta uma tela e q encerra", async () => {
    const { stdin, lastFrame, unmount } = render(<App configPath={configReais} height={20} />);
    await press(stdin, ENTER, ENTER);
    let frame = lastFrame() ?? "";
    expect(frame).toContain("run_start");
    expect(frame).toContain("20261004T230900-ad4f55");
    await press(stdin, ESC);
    frame = lastFrame() ?? "";
    expect(frame).toContain("— runs");
    expect(frame).not.toContain("run_start");
    await press(stdin, ESC);
    expect(lastFrame() ?? "").toContain("(2 runs)");
    // q encerra: depois dele a tela não reage mais às teclas
    await press(stdin, "q");
    const antes = lastFrame();
    await press(stdin, ENTER);
    expect(lastFrame()).toBe(antes);
    unmount();
  });

  test("j/k movem a seleção", async () => {
    const { stdin, lastFrame, unmount } = render(<App configPath={configReais} height={20} />);
    await press(stdin, ENTER, ENTER, "j", "j");
    const sel = (lastFrame() ?? "").split("\n").filter((l) => l.startsWith(MARKER));
    expect(sel).toHaveLength(1);
    const seq3 = sel[0];
    await press(stdin, "k");
    const sel2 = (lastFrame() ?? "").split("\n").filter((l) => l.startsWith(MARKER));
    expect(sel2[0]).not.toBe(seq3);
    unmount();
  });

  test("rolagem: com altura pequena, descer até o último evento mantém a seleção visível", async () => {
    const HEIGHT = 8;
    const { stdin, lastFrame, unmount } = render(<App configPath={configReais} height={HEIGHT} />);
    await press(stdin, ENTER, ENTER);
    for (let i = 0; i < 300; i++) stdin.write(DOWN); // um evento de teclado por seta
    await tick(150);
    const frame = lastFrame() ?? "";
    const lines = frame.split("\n");
    expect(lines.length).toBeLessThanOrEqual(HEIGHT);
    const selected = lines.filter((l) => l.startsWith(MARKER));
    expect(selected).toHaveLength(1);
    const todos = readTimeline(join(REAIS, ".ai", "runs", "20261004T230900-ad4f55"));
    expect(todos.length).toBeGreaterThan(50);
    const ultimo = todos[todos.length - 1];
    expect(selected[0]).toContain(ultimo?.kind ?? "?");
    expect(selected[0]).toContain(formatTime(ultimo?.ts));
    // a janela rolou: o primeiro evento já não aparece
    expect(frame).not.toContain("run_start");
    unmount();
  });
});

describe("TUI: alinhamento da seleção", () => {
  test("linha do tempo: a coluna de hora da linha selecionada coincide com a da seguinte", async () => {
    const { stdin, lastFrame, unmount } = render(<App configPath={configReais} height={20} />);
    await press(stdin, ENTER, ENTER);
    const lines = (lastFrame() ?? "").split("\n");
    const i = lines.findIndex((l) => l.startsWith(MARKER));
    expect(i).toBeGreaterThan(-1);
    const hora = /\d{2}:\d{2}:\d{2}/;
    const sel = lines[i] ?? "";
    const next = lines[i + 1] ?? "";
    expect(sel.search(hora)).toBeGreaterThan(0);
    expect(sel.search(hora)).toBe(next.search(hora));
    expect(next.startsWith("    23:")).toBe(true);
    unmount();
  });

  test("lista de runs: a coluna de data da linha selecionada coincide com a da seguinte", async () => {
    const root = join(tmp, "proj-alinha");
    for (const [id, ts] of [["20261004T130000-aaaaaa", 1790000000], ["20261004T140000-bbbbbb", 1790003600]] as const) {
      const d = join(root, ".ai", "runs", id);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "events.jsonl"), `${JSON.stringify({ seq: 1, ts, kind: "run_start", task: "x" })}\n`);
    }
    const cfg = writeConfig("alinha", `[[projects]]\nname = "al"\nroot = ${JSON.stringify(root)}\n`);
    const { stdin, lastFrame, unmount } = render(<App configPath={cfg} height={20} />);
    await press(stdin, ENTER);
    const lines = (lastFrame() ?? "").split("\n");
    const i = lines.findIndex((l) => l.startsWith(MARKER));
    expect(i).toBeGreaterThan(-1);
    const data = /\d{2}\/\d{2}\/\d{4}/;
    expect(lines[i]?.search(data)).toBeGreaterThan(0);
    expect(lines[i]?.search(data)).toBe(lines[i + 1]?.search(data));
    unmount();
  });
});

describe("TUI: cor", () => {
  test("com cor forçada o desfecho e os destaques continuam coloridos no quadro cru", async () => {
    // O nível de cor do chalk é fixado na importação; por isso o quadro cru vem de um
    // subprocesso iniciado com FORCE_COLOR=1, independente do terminal de quem roda.
    {
      const root = join(tmp, "proj-cor");
      const d = join(root, ".ai", "runs", "20261004T150000-cccccc");
      mkdirSync(d, { recursive: true });
      const evs = [
        { seq: 1, ts: 1790000000, kind: "run_start", task: "x" },
        { seq: 2, ts: 1790000001, kind: "phase_done", phase: "IMPLEMENT", ok: false },
      ];
      writeFileSync(join(d, "events.jsonl"), `${evs.map((e) => JSON.stringify(e)).join("\n")}\n`);
      writeFileSync(join(d, "report.json"), JSON.stringify({ outcome: "halted_validation", spend: { usdEquivalent: 1, tokens: 10, elapsedS: 5 } }));
      const cfg = writeConfig("cor", `[[projects]]\nname = "cor"\nroot = ${JSON.stringify(root)}\n`);
      const appPath = resolve(import.meta.dir, "..", "src", "tui", "App.tsx");
      const script = `
        import { render } from "ink-testing-library";
        import React from "react";
        import { App } from ${JSON.stringify(appPath)};
        const tick = () => new Promise((r) => setTimeout(r, 60));
        const { stdin, lastFrame, unmount } = render(React.createElement(App, { configPath: ${JSON.stringify(cfg)}, height: 20 }));
        await tick(); stdin.write("\\r"); await tick();
        const runs = lastFrame();
        stdin.write("\\r"); await tick();
        const timeline = lastFrame();
        unmount();
        console.log(JSON.stringify({ runs, timeline }));
      `;
      const proc = Bun.spawn(["bun", "-e", script], {
        cwd: resolve(import.meta.dir, ".."),
        env: { ...process.env, FORCE_COLOR: "1", NO_COLOR: "" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const out = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      const { runs, timeline } = JSON.parse(out.trim().split("\n").pop() ?? "{}") as { runs: string; timeline: string };
      const runLine = runs.split("\n").find((l) => l.includes("falhou")) ?? "";
      expect(runLine).toContain("\u001B[31m"); // desfecho em vermelho
      const alerta = timeline.split("\n").find((l) => l.includes("phase_done")) ?? "";
      expect(alerta).toContain("\u001B[31m"); // destaque de falha em vermelho
      expect(stripAnsi(alerta)).not.toContain("\u001B");
    }
  }, 15000);
});

describe("TUI: destaques e avisos", () => {
  const events = [
    { seq: 1, ts: 1790000000, kind: "run_start", task: "# tarefa de teste" },
    { seq: 2, ts: 1790000001, kind: "phase_done", phase: "IMPLEMENT", ok: false },
    { seq: 3, ts: 1790000002, kind: "review", approved: false },
    { seq: 4, ts: 1790000003, kind: "tool_call", tool: "run_command", result: "ERROR: falhou" },
    { seq: 5, ts: 1790000004, kind: "tool_call", tool: "read_file", result: "tudo certo" },
    { seq: 6, ts: 1790000005, kind: "phase_done", phase: "VALIDATE", ok: true },
  ];
  const root = join(tmp, "proj-alertas");
  const runDir = join(root, ".ai", "runs", "20261004T100000-aaaaaa");
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, "events.jsonl"), `${events.map((e) => JSON.stringify(e)).join("\n")}\nlinha quebrada\n`);
  writeFileSync(join(runDir, "report.json"), JSON.stringify({ outcome: "halted_validation", spend: { usdEquivalent: 1, tokens: 10, elapsedS: 5 } }));
  const config = writeConfig("alertas", `[[projects]]\nname = "alertas"\nroot = ${JSON.stringify(root)}\n`);

  test("desfecho de falha tem rótulo em texto e a linha do tempo destaca falhas; avisos aparecem acima", async () => {
    const { stdin, lastFrame, unmount } = render(<App configPath={config} height={20} />);
    await press(stdin, ENTER);
    expect(lastFrame() ?? "").toContain("falhou");
    await press(stdin, ENTER);
    const lines = (lastFrame() ?? "").split("\n");
    const alerts = lines.filter((l) => l.includes("!"));
    expect(alerts.some((l) => l.includes("phase_done") && l.includes("ok=false"))).toBe(true);
    expect(alerts.some((l) => l.includes("review") && l.includes("approved=false"))).toBe(true);
    expect(alerts.some((l) => l.includes("ERROR: falhou"))).toBe(true);
    expect(alerts).toHaveLength(3);
    const warnIdx = lines.findIndex((l) => l.includes("⚠") && l.includes("linha 7 inválida"));
    const firstEvent = lines.findIndex((l) => l.includes("run_start"));
    expect(warnIdx).toBeGreaterThan(-1);
    expect(warnIdx).toBeLessThan(firstEvent);
    unmount();
  });

  test("outros desfechos: em andamento e vazio têm rótulo", async () => {
    const root2 = join(tmp, "proj-andamento");
    const d = join(root2, ".ai", "runs", "20261004T110000-bbbbbb");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "events.jsonl"), `${JSON.stringify({ seq: 1, ts: 1790000000, kind: "run_start", task: "x" })}\n`);
    const cfg = writeConfig("andamento", `[[projects]]\nname = "a"\nroot = ${JSON.stringify(root2)}\n`);
    const { stdin, lastFrame, unmount } = render(<App configPath={cfg} height={20} />);
    await press(stdin, ENTER);
    expect(lastFrame() ?? "").toContain("em andamento");
    unmount();
  });

  test("r recarrega do disco", async () => {
    const root3 = join(tmp, "proj-reload");
    mkdirSync(join(root3, ".ai", "runs"), { recursive: true });
    const cfg = writeConfig("reload", `[[projects]]\nname = "rec"\nroot = ${JSON.stringify(root3)}\n`);
    const { stdin, lastFrame, unmount } = render(<App configPath={cfg} height={20} />);
    expect(lastFrame() ?? "").toContain("(0 runs)");
    const d = join(root3, ".ai", "runs", "20261004T120000-cccccc");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "events.jsonl"), `${JSON.stringify({ seq: 1, ts: 1790000000, kind: "run_start", task: "x" })}\n`);
    await press(stdin, "r");
    expect(lastFrame() ?? "").toContain("(1 run)");
    unmount();
  });
});

describe("TUI: sem configuração", () => {
  test("sem observatorio.toml mostra como configurar", () => {
    const { lastFrame, unmount } = render(<App configPath={join(tmp, "nao-existe.toml")} height={20} />);
    const frame = lastFrame() ?? "";
    expect(frame).toContain("Nenhum projeto configurado");
    for (const line of SETUP_MESSAGE.filter((l) => l !== "")) expect(frame).toContain(line.trim());
    expect(frame).toContain("[[projects]]");
    unmount();
  });

  test("config sem projetos também mostra a mensagem", () => {
    const cfg = writeConfig("vazio", "port = 4317\n");
    const { lastFrame, unmount } = render(<App configPath={cfg} height={20} />);
    expect(lastFrame() ?? "").toContain("Nenhum projeto configurado");
    unmount();
  });
});

describe("TUI: funções auxiliares", () => {
  test("windowStart mantém a seleção dentro da janela", () => {
    for (let sel = 0; sel < 185; sel++) {
      const start = windowStart(sel, 185, 7);
      expect(sel).toBeGreaterThanOrEqual(start);
      expect(sel).toBeLessThan(start + 7);
    }
    expect(windowStart(2, 3, 10)).toBe(0);
  });

  test("truncate corta com reticências", () => {
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("abc", 4)).toBe("abc");
    expect(truncate("abc", 0)).toBe("");
  });
});

describe("CLI: bun src/cli.ts tui", () => {
  test("inicia, mostra os projetos e sai com q", async () => {
    const proc = Bun.spawn(["bun", resolve(import.meta.dir, "..", "src", "cli.ts"), "tui", configReais], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    await tick(1500);
    proc.stdin.write("q");
    await proc.stdin.flush();
    const timer = setTimeout(() => proc.kill(), 8000);
    const code = await proc.exited;
    clearTimeout(timer);
    const out = await new Response(proc.stdout).text();
    expect(code).toBe(0);
    expect(out).toContain("real");
    expect(out).toContain("(2 runs)");
  }, 15000);
});

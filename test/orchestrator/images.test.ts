// SPEC-0015 I1: as imagens da tarefa chegam à 1ª mensagem do `main` (workflow) e do `manager`
// (agêntico); `hx run --image` com imagem inválida sai antes de qualquer chamada ao modelo.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { loadImage } from "../../src/kernel/images.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("png"),
]);
const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-img-orch-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  for (const name of ["main", "manager"]) {
    writeFileSync(
      join(d, ".ai", "agents", `${name}.md`),
      `---\nname: ${name}\ndescription: d\ntools: write_file\n---\nprompt de ${name}\n`,
    );
  }
  writeFileSync(
    join(d, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\n' +
      "[validation]\nreview_enabled = false\n" +
      '[[validation.gates]]\nname = "trivial"\ncmd = "true"\n',
  );
  writeFileSync(join(d, "tela.png"), PNG);
  return d;
}

class SpyLLM {
  seen: Message[][] = [];
  defaultModel = "fake/coder";
  async complete(m: Message[]): Promise<LLMReply> {
    this.seen.push(structuredClone(m));
    return {
      content: "pronto",
      toolCalls: [],
      raw: null,
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0 },
      provider: null,
    };
  }
}

function imageParts(m: Message | undefined): unknown[] {
  return Array.isArray(m?.content) ? m.content.filter((p) => p.type === "image_url") : [];
}

test("I1: workflow implement — a 1ª mensagem do main leva a imagem; run_start guarda só metadados", async () => {
  const dir = projeto();
  const orch = new Orchestrator(await loadConfig(dir), { echo: false });
  const spy = new SpyLLM();
  orch.llm = spy as never;
  orch.rebuildRegistry();
  const img = loadImage(join(dir, "tela.png"));
  await orch.run("conserte a tela", { images: [img] });
  expect(imageParts(spy.seen[0]?.[1])).toEqual([
    { type: "image_url", image_url: { url: img.dataUrl } },
  ]);
  const start = readFileSync(join(orch.runDir, "events.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .find((e) => e.kind === "run_start");
  // o caminho passa pela redação central (o TMPDIR da suíte vira [redacted])
  expect(start?.images).toEqual([
    {
      path: expect.stringContaining("tela.png"),
      mime: "image/png",
      bytes: PNG.length,
      sha256: img.sha256,
    },
  ]);
}, 15_000);

test("I1: modo agêntico — a 1ª mensagem do manager leva a imagem", async () => {
  const dir = projeto();
  const orch = new Orchestrator(await loadConfig(dir), { echo: false });
  const spy = new SpyLLM();
  orch.llm = spy as never;
  orch.rebuildRegistry();
  const img = loadImage(join(dir, "tela.png"));
  await orch.runAgentic("conserte a tela", { images: [img] });
  expect(imageParts(spy.seen[0]?.[1])).toHaveLength(1);
}, 15_000);

test("I1: hx run --image com formato inválido ou ausente sai com 2 antes de chamar o modelo", async () => {
  const dir = projeto();
  writeFileSync(join(dir, "nota.png"), "texto");
  for (const [img, msg] of [
    ["nota.png", "não suportado"],
    ["sumiu.png", "não encontrada"],
  ] as const) {
    const proc = Bun.spawn(
      [process.execPath, CLI, "run", "--root", dir, "--image", join(dir, img), "tarefa"],
      {
        stdout: "pipe",
        stderr: "pipe",
        // proxy inexistente: se chamasse o modelo, falharia de outro jeito (e criaria run)
        env: { ...process.env, HX_PROXY_KEY: "x" },
      },
    );
    expect(await proc.exited).toBe(2);
    expect(await new Response(proc.stderr).text()).toContain(msg);
  }
}, 30_000);

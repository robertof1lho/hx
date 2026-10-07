// SPEC-0015 I1 (D7): imagens anexadas à tarefa — carga/validação, parte `image_url` no corpo do
// pedido (servidor HTTP falso capturando o corpo) e payload gravado sem os dados da imagem.
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import {
  DEFAULT_MAX_IMAGE_BYTES,
  ImageError,
  loadImage,
  payloadMessages,
  userContent,
} from "../../src/kernel/images.ts";
import { LLMClient, type Message, contentText } from "../../src/kernel/llm.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import { setLogPayloads } from "../../src/kernel/redact.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-img-"));
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("resto-do-png"),
]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const GIF = Buffer.from("GIF89a....");
const WEBP = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([0, 0, 0, 0]),
  Buffer.from("WEBPVP8 "),
]);

function file(dir: string, name: string, data: Buffer | string): string {
  const p = join(dir, name);
  writeFileSync(p, data);
  return p;
}

afterEach(() => {
  setLogPayloads(false);
});

test("I1: formato pelos bytes mágicos — PNG, JPEG, GIF e WebP viram data URL com o MIME certo", () => {
  const d = tmp();
  const cases: [string, Buffer, string][] = [
    ["a.png", PNG, "image/png"],
    ["b.jpg", JPEG, "image/jpeg"],
    ["c.gif", GIF, "image/gif"],
    ["d.webp", WEBP, "image/webp"],
  ];
  for (const [name, data, mime] of cases) {
    const img = loadImage(file(d, name, data));
    expect(img.mime).toBe(mime);
    expect(img.bytes).toBe(data.length);
    expect(img.dataUrl).toBe(`data:${mime};base64,${data.toString("base64")}`);
    expect(img.sha256).toBe(createHash("sha256").update(data).digest("hex"));
  }
  // relativo resolve pelo cwd dado
  expect(loadImage("a.png", { cwd: d }).mime).toBe("image/png");
});

test("I1: formato não suportado, arquivo ausente e acima do teto são recusados", () => {
  const d = tmp();
  expect(() => loadImage(file(d, "falso.png", "não sou png"))).toThrow(ImageError);
  expect(() => loadImage(file(d, "falso.png", "não sou png"))).toThrow(/não suportado/);
  expect(() => loadImage(join(d, "sumiu.png"))).toThrow(/não encontrada/);
  expect(() => loadImage(d)).toThrow(ImageError);
  const grande = file(d, "grande.png", Buffer.concat([PNG, Buffer.alloc(100)]));
  expect(() => loadImage(grande, { maxBytes: 50 })).toThrow(/acima do teto de 50/);
  expect(DEFAULT_MAX_IMAGE_BYTES).toBe(5 * 1024 * 1024);
});

test("I1: userContent sem imagem é texto puro; payloadMessages troca os dados por {mime, bytes, sha256}", () => {
  const d = tmp();
  const img = loadImage(file(d, "a.png", PNG));
  expect(userContent("oi")).toBe("oi");
  const content = userContent("oi", [img]);
  expect(content).toEqual([
    { type: "text", text: "oi" },
    { type: "image_url", image_url: { url: img.dataUrl } },
  ]);
  expect(contentText(content)).toBe("oi\n[image]");
  const msgs: Message[] = [
    { role: "system", content: "s" },
    { role: "user", content },
  ];
  const out = payloadMessages(msgs);
  expect(out[0]).toBe(msgs[0]!);
  expect(out[1]?.content).toEqual([
    { type: "text", text: "oi" },
    { type: "image_url", image_url: { mime: "image/png", bytes: PNG.length, sha256: img.sha256 } },
  ]);
  expect(JSON.stringify(out)).not.toContain("base64");
});

test("I1: o corpo do pedido leva uma parte image_url na 1ª mensagem; events.jsonl guarda só hash e tamanho", async () => {
  const bodies: { messages: Message[] }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      bodies.push((await req.json()) as { messages: Message[] });
      return Response.json({
        choices: [{ message: { content: "pronto" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      });
    },
  });
  try {
    setLogPayloads(true);
    const d = tmp();
    const img = loadImage(file(d, "tela.png", PNG));
    const runDir = join(d, "run");
    const loop = new AgentLoop(
      new LLMClient({ baseUrl: `http://127.0.0.1:${server.port}/v1`, defaultModel: "fake/m" }),
      new EventLog(runDir, { echo: false }),
      new Spend(),
      defaultBudget(),
    );
    const profile = {
      name: "main",
      description: "d",
      model: null,
      tools: [],
      systemPrompt: "s",
      maxIterations: 3,
      runtime: "model",
      eagerSkills: [],
    };
    const r = await loop.run(profile, new ToolRegistry(), "conserte a tela", { images: [img] });
    expect(r.ok).toBe(true);

    const first = bodies[0]?.messages[1];
    expect(first?.role).toBe("user");
    expect(first?.content).toEqual([
      { type: "text", text: "conserte a tela" },
      { type: "image_url", image_url: { url: `data:image/png;base64,${PNG.toString("base64")}` } },
    ]);

    const events = readFileSync(join(runDir, "events.jsonl"), "utf8");
    expect(events).not.toContain(PNG.toString("base64"));
    expect(events).not.toContain("data:image/png");
    const call = events
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .find((e) => e.kind === "llm_call");
    const input = call?.input as Record<string, unknown>[];
    expect(input[1]?.content).toEqual([
      { type: "text", text: "conserte a tela" },
      {
        type: "image_url",
        image_url: { mime: "image/png", bytes: PNG.length, sha256: img.sha256 },
      },
    ]);
  } finally {
    server.stop(true);
  }
});

// SPEC-0013 Q41.3: breakpoint explícito de cache no fim da parte estável da 1ª mensagem de
// usuário (fim do `<run_context>`, ou antes do `<handoff>`), só para modelos Claude. O resto
// do pedido sai byte a byte igual; as mensagens internas (compactação, payload) não mudam.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemPlacement } from "../../src/config/sections.ts";
import { Spend } from "../../src/kernel/budget.ts";
import { DEFAULT_COMPACTION, compact, microcompact } from "../../src/kernel/compaction.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { LLMClient, type LLMReply, type Message } from "../../src/kernel/llm.ts";
import {
  acceptsCacheControl,
  inlineSystem,
  stablePrefixEnd,
  systemInlineFor,
  withCacheBreakpoint,
} from "../../src/kernel/prompt-cache.ts";
import type { Transport } from "../../src/kernel/tape.ts";
import { joinBlocks } from "../../src/orchestrator/types.ts";
import { buildRunContext } from "../../src/prompts/run-context.ts";

const RUN_CONTEXT = buildRunContext({
  workflow: "implement",
  phase: "IMPLEMENT",
  role: "main",
  position: { now: "agora", next: "depois", expects: "faça" },
  environment: { backend: "local", network: "none", writable: "tudo", readable: "tudo" },
  commands: null,
  gates: [],
  budget: { maxIterations: 10, maxLlmCalls: 20, maxWallSeconds: 60, maxIdleSeconds: 30, maxUsd: 1 },
});

const STABLE =
  "<project_instructions>regras</project_instructions>\n\n<available_skills>\n- tdd\n</available_skills>";

function firstUser(wiki: string, runContext = RUN_CONTEXT): string {
  return `${joinBlocks(STABLE, runContext, `<wiki>\n${wiki}\n</wiki>`)}\n\nimplemente X`;
}

function messagesWith(content: Message["content"]): Message[] {
  return [
    { role: "system", content: "sistema" },
    { role: "user", content },
  ];
}

interface Captured {
  model: string;
  messages: Message[];
}

function capture(status: (model: string) => number = () => 200) {
  const bodies: Captured[] = [];
  const raw: string[] = [];
  const transport: Transport = async (_url, init) => {
    const text = String(init?.body);
    raw.push(text);
    const body = JSON.parse(text) as Captured;
    bodies.push(body);
    const s = status(body.model);
    if (s !== 200) return new Response("sobrecarregado", { status: s });
    return Response.json({ choices: [{ message: { content: "ok" } }], usage: {} });
  };
  return { bodies, raw, transport };
}

test("Q41.3 Claude: 1ª mensagem vira [estável com cache_control, resto], texto concatenado idêntico", async () => {
  const text = firstUser("- página A");
  const cap = capture();
  const c = new LLMClient({
    transport: cap.transport,
    defaultModel: "claude-sonnet-5-5",
    systemInFirstMessage: false,
  });
  await c.complete(messagesWith(text));
  const sent = cap.bodies[0]?.messages[1]?.content as {
    type: string;
    text: string;
    cache_control?: unknown;
  }[];
  expect(Array.isArray(sent)).toBe(true);
  expect(sent).toHaveLength(2);
  expect(sent[0]?.cache_control).toEqual({ type: "ephemeral" });
  expect(sent[0]?.text.endsWith("</run_context>")).toBe(true);
  // I4: a cauda volátil leva o 2º breakpoint (escrita no cache já na 1ª chamada)
  expect(sent[1]?.cache_control).toEqual({ type: "ephemeral" });
  expect(sent[1]?.text.startsWith("\n\n<wiki>")).toBe(true);
  expect(sent.map((p) => p.text).join("")).toBe(text);
  // system e o resto do corpo não mudam
  expect(cap.bodies[0]?.messages[0]).toEqual({ role: "system", content: "sistema" });
});

test("Q41.3 não-Claude: corpo byte a byte igual ao de antes (string, sem cache_control)", async () => {
  const msgs = messagesWith(firstUser("- página A"));
  const cap = capture();
  const c = new LLMClient({ transport: cap.transport, defaultModel: "gpt-5.5", temperature: 0 });
  await c.complete(msgs);
  expect(cap.raw[0]).toBe(JSON.stringify({ model: "gpt-5.5", messages: msgs, temperature: 0 }));
  expect(cap.raw[0]).not.toContain("cache_control");
});

test("Q41.3 fallback de Claude para outro modelo: o 2º pedido sai sem breakpoint", async () => {
  const cap = capture((m) => (m.startsWith("claude") ? 429 : 200));
  const c = new LLMClient({
    transport: cap.transport,
    defaultModel: "claude-sonnet-5-5",
    fallbackModels: { "claude-sonnet-5-5": ["gpt-oss-120b-medium"] },
  });
  await c.complete(messagesWith(firstUser("- A")));
  expect(cap.raw[0]).toContain("cache_control");
  expect(cap.raw[1]).not.toContain("cache_control");
  expect(typeof cap.bodies[1]?.messages[1]?.content).toBe("string");
});

test("Q41.3 parte estável idêntica byte a byte com a wiki alterada entre runs", () => {
  const a = withCacheBreakpoint(messagesWith(firstUser("- página A")));
  const b = withCacheBreakpoint(messagesWith(firstUser("- página A\n- página B nova")));
  const partA = (a[1]?.content as { text: string }[])[0];
  const partB = (b[1]?.content as { text: string }[])[0];
  expect(partA).toEqual(partB);
});

test("Q41.3 com <handoff> (varia por fase), o breakpoint fica antes dele", () => {
  const rc = RUN_CONTEXT.replace(
    "</run_context>",
    "<handoff>\nfalhou X\n</handoff>\n</run_context>",
  );
  const text = firstUser("- A", rc);
  const end = stablePrefixEnd(text);
  expect(end).toBeGreaterThan(0);
  expect(text.slice(0, end).endsWith("<handoff>")).toBe(false);
  expect(text.slice(end).startsWith("\n<handoff>\n")).toBe(true);
  const plain = firstUser("- A");
  expect(stablePrefixEnd(plain)).toBe(plain.indexOf("</run_context>") + "</run_context>".length);
});

test("Q41.3 sem <run_context>, ou com ele no fim do texto, a mensagem não muda", () => {
  const plain = messagesWith("só a tarefa");
  expect(withCacheBreakpoint(plain)).toBe(plain);
  const atEnd = messagesWith(joinBlocks(STABLE, RUN_CONTEXT));
  expect(withCacheBreakpoint(atEnd)).toBe(atEnd);
  expect(stablePrefixEnd("<run_context>\nsem fechar")).toBe(-1);
});

test("Q41.3 só a 1ª mensagem de usuário recebe o breakpoint", () => {
  const msgs: Message[] = [
    ...messagesWith(firstUser("- A")),
    { role: "assistant", content: "ok" },
    { role: "user", content: firstUser("- B") },
  ];
  const out = withCacheBreakpoint(msgs);
  expect(Array.isArray(out[1]?.content)).toBe(true);
  expect(out[3]).toBe(msgs[3]);
  expect(msgs[1]?.content).toBe(firstUser("- A")); // não muta a entrada
});

test("Q41.3 com imagens (partes): a 1ª parte de texto é partida, as imagens seguem", () => {
  const text = firstUser("- A");
  const img = { type: "image_url" as const, image_url: { url: "data:image/png;base64,AAAA" } };
  const out = withCacheBreakpoint(messagesWith([{ type: "text", text }, img]));
  const parts = out[1]?.content as { type: string; text?: string; cache_control?: unknown }[];
  expect(parts).toHaveLength(3);
  expect(parts[0]?.cache_control).toEqual({ type: "ephemeral" });
  expect(`${parts[0]?.text}${parts[1]?.text}`).toBe(text);
  expect(parts[2]).toEqual(img); // a imagem segue sem marca
  expect(parts[1]?.cache_control).toEqual({ type: "ephemeral" }); // I4: última parte de texto
});

// I4 (auditoria de 2026-10-21): a 2ª chamada lia 18–53% do cache contra 88–95% depois, porque a
// cauda volátil da 1ª mensagem (tarefa, wiki, diff) não era escrita no cache na 1ª chamada.
test("I4: o 1º pedido leva 2 breakpoints na 1ª mensagem de usuário; o resto do corpo sem marca", async () => {
  const cap = capture();
  const c = new LLMClient({
    transport: cap.transport,
    defaultModel: "claude-sonnet-5-5",
    systemInFirstMessage: false,
  });
  const text = firstUser("- página A");
  await c.complete(messagesWith(text));
  const raw = cap.raw[0] ?? "";
  expect(raw.split('"cache_control"').length - 1).toBe(2);
  const parts = cap.bodies[0]?.messages[1]?.content as Part[];
  expect(parts.map((p) => p.cache_control ?? null)).toEqual([
    { type: "ephemeral" },
    { type: "ephemeral" },
  ]);
  expect(parts.at(-1)?.text.endsWith("implemente X")).toBe(true);
  // a 2ª chamada mantém a 1ª mensagem idêntica: o prefixo escrito na 1ª é lido inteiro
  await c.complete([
    ...messagesWith(text),
    { role: "assistant", content: "vou ler" },
    { role: "user", content: "conteúdo" },
  ]);
  expect(JSON.stringify(cap.bodies[1]?.messages[1])).toBe(
    JSON.stringify(cap.bodies[0]?.messages[1]),
  );
  expect(cap.bodies[1]?.messages[3]?.content).toBe("conteúdo");
});

test("I4: sem fronteira estável, ou modelo não-Claude, nenhum breakpoint", async () => {
  const plain = messagesWith("só a tarefa");
  expect(withCacheBreakpoint(plain)).toBe(plain);
  const cap = capture();
  const c = new LLMClient({ transport: cap.transport, defaultModel: "gpt-5.5" });
  await c.complete(messagesWith(firstUser("- A")));
  expect(cap.raw[0]).not.toContain("cache_control");
});

test("Q41.3 acceptsCacheControl: só modelos Claude", () => {
  expect(acceptsCacheControl("claude-sonnet-5-5")).toBe(true);
  expect(acceptsCacheControl("claude-haiku-4-5-20251001")).toBe(true);
  expect(acceptsCacheControl("gpt-5.5")).toBe(false);
  expect(acceptsCacheControl("gpt-oss-120b-medium")).toBe(false);
});

test("Q41.3 × Q42: depois de compactar, o pedido ainda leva o breakpoint na mesma posição", async () => {
  const msgs: Message[] = messagesWith(firstUser("- A"));
  for (let i = 0; i < 8; i++) {
    msgs.push({
      role: "assistant",
      content: null,
      tool_calls: [{ id: `c${i}`, type: "function", function: { name: "grep", arguments: "{}" } }],
    });
    msgs.push({ role: "tool", tool_call_id: `c${i}`, name: "grep", content: `r${i}` });
  }
  const summarizer = {
    async complete(): Promise<LLMReply> {
      return {
        content: "resumo",
        toolCalls: [],
        raw: null,
        usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
        provider: null,
      };
    },
  };
  const cfg = { ...DEFAULT_COMPACTION, keepLastTurns: 2 };
  const log = new EventLog(mkdtempSync(join(tmpdir(), "hx-q413-")));
  const compacted = await compact(msgs, summarizer, new Spend(), cfg, log, null);
  const micro = microcompact(compacted, cfg);
  expect(micro.slice(0, 2)).toEqual(msgs.slice(0, 2));
  const before = withCacheBreakpoint(msgs)[1];
  const after = withCacheBreakpoint(micro)[1];
  expect(after).toEqual(before);
});

// Sonda de 2026-10-13: no endpoint local padrão, o `system` realocado pelo proxy mudava de
// posição entre a 1ª e a 2ª chamada e a 2ª lia 0% do cache. Com o sistema dentro da 1ª
// mensagem de usuário, o formato é o mesmo em toda chamada.
type Part = { type: string; text: string; cache_control?: unknown };

test("sistema na 1ª mensagem: no endpoint padrão, Claude recebe [sistema, estável com cache, resto]", async () => {
  const text = firstUser("- página A");
  const cap = capture();
  const c = new LLMClient({ transport: cap.transport, defaultModel: "claude-sonnet-5-5" });
  await c.complete(messagesWith(text));
  const sent = cap.bodies[0]?.messages ?? [];
  expect(sent).toHaveLength(1);
  expect(sent[0]?.role).toBe("user");
  const parts = sent[0]?.content as Part[];
  expect(parts).toHaveLength(3);
  expect(parts[0]).toEqual({ type: "text", text: "sistema\n\n" });
  expect(parts[1]?.cache_control).toEqual({ type: "ephemeral" });
  expect(parts[1]?.text.endsWith("</run_context>")).toBe(true);
  expect(parts[2]?.cache_control).toEqual({ type: "ephemeral" }); // I4
  expect(parts[0]?.cache_control).toBeUndefined();
  expect(parts.map((p) => p.text).join("")).toBe(`sistema\n\n${text}`);
});

test("sistema na 1ª mensagem: a 1ª mensagem do fio é idêntica entre a 1ª e a 2ª chamada", async () => {
  const cap = capture();
  const c = new LLMClient({ transport: cap.transport, defaultModel: "claude-sonnet-5-5" });
  const msgs = messagesWith(firstUser("- A"));
  await c.complete(msgs);
  await c.complete([
    ...msgs,
    { role: "assistant", content: "vou ler" },
    { role: "user", content: "conteúdo do arquivo" },
  ]);
  expect(JSON.stringify(cap.bodies[1]?.messages[0])).toBe(
    JSON.stringify(cap.bodies[0]?.messages[0]),
  );
  expect(cap.bodies[1]?.messages).toHaveLength(3);
});

test("sistema na 1ª mensagem: outro endpoint em auto mantém o system; true força; não-Claude nunca muda", async () => {
  const msgs = messagesWith(firstUser("- A"));
  const other = capture();
  await new LLMClient({
    transport: other.transport,
    baseUrl: "https://api.exemplo.com/v1",
    defaultModel: "claude-sonnet-5-5",
  }).complete(msgs);
  expect(other.bodies[0]?.messages[0]).toEqual({ role: "system", content: "sistema" });

  const forced = capture();
  await new LLMClient({
    transport: forced.transport,
    baseUrl: "https://api.exemplo.com/v1",
    defaultModel: "claude-sonnet-5-5",
    systemInFirstMessage: true,
  }).complete(msgs);
  expect(forced.bodies[0]?.messages[0]?.role).toBe("user");

  const gpt = capture();
  await new LLMClient({
    transport: gpt.transport,
    defaultModel: "gpt-5.5",
    temperature: 0,
  }).complete(msgs);
  expect(gpt.raw[0]).toBe(JSON.stringify({ model: "gpt-5.5", messages: msgs, temperature: 0 }));
});

test("inlineSystem: sem system inicial, ou sem usuário logo depois, devolve a mesma lista", () => {
  const onlyUser: Message[] = [{ role: "user", content: "oi" }];
  expect(inlineSystem(onlyUser)).toBe(onlyUser);
  const noUser: Message[] = [
    { role: "system", content: "s" },
    { role: "assistant", content: "a" },
  ];
  expect(inlineSystem(noUser)).toBe(noUser);
  const msgs = messagesWith("pedido");
  const copy = JSON.stringify(msgs);
  inlineSystem(msgs);
  expect(JSON.stringify(msgs)).toBe(copy);
});

test("systemInlineFor e [llm].system_in_first_message", () => {
  expect(systemInlineFor("auto", "http://127.0.0.1:8317/v1")).toBe(true);
  expect(systemInlineFor("auto", "http://localhost:8317/v1")).toBe(true);
  expect(systemInlineFor("auto", "https://api.exemplo.com/v1")).toBe(false);
  expect(systemInlineFor(false, "http://127.0.0.1:8317/v1")).toBe(false);
  expect(systemPlacement(undefined)).toBe("auto");
  expect(systemPlacement("auto")).toBe("auto");
  expect(systemPlacement(true)).toBe(true);
  expect(systemPlacement(false)).toBe(false);
  expect(() => systemPlacement("sim")).toThrow("system_in_first_message");
});

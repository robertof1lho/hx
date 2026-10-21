import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../src/server.ts";
import { buildConversation, mainArg, readConversation, toolResultOk, type Conversation } from "../src/sources/conversation.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "conversa", "events.jsonl");
const SEM_PAYLOAD = join(import.meta.dir, "fixtures", "runs-reais", ".ai", "runs", "20261004T230900-ad4f55", "events.jsonl");

describe("buildConversation", () => {
  test("blocos cronológicos por agente: tarefa uma vez, respostas e ferramentas com ✓/✗", async () => {
    const c = await readConversation(FIXTURE);
    expect(c.payload).toBe(true);
    expect(c.llmCalls).toBe(4);
    expect(c.withoutPayload).toBe(0);
    expect(c.agents).toEqual(["orquestrador", "implementer"]);
    expect(c.turns.map((t) => [t.agent, t.firstSeq, t.lastSeq, t.model])).toEqual([
      ["orquestrador", 2, 2, "m-orq"],
      ["implementer", 3, 6, "m-imp"],
      ["orquestrador", 10, 10, "m-orq"],
    ]);
    const [orq, imp, orq2] = c.turns;
    expect(orq!.entries).toEqual([
      { kind: "task", seq: 2, text: "Implemente X" },
      { kind: "assistant", seq: 2, text: "Vou delegar.\n\n## Plano\n\n- ler o código\n- rodar os testes" },
      { kind: "tool", seq: 2, id: "t1", name: "delegate", arg: "implementer", ok: false },
    ]);
    expect(imp!.entries).toEqual([
      { kind: "task", seq: 3, text: "faça X" },
      { kind: "tool", seq: 3, id: "i1", name: "read_file", arg: "src/a.ts", ok: true },
      { kind: "tool", seq: 3, id: "i2", name: "run_command", arg: "bun test", ok: false },
      { kind: "user", seq: 6, text: "<budget>2/30 iterations</budget>" },
      { kind: "assistant", seq: 6, text: "Pronto: **feito**." },
      { kind: "tool", seq: 6, id: "i3", name: "complete_task", arg: "feito", ok: true },
    ]);
    // a continuação do orquestrador não repete a tarefa nem a própria resposta anterior
    expect(orq2!.entries).toEqual([{ kind: "assistant", seq: 10, text: "Tudo certo." }]);
  });

  test("mesma tarefa de novo depois de o histórico encolher abre conversa nova com a tarefa", () => {
    const call = (seq: number, input: unknown[], output: string) =>
      JSON.stringify({ seq, kind: "llm_call", agent: "reviewer", input, output, toolCallDetails: [] });
    const S = { role: "system", content: "s" };
    const U = { role: "user", content: "revise" };
    const text = [
      call(1, [S, U], "rodada 1"),
      call(2, [S, U, { role: "assistant", content: "rodada 1" }, { role: "user", content: "mais" }], "ainda 1"),
      call(3, [S, U], "rodada 2"),
    ].join("\n");
    const c = buildConversation(text);
    expect(c.turns).toHaveLength(2);
    expect(c.turns[1]!.entries[0]).toEqual({ kind: "task", seq: 3, text: "revise" });
  });

  test("sem payload: estado explícito, nenhum bloco", async () => {
    const c = await readConversation(SEM_PAYLOAD);
    expect(c.payload).toBe(false);
    expect(c.llmCalls).toBe(12);
    expect(c.withoutPayload).toBe(12);
    expect(c.turns).toEqual([]);
    expect(buildConversation("")).toEqual({ payload: false, llmCalls: 0, withoutPayload: 0, agents: [], turns: [] });
  });

  test("argumento principal e ✓/✗ do resultado", () => {
    expect(mainArg('{"timeout": 5, "command": "ls -la"}')).toBe("ls -la");
    expect(mainArg('{"x": "  linha\\n  dois "}')).toBe("linha dois");
    expect(mainArg({ path: "a.ts" })).toBe("a.ts");
    expect(mainArg("não é json")).toBe("não é json");
    expect(mainArg("{}")).toBe("");
    expect(mainArg(`{"command": "${"a".repeat(300)}"}`)).toHaveLength(160);
    expect(toolResultOk("ok")).toBe(true);
    expect(toolResultOk("exit=0\nfine")).toBe(true);
    expect(toolResultOk("exit=2\nboom")).toBe(false);
    expect(toolResultOk("ERROR: nope")).toBe(false);
    expect(toolResultOk("BLOCKED: jail")).toBe(false);
  });
});

describe("GET /api/projects/:p/runs/:id/conversation", () => {
  const tmp = mkdtempSync(join(tmpdir(), "obs-conversa-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const root = join(tmp, "proj");
  for (const [id, src] of [
    ["20261020T000000-conversa", FIXTURE],
    ["20261020T000000-sempayload", SEM_PAYLOAD],
  ] as const) {
    mkdirSync(join(root, ".ai", "runs", id), { recursive: true });
    copyFileSync(src, join(root, ".ai", "runs", id, "events.jsonl"));
  }
  mkdirSync(join(root, ".ai", "runs", "20261020T000000-vazio"), { recursive: true });
  const app = createServer({ port: 0, projects: [{ name: "pc", root }] });
  const get = async (path: string): Promise<Response> => await app.fetch(new Request(`http://localhost${path}`));

  test("devolve os blocos por agente montados dos payloads", async () => {
    const res = await get("/api/projects/pc/runs/20261020T000000-conversa/conversation");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Conversation;
    expect(body).toEqual(buildConversation(readFileSync(FIXTURE, "utf8")));
    expect(body.turns.map((t) => t.agent)).toEqual(["orquestrador", "implementer", "orquestrador"]);
  });

  test("run sem payload ou sem events.jsonl → payload false", async () => {
    for (const id of ["20261020T000000-sempayload", "20261020T000000-vazio"]) {
      const body = (await (await get(`/api/projects/pc/runs/${id}/conversation`)).json()) as Conversation;
      expect(body.payload).toBe(false);
      expect(body.turns).toEqual([]);
    }
  });

  test("rotas inválidas → 404/400", async () => {
    expect((await get("/api/projects/pc/runs/20261020T000000-conversa/conversation/1")).status).toBe(404);
    expect((await get("/api/projects/pc/runs/nada/conversation")).status).toBe(404);
    expect((await get("/api/projects/pc/runs/a$b/conversation")).status).toBe(400);
  });
});

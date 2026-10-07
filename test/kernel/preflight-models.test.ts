// SPEC-0014 G4 (D5): o preflight confere cada cadeia de modelos (perfil → [models] → fallback)
// contra o `/models` do provedor e falha antes da 1ª chamada, com a dica de remapear;
// `[models.profiles]` remapeia um perfil padrão sem copiar o arquivo.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import {
  type PreflightResult,
  missingChains,
  modelChains,
  preflight,
} from "../../src/kernel/preflight.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

/** `/models` falso no formato OpenAI publicando `ids`; conta chamadas a chat/completions. */
function fakeModels(ids: string[]) {
  const hits = { models: 0, chat: 0 };
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/chat/completions")) hits.chat += 1;
      if (path.endsWith("/models")) hits.models += 1;
      return Response.json({ object: "list", data: ids.map((id) => ({ id, object: "model" })) });
    },
  });
  servers.push(server);
  return { baseUrl: `http://127.0.0.1:${server.port}/v1`, hits };
}

const base = { apiKey: "k", apiKeyEnv: "HX_PROXY_KEY", env: {} };

test("G4: nenhum modelo da cadeia do perfil no /models → falha config com a dica de remapear", async () => {
  const { baseUrl, hits } = fakeModels(["gpt-4o-mini", "llama3"]);
  const chains = modelChains({
    profiles: { reader: { model: "gpt-oss-120b-medium", runtime: "model" } },
    models: { main: "gpt-4o-mini" },
    fallbackModels: { "gpt-oss-120b-medium": ["claude-haiku-4-5-20251001"] },
    defaultModel: "gpt-4o-mini",
  });
  const r = await preflight({ ...base, baseUrl, chains });
  expect(r.ok).toBe(false);
  if (r.ok) return;
  expect(r.failureClass).toBe("config");
  expect(r.message).toContain("perfil reader");
  expect(r.message).toContain("gpt-oss-120b-medium → claude-haiku-4-5-20251001");
  expect(r.message).toContain('[models.profiles] reader = "<modelo disponível>"');
  expect(hits).toEqual({ models: 1, chat: 0 }); // antes de qualquer chamada de modelo
});

test("G4: um modelo da cadeia de fallback disponível basta", async () => {
  const { baseUrl } = fakeModels(["claude-haiku-4-5-20251001"]);
  const chains = modelChains({
    profiles: { reader: { model: "gpt-oss-120b-medium" } },
    models: { main: "claude-haiku-4-5-20251001" },
    fallbackModels: { "gpt-oss-120b-medium": ["claude-haiku-4-5-20251001"] },
    defaultModel: "claude-haiku-4-5-20251001",
  });
  expect(await preflight({ ...base, baseUrl, chains })).toEqual({ ok: true });
});

test("G4: papel de [models] ausente falha com a dica de [models]; vazio é ignorado", () => {
  const chains = modelChains({
    profiles: {},
    models: { main: "sumiu", strong: "" },
    fallbackModels: {},
    defaultModel: "sumiu",
  });
  expect(missingChains(chains, ["outro"])).toEqual([
    'nenhum modelo de [models].main (sumiu) existe em /models do provedor: remapeie com [models] main = "<modelo disponível>"',
  ]);
});

test("G4: perfil de runtime externo não é conferido; perfil sem modelo herda o padrão", () => {
  const chains = modelChains({
    profiles: {
      externo: { model: "claude-x", runtime: "claude_agent" },
      sem: { model: null },
    },
    models: {},
    fallbackModels: {},
    defaultModel: "padrao",
  });
  expect(chains.map((c) => c.owner)).toEqual(["perfil sem"]);
  expect(chains[0]?.models).toEqual(["padrao"]);
});

test("G4: catálogo vazio ou fora do formato não reprova (pula a conferência)", async () => {
  const { baseUrl } = fakeModels([]);
  const chains = modelChains({
    profiles: {},
    models: { main: "qualquer" },
    fallbackModels: {},
    defaultModel: "qualquer",
  });
  expect(await preflight({ ...base, baseUrl, chains })).toEqual({ ok: true });
});

/** Projeto com o perfil padrão `reader` vindo do pacote da release (`.hx/lib/agents`). */
function projetoComReaderPadrao(baseUrl: string, extra: string): string {
  const d = mkdtempSync(join(tmpdir(), "hx-g4-"));
  mkdirSync(join(d, ".hx", "lib", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".hx", "lib", "agents", "reader.md"),
    "---\nname: reader\ndescription: d\nmodel: modelo-que-sumiu\n---\np\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[llm]\nbase_url = "${baseUrl}"\n[models]\nmain = "x"\n${extra}`,
  );
  return d;
}

async function preflightDo(dir: string): Promise<{ orch: Orchestrator; r: PreflightResult }> {
  const orch = new Orchestrator(await loadConfig(dir), { echo: false });
  const r = await (orch as unknown as { preflight(): Promise<PreflightResult> }).preflight();
  return { orch, r };
}

test('G4: [models.profiles] reader = "x" remapeia o perfil padrão sem copiar o arquivo', async () => {
  const { baseUrl, hits } = fakeModels(["x"]);

  const sem = await preflightDo(projetoComReaderPadrao(baseUrl, ""));
  expect(sem.r.ok).toBe(false);
  if (!sem.r.ok) {
    expect(sem.r.message).toContain("perfil reader (modelo-que-sumiu)");
    expect(sem.r.message).toContain("[models.profiles] reader");
  }

  const dir = projetoComReaderPadrao(baseUrl, '[models.profiles]\nreader = "x"\n');
  const com = await preflightDo(dir);
  expect(com.r).toEqual({ ok: true });
  expect(com.orch.profiles.reader?.model).toBe("x");
  // o arquivo do perfil padrão continua intacto e nenhum perfil foi copiado para o projeto
  expect(readFileSync(join(dir, ".hx", "lib", "agents", "reader.md"), "utf8")).toContain(
    "model: modelo-que-sumiu",
  );
  expect(hits.chat).toBe(0);
});

test("G4: [models.profiles] é lido à parte de [models]; papel não textual é recusado", async () => {
  const d = mkdtempSync(join(tmpdir(), "hx-g4-"));
  writeFileSync(join(d, "config.toml"), '[models]\nmain = "m"\n[models.profiles]\nreader = "x"\n');
  const cfg = await loadConfig(d);
  expect(cfg.models).toEqual({ main: "m" });
  expect(cfg.modelProfiles).toEqual({ reader: "x" });

  const ruim = mkdtempSync(join(tmpdir(), "hx-g4-"));
  writeFileSync(join(ruim, "config.toml"), "[models]\nmain = 3\n");
  await expect(loadConfig(ruim)).rejects.toThrow(/\[models\] 'main'/);
});

// SPEC-0014 R2: `hx doctor` sai ≠ 0 numa máquina que não está pronta — portões vazios (salvo
// `[validation] allow_no_gates = true`), modelo configurado ausente do `/models`, chave do LLM
// vazia, proxy inacessível, Bun abaixo de `.bun-version` — com uma linha acionável por falha.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bunVersionProblem } from "../../src/kernel/preflight.ts";

const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");
const BUN = process.execPath;
const KEY = "doctor-key";

/** Proxy falso: `/models` publica `m` para a chave certa; outra chave → 401. */
const proxy = Bun.serve({
  port: 0,
  fetch(req) {
    if ((req.headers.get("authorization") ?? "") !== `Bearer ${KEY}`) {
      return Response.json({ error: "Invalid API key" }, { status: 401 });
    }
    return Response.json({ data: [{ id: "m" }, { id: "m2" }] });
  },
});
afterAll(() => proxy.stop(true));
const PROXY_URL = `http://127.0.0.1:${proxy.port}/v1`;
const GATES = '[validation]\n[[validation.gates]]\nname = "ok"\ncmd = "true"\n';

function projeto(opts: { gates?: string; main?: string; baseUrl?: string; extra?: string } = {}) {
  const d = mkdtempSync(join(tmpdir(), "hx-r2-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(join(d, ".ai", "agents", "main.md"), "---\nname: main\ndescription: d\n---\np\n");
  writeFileSync(
    join(d, "config.toml"),
    `[models]\nmain = "${opts.main ?? "m"}"\n[operations]\nbackend = "local"\n[llm]\nbase_url = "${opts.baseUrl ?? PROXY_URL}"\n${opts.gates ?? GATES}${opts.extra ?? ""}`,
  );
  return d;
}

async function doctor(dir: string, env: Record<string, string> = {}, json = false) {
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", ...(json ? ["--json"] : []), "--root", dir], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HX_PROXY_KEY: KEY, ...env },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: tira a cor ANSI do stderr
  const lines = stderr.replace(/\x1b\[[0-9;]*m/g, "").split("\n");
  return { code, stdout, falhas: lines.filter((l) => l.startsWith("hx doctor: ")) };
}

test("R2: máquina pronta → doctor sai 0 sem linhas de falha", async () => {
  const r = await doctor(projeto());
  expect(r.falhas).toEqual([]);
  expect(r.code).toBe(0);
}, 20_000);

test("R2: zero portões → sai 1 com a linha acionável; allow_no_gates = true libera", async () => {
  const r = await doctor(projeto({ gates: "" }));
  expect(r.code).toBe(1);
  expect(r.falhas).toEqual([
    "hx doctor: portões: nenhum em [validation].gates — declare [[validation.gates]] (ex.: o comando de teste) ou [validation] allow_no_gates = true",
  ]);
  const liberado = await doctor(projeto({ gates: "[validation]\nallow_no_gates = true\n" }));
  expect(liberado.falhas).toEqual([]);
  expect(liberado.code).toBe(0);
}, 20_000);

test("R2: modelo configurado ausente do /models → sai 1 com a dica de remapear", async () => {
  const r = await doctor(projeto({ main: "sumiu" }), {}, true);
  expect(r.code).toBe(1);
  expect(r.falhas).toEqual([
    'hx doctor: modelo: nenhum modelo de [models].main (sumiu) existe em /models do provedor: remapeie com [models] main = "<modelo disponível>"',
  ]);
  const json = JSON.parse(r.stdout);
  expect(json.falhas).toHaveLength(1);
  expect(json.modelosAusentes).toHaveLength(1);
}, 20_000);

test("C4 (ADR-0036): o doctor mostra a origem de cada perfil e skill (projeto ou piso)", async () => {
  const d = projeto();
  mkdirSync(join(d, ".ai", "skills", "minha"), { recursive: true });
  writeFileSync(join(d, ".ai", "skills", "minha", "SKILL.md"), "---\nname: minha\n---\nx\n");
  const piso = mkdtempSync(join(tmpdir(), "hx-piso-"));
  mkdirSync(join(piso, "agents"), { recursive: true });
  mkdirSync(join(piso, "skills", "tdd"), { recursive: true });
  writeFileSync(join(piso, "agents", "reader.md"), "---\nname: reader\ndescription: r\n---\nr\n");
  writeFileSync(join(piso, "skills", "tdd", "SKILL.md"), "---\nname: tdd\n---\nt\n");
  const json = JSON.parse((await doctor(d, { HX_VANILLA_DIR: piso }, true)).stdout);
  expect(json.origens.agentes).toEqual({ main: "projeto", reader: "piso" });
  expect(json.origens.skills).toEqual({ minha: "projeto", tdd: "piso" });
  const text = (await doctor(d, { HX_VANILLA_DIR: piso })).stdout;
  expect(text).toContain("agentes:   projeto: main · piso: reader");
  expect(text).toContain("skills:    projeto: minha · piso: tdd");
}, 20_000);

test("R2: fallback disponível cobre o modelo ausente", async () => {
  const r = await doctor(projeto({ main: "sumiu", extra: '[fallback_models]\nsumiu = ["m2"]\n' }));
  expect(r.falhas).toEqual([]);
  expect(r.code).toBe(0);
}, 20_000);

test("R2: chave do LLM vazia → sai 1 (e o proxy recusa a chave: outra linha)", async () => {
  const r = await doctor(projeto(), { HX_PROXY_KEY: "" });
  expect(r.code).toBe(1);
  expect(r.falhas[0]).toBe(
    "hx doctor: chave do LLM: $HX_PROXY_KEY vazia — exporte a variável ou ajuste [llm].api_key_env",
  );
  expect(r.falhas[1]).toMatch(/^hx doctor: proxy: .*rejeitou a chave \(HTTP 401\)/);
}, 20_000);

test("R2: proxy inacessível → sai 1 com a linha acionável", async () => {
  const fora = Bun.serve({ port: 0, fetch: () => new Response("") });
  const url = `http://127.0.0.1:${fora.port}/v1`;
  fora.stop(true);
  const r = await doctor(projeto({ baseUrl: url }));
  expect(r.code).toBe(1);
  expect(r.falhas).toHaveLength(1);
  expect(r.falhas[0]).toMatch(/^hx doctor: proxy: proxy inacessível em .*: suba o CLIProxy/);
}, 20_000);

test("R2: Bun abaixo de .bun-version é uma falha acionável; igual ou acima passa", () => {
  expect(bunVersionProblem("1.3.9", "1.4.0\n")).toBe(
    "Bun 1.3.9 abaixo do mínimo 1.4.0 (.bun-version): atualize com `bun upgrade`",
  );
  expect(bunVersionProblem("1.4.0", "1.4.0")).toBeNull();
  expect(bunVersionProblem("1.4.2", "1.4.0")).toBeNull();
  expect(bunVersionProblem("1.3.9", "latest")).toBeNull();
});

// SPEC-0017 C9: language server ausente do PATH é aviso, não falha (saída inalterada).
test("C9: [[lsp.servers]].command fora do PATH → aviso, código de saída 0", async () => {
  const lsp = (command: string) =>
    `[[lsp.servers]]\nname = "ts"\ncommand = ${JSON.stringify(command)}\nlanguages = [".ts"]\n`;
  const r = await doctor(projeto({ extra: lsp("hx-lsp-inexistente") }));
  expect(r.falhas).toEqual([]);
  expect(r.code).toBe(0);
  expect(r.stdout).toContain(
    "aviso: [[lsp.servers]] 'ts': comando 'hx-lsp-inexistente' não encontrado no PATH",
  );
  const json = await doctor(projeto({ extra: lsp("hx-lsp-inexistente") }), {}, true);
  expect(json.code).toBe(0);
  expect(JSON.parse(json.stdout).lsp.avisos).toHaveLength(1);
  const presente = await doctor(projeto({ extra: lsp(process.execPath) }), {}, true);
  expect(JSON.parse(presente.stdout).lsp).toEqual({
    servers: [{ name: "ts", command: process.execPath, languages: [".ts"] }],
    avisos: [],
  });
}, 30_000);

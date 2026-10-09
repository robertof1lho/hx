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

/**
 * Proxy falso: `/models` publica `m`, `m2` e `esgotado` para a chave certa; outra chave → 401.
 * `POST /chat/completions` (sondagem) responde ok, salvo `esgotado`: 429 de cota com
 * `reset_seconds`, como o CLIProxy com a cota Codex esgotada.
 */
const sondados: string[] = [];
const proxy = Bun.serve({
  port: 0,
  async fetch(req) {
    if ((req.headers.get("authorization") ?? "") !== `Bearer ${KEY}`) {
      return Response.json({ error: "Invalid API key" }, { status: 401 });
    }
    if (req.method === "POST") {
      const { model } = (await req.json()) as { model: string };
      sondados.push(model);
      if (model === "esgotado") {
        return Response.json(
          {
            error: {
              code: "model_cooldown",
              last_upstream_error: "usage_limit_reached: The usage limit has been reached",
              reset_seconds: 86400,
              reset_time: "24h0m0s",
            },
          },
          { status: 429 },
        );
      }
      return Response.json({ choices: [{ message: { content: "o" } }] });
    }
    return Response.json({ data: [{ id: "m" }, { id: "m2" }, { id: "esgotado" }] });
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

async function doctor(
  dir: string,
  env: Record<string, string> = {},
  json = false,
  flags: string[] = [],
) {
  const args = [...(json ? ["--json"] : []), ...flags];
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", ...args, "--root", dir], {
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
  return {
    code,
    stdout,
    stderr: lines.join("\n"),
    falhas: lines.filter((l) => l.startsWith("hx doctor: ")),
  };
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
    "hx doctor: verificação: nenhum comando configurado para conferir o trabalho (ex.: os testes) — rode `hx onboard` para configurar automaticamente",
  ]);
  const liberado = await doctor(projeto({ gates: "[validation]\nallow_no_gates = true\n" }));
  expect(liberado.falhas).toEqual([]);
  expect(liberado.code).toBe(0);
}, 20_000);

test("R2: modelo configurado ausente do /models → sai 1 com a dica de remapear", async () => {
  const r = await doctor(projeto({ main: "sumiu" }), {}, true);
  expect(r.code).toBe(1);
  expect(r.falhas).toEqual([
    "hx doctor: modelo: o proxy não oferece nenhum modelo de main (sumiu) — rode `hx onboard` ou troque o modelo em .hx/config.toml",
  ]);
  const json = JSON.parse(r.stdout);
  // a forma técnica (chave de config) fica no --json
  expect(json.falhas).toEqual([
    'modelo: nenhum modelo de [models].main (sumiu) existe em /models do provedor: remapeie com [models] main = "<modelo disponível>"',
  ]);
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
  expect(r.falhas).toEqual([
    "hx doctor: chave do proxy: a variável $HX_PROXY_KEY está vazia — coloque nela a chave do CLIProxy (por exemplo no arquivo .env) e rode de novo",
    "hx doctor: proxy: o CLIProxy recusou a chave — confira o valor de $HX_PROXY_KEY (o mesmo de api-keys no config do proxy)",
  ]);
}, 20_000);

test("R2: proxy inacessível → sai 1 com a linha acionável", async () => {
  const fora = Bun.serve({ port: 0, fetch: () => new Response("") });
  const url = `http://127.0.0.1:${fora.port}/v1`;
  fora.stop(true);
  const r = await doctor(projeto({ baseUrl: url }));
  expect(r.code).toBe(1);
  expect(r.falhas).toHaveLength(1);
  expect(r.falhas[0]).toBe(
    "hx doctor: proxy: o CLIProxy não respondeu — suba o CLIProxy e rode `hx doctor` de novo",
  );
  // --verbose mostra a forma técnica logo abaixo
  const v = await doctor(projeto({ baseUrl: url }), {}, false, ["--verbose"]);
  expect(v.stderr).toMatch(/ {2}detalhe: proxy: proxy inacessível em .*: suba o CLIProxy/);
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

// Sondagem de modelos (C3): cada modelo em uso recebe uma chamada mínima; o doctor diz qual está
// sem cota agora e qual reserva o hx vai usar, ou reprova quando a cadeia não tem nenhuma.
test("C3: modelo sem cota com reserva → aviso com a data e a reserva; sai 0", async () => {
  const dir = projeto({ main: "esgotado", extra: '[fallback_models]\nesgotado = ["m"]\n' });
  const r = await doctor(dir);
  expect(r.falhas).toEqual([]);
  expect(r.code).toBe(0);
  expect(r.stdout).toMatch(/sondagem: {2}\d+ modelos em .* s \(pule com --no-probe\)/);
  expect(r.stdout).toMatch(/ {2}esgotado +sem cota até \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}\n/);
  expect(r.stdout).toMatch(/ {2}m +ok\n/);
  expect(r.stdout).toMatch(
    /aviso: esgotado \(main\) sem cota até \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}; o hx vai usar m\n/,
  );
  const json = JSON.parse((await doctor(dir, {}, true)).stdout);
  expect(json.sondagem.feita).toBe(true);
  const esgotado = json.sondagem.modelos.find((p: { model: string }) => p.model === "esgotado");
  expect(esgotado.status).toBe("sem cota");
  expect(esgotado.resetAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect(json.sondagem.avisos).toEqual([
    { modelo: "esgotado", donos: ["[models].main"], status: "sem cota", usa: "m" },
  ]);
}, 20_000);

test("C3: modelo sem cota e sem reserva → falha simples com a ação; sai 1", async () => {
  const r = await doctor(projeto({ main: "esgotado" }));
  expect(r.code).toBe(1);
  expect(r.falhas).toHaveLength(1);
  expect(r.falhas[0]).toMatch(
    /^hx doctor: modelo: esgotado \(main\) sem cota até \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}; sem alternativa — rode `hx onboard` ou troque o modelo em \.hx\/config\.toml$/,
  );
}, 20_000);

test("C3: --no-probe e --offline pulam a sondagem (nenhuma chamada de modelo)", async () => {
  const dir = projeto({ main: "esgotado" });
  for (const flag of ["--no-probe", "--offline"]) {
    const antes = sondados.length;
    const r = await doctor(dir, {}, false, [flag]);
    expect(sondados.length).toBe(antes);
    expect(r.stdout).toContain(`sondagem:  pulada (${flag})`);
    expect(r.code).toBe(0);
  }
}, 20_000);

test("C1: projeto do hx init (sem [models] próprio além do template) não tem modelo sem cadeia", async () => {
  const { configTemplate } = await import("../../src/cli-commands/init.ts");
  const { detectStack } = await import("../../src/cli-commands/project-template.ts");
  const d = mkdtempSync(join(tmpdir(), "hx-init-doctor-"));
  mkdirSync(join(d, ".hx"), { recursive: true });
  const toml = configTemplate(d, "v0.0.0", "local", detectStack(d), "linux").replace(
    "[llm]\n",
    `[llm]\nbase_url = "${PROXY_URL}"\n`,
  );
  writeFileSync(join(d, ".hx", "config.toml"), `${toml}\n${GATES}`);
  // os perfis do piso (juízes no gpt-5.6-terra, leitor no gpt-oss…) entram como num projeto novo
  const r = await doctor(d, { HX_VANILLA_DIR: join(import.meta.dir, "..", "..", ".ai") }, true, [
    "--no-probe",
  ]);
  const json = JSON.parse(r.stdout);
  expect(json.modelos.main).toBe("claude-sonnet-5-5");
  expect(json.agentes).toContain("reviewer");
  expect(json.fallback.semCadeia).toEqual([]);
  const txt = await doctor(d, { HX_VANILLA_DIR: join(import.meta.dir, "..", "..", ".ai") }, false, [
    "--no-probe",
  ]);
  expect(txt.stdout).toContain("fallback:  todos os modelos em uso têm cadeia");
  // ADR-0030 (emenda 2026-10-09): projeto novo sai com family_guard = "prefer", dito em pt-BR
  expect(json.familyGuard).toBe("prefer");
  expect(txt.stdout).toMatch(
    /juízes: {4}preferem outra família de modelo; .*family_guard = "prefer"/,
  );
}, 30_000);

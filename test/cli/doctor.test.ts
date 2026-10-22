// SPEC-0014 R2: `hx doctor` sai ≠ 0 numa máquina que não está pronta — portões vazios (salvo
// `[validation] allow_no_gates = true`), modelo configurado ausente do `/models`, chave do LLM
// vazia, proxy inacessível, Bun abaixo de `.bun-version` — com uma linha acionável por falha.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

test("zero portões com teste detectável → a linha nomeia o comando e o config a acrescentar", async () => {
  const d = projeto({ gates: "" });
  writeFileSync(join(d, "package.json"), JSON.stringify({ scripts: { test: "node t.js" } }));
  writeFileSync(join(d, "package-lock.json"), "{}");
  const r = await doctor(d);
  expect(r.code).toBe(1);
  expect(r.falhas).toEqual([
    'hx doctor: verificação: nenhum comando configurado para conferir o trabalho — o hx detectou `npm run test`: rode `hx onboard` ou acrescente em .hx/config.toml [[validation.gates]] name = "testes" cmd = "npm run test"',
  ]);
}, 20_000);

test("gatesProblem: sem detecção mantém o texto; com detecção lista todos os portões", async () => {
  const { gatesProblem } = await import("../../src/cli-commands/doctor-models.ts");
  expect(gatesProblem().simples).toContain("rode `hx onboard` para configurar automaticamente");
  const p = gatesProblem([
    { name: "tipos", cmd: "bun run typecheck" },
    { name: "testes", cmd: "bun test" },
  ]);
  expect(p.simples).toContain("o hx detectou `bun run typecheck`, `bun test`");
  expect(p.simples).toContain(
    '[[validation.gates]] name = "tipos" cmd = "bun run typecheck" [[validation.gates]] name = "testes" cmd = "bun test"',
  );
  expect(p.tecnico).toContain("allow_no_gates = true");
});

test("R2: modelo configurado ausente do /models → sai 1 com a dica de remapear", async () => {
  const r = await doctor(projeto({ main: "sumiu" }), {}, true);
  expect(r.code).toBe(1);
  expect(r.falhas).toEqual([
    "hx doctor: modelo: o endpoint de LLM não oferece nenhum modelo de main (sumiu) — rode `hx onboard` ou troque o modelo em .hx/config.toml",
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

test("R2: chave do LLM vazia → sai 1 com a linha da variável, sem a do 401 que ela causa", async () => {
  // as linhas nomeiam o endpoint configurado, nunca a ferramenta do proxy
  const r = await doctor(projeto(), { HX_PROXY_KEY: "" });
  expect(r.code).toBe(1);
  expect(r.falhas).toEqual([
    `hx doctor: chave do LLM: a variável $HX_PROXY_KEY está vazia — coloque nela a chave do endpoint de LLM (${PROXY_URL}) (por exemplo no arquivo .env) ou troque a variável em [llm].api_key_env, e rode de novo`,
  ]);
  expect(r.stderr).not.toContain("CLIProxy");
}, 20_000);

test("Q4: as linhas do endpoint nunca nomeiam o CLIProxy, nem com o base_url padrão", async () => {
  const { keyProblem, proxyProblem } = await import("../../src/cli-commands/doctor-models.ts");
  for (const base of ["http://127.0.0.1:8317/v1", "https://api.openai.com/v1"]) {
    const ps = [
      keyProblem("OPENAI_API_KEY", base),
      proxyProblem("config", "x", "OPENAI_API_KEY", base),
      proxyProblem("provider", "endpoint de LLM inacessível em x", "OPENAI_API_KEY", base),
      proxyProblem("provider", "HTTP 502", "OPENAI_API_KEY", base),
    ];
    for (const p of ps) {
      expect(`${p.simples} ${p.tecnico}`).not.toMatch(/cliproxy/i);
      expect(p.simples).toContain(`o endpoint de LLM (${base})`);
    }
    expect(ps[1]?.simples).toContain("recusou a chave em $OPENAI_API_KEY");
    expect(ps[2]?.simples).toContain(
      base.includes("127.0.0.1")
        ? "nada escuta em 127.0.0.1:8317"
        : "não respondeu — confira [llm].base_url",
    );
  }
});

test("R2: proxy inacessível → sai 1 com a linha acionável", async () => {
  const fora = Bun.serve({ port: 0, fetch: () => new Response("") });
  const porta = fora.port;
  const url = `http://127.0.0.1:${porta}/v1`;
  fora.stop(true);
  const r = await doctor(projeto({ baseUrl: url }));
  expect(r.code).toBe(1);
  expect(r.falhas).toHaveLength(1);
  expect(r.falhas[0]).toBe(
    `hx doctor: llm: nada escuta em 127.0.0.1:${porta}, onde está o endpoint de LLM (${url}) — o servidor do endpoint não está rodando: suba-o (ou declare o comando que o sobe em [llm].start_cmd, e o hx o sobe sozinho) e rode \`hx doctor\` de novo`,
  );
  // --verbose mostra a forma técnica logo abaixo
  const v = await doctor(projeto({ baseUrl: url }), {}, false, ["--verbose"]);
  expect(v.stderr).toMatch(
    / {2}detalhe: llm: endpoint de LLM inacessível em .*: confira \[llm\]\.base_url/,
  );
  expect(v.stderr).not.toContain("CLIProxy");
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

// Provedor de fora do CLIProxy: um endpoint que só serve dois modelos (OpenAI-like).
const outro = Bun.serve({
  port: 0,
  async fetch(req) {
    if ((req.headers.get("authorization") ?? "") !== `Bearer ${KEY}`) {
      return Response.json({ error: "Invalid API key" }, { status: 401 });
    }
    if (req.method === "POST") return Response.json({ choices: [{ message: { content: "o" } }] });
    return Response.json({ data: [{ id: "gpt-4.1" }, { id: "gpt-4.1-mini" }] });
  },
});
afterAll(() => outro.stop(true));
const OUTRO_URL = `http://127.0.0.1:${outro.port}/v1`;
const AI = join(import.meta.dir, "..", "..", ".ai");

test("Q1: hx init com --llm-url/--model/--judge-model passa no doctor contra um endpoint com só esses dois modelos", async () => {
  const { initProject } = await import("../../src/cli-commands/init.ts");
  const d = join(mkdtempSync(join(tmpdir(), "hx-q1-")), "p");
  const prev = process.env.HX_VANILLA_DIR;
  const log = console.log;
  process.env.HX_VANILLA_DIR = AI;
  console.log = () => undefined;
  try {
    await initProject(d, {
      offline: true,
      hasAiJail: false,
      platform: "linux",
      provider: {
        llmUrl: OUTRO_URL,
        llmKeyEnv: "OPENAI_API_KEY",
        model: "gpt-4.1",
        judgeModel: "gpt-4.1-mini",
      },
    });
  } finally {
    console.log = log;
    process.env.HX_VANILLA_DIR = prev;
  }
  const cfgPath = join(d, ".hx", "config.toml");
  writeFileSync(cfgPath, `${readFileSync(cfgPath, "utf8")}\n${GATES}`);
  const r = await doctor(d, { HX_VANILLA_DIR: AI, HX_PROXY_KEY: "", OPENAI_API_KEY: KEY }, true);
  expect(r.falhas).toEqual([]);
  expect(r.code).toBe(0);
  const json = JSON.parse(r.stdout);
  expect(json.llm).toEqual({ baseUrl: OUTRO_URL, apiKeyEnv: "OPENAI_API_KEY" });
  expect(json.modelosAusentes).toEqual([]);
  expect(json.agentes).toContain("reviewer");
}, 30_000);

/** Projeto no endpoint `outro` com um juiz (`avoid_family: implementer`) e o modelo dado. */
function projetoJuiz(opts: { main: string; judge?: string; baseUrl?: string }) {
  const d = projeto({ main: opts.main, baseUrl: opts.baseUrl ?? OUTRO_URL });
  writeFileSync(
    join(d, ".ai", "agents", "reviewer.md"),
    `---\nname: reviewer\ndescription: r\n${opts.judge ? `model: ${opts.judge}\n` : ""}avoid_family: implementer\n---\nr\n`,
  );
  return d;
}

test("Q3: um modelo só para tudo → o doctor aponta o juiz sem modelo permitido e as saídas", async () => {
  const r = await doctor(projetoJuiz({ main: "gpt-4.1" }), {}, false, ["--no-probe"]);
  expect(r.code).toBe(1);
  expect(r.falhas).toEqual([
    'hx doctor: juízes: reviewer sem modelo permitido — o juiz precisa de um modelo diferente de gpt-4.1 (main), de preferência de outra família; mapeie-os em [models.profiles] (ex.: reviewer = "<outro modelo>"), declare famílias em [model_families] ou desligue a revisão (hx run --no-review ou [validation] review_enabled = false)',
  ]);
}, 20_000);

test("Q3: família do main desconhecida → juízes bloqueados (implementer_family_unknown)", async () => {
  const d = projetoJuiz({ main: "m", judge: "m2", baseUrl: PROXY_URL });
  const r = await doctor(d, {}, true, ["--no-probe"]);
  expect(r.code).toBe(1);
  expect(r.falhas).toHaveLength(1);
  expect(r.falhas[0]).toContain("a família de m (main) é desconhecida");
  expect(JSON.parse(r.stdout).falhas[0]).toContain("implementer_family_unknown");
}, 20_000);

test("Q3: strict com juiz da mesma família → falha; prefer aceita (degradado); revisão desligada pula", async () => {
  const strict = projetoJuiz({ main: "gpt-4.1", judge: "gpt-4.1-mini" });
  // family_guard mora em [models]: o config é montado à mão
  writeFileSync(
    join(strict, "config.toml"),
    `[models]\nmain = "gpt-4.1"\nfamily_guard = "strict"\n[operations]\nbackend = "local"\n[llm]\nbase_url = "${OUTRO_URL}"\n${GATES}`,
  );
  const r = await doctor(strict, {}, false, ["--no-probe"]);
  expect(r.code).toBe(1);
  expect(r.falhas[0]).toContain(
    'com family_guard = "strict" o juiz precisa de um modelo de outra família',
  );
  const prefer = await doctor(projetoJuiz({ main: "gpt-4.1", judge: "gpt-4.1-mini" }), {}, false, [
    "--no-probe",
  ]);
  expect(prefer.falhas).toEqual([]);
  const semRevisao = projetoJuiz({ main: "gpt-4.1" });
  writeFileSync(
    join(semRevisao, "config.toml"),
    `[models]\nmain = "gpt-4.1"\n[operations]\nbackend = "local"\n[llm]\nbase_url = "${OUTRO_URL}"\n[validation]\nreview_enabled = false\n[[validation.gates]]\nname = "ok"\ncmd = "true"\n`,
  );
  const off = await doctor(semRevisao, {}, false, ["--no-probe"]);
  expect(off.falhas).toEqual([]);
  expect(off.code).toBe(0);
}, 30_000);

// ADR-0030, emenda 2026-10-14: `family_guard = "model"` aceita juiz da família do main, nunca o
// próprio main; a linha `juízes:` diz o modo em pt-BR.
test("Q3: model aceita juiz da mesma família; o próprio main continua bloqueado", async () => {
  const cfgModel = (judge?: string) => {
    const d = projetoJuiz({ main: "gpt-4.1", ...(judge ? { judge } : {}) });
    writeFileSync(
      join(d, "config.toml"),
      `[models]\nmain = "gpt-4.1"\nfamily_guard = "model"\n[operations]\nbackend = "local"\n[llm]\nbase_url = "${OUTRO_URL}"\n${GATES}`,
    );
    return d;
  };
  const ok = await doctor(cfgModel("gpt-4.1-mini"), {}, false, ["--no-probe"]);
  expect(ok.falhas).toEqual([]);
  expect(ok.stdout).toMatch(
    /juízes: {4}seguem a cadeia de modelos na ordem .*family_guard = "model"/,
  );
  const mesmo = await doctor(cfgModel(), {}, false, ["--no-probe"]);
  expect(mesmo.code).toBe(1);
  expect(mesmo.falhas[0]).toContain(
    'com family_guard = "model" o juiz precisa de um modelo de família conhecida diferente de gpt-4.1 (main)',
  );
}, 30_000);

test("Q7: o doctor acha o ai-jail instalado em $HX_HOME/bin pelo hx setup --sandbox, sem PATH", async () => {
  const { installAiJail } = await import("../../src/cli-commands/sandbox-install.ts");
  const { fakeFetch, fixture } = await import("../cli-commands/fake-ai-jail.ts");
  const home = mkdtempSync(join(tmpdir(), "hx-home-doctor-"));
  const { tarball, sha } = fixture();
  const r = await installAiJail({
    platform: "linux",
    arch: "x64",
    which: () => "/usr/bin/bwrap",
    fetch: fakeFetch(tarball, sha).fetch,
    binDir: join(home, "bin"),
  });
  expect(r.ok).toBe(true);
  const d = projeto();
  writeFileSync(
    join(d, "config.toml"),
    readFileSync(join(d, "config.toml"), "utf8").replace('backend = "local"', 'backend = "jail"'),
  );
  // PATH sem o ai-jail do operador: só a cópia de $HX_HOME/bin
  const out = await doctor(d, { HX_HOME: home, PATH: "/usr/bin:/bin" }, false, ["--no-probe"]);
  expect(out.stdout).not.toContain("ai-jail: ausente");
  expect(out.stdout).toContain("ai-jail:   1.21.0 (validada)");
}, 30_000);

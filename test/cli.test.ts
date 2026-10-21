import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
// paridade: reference/tests/test_cli_surface.py (subconjunto — sem TUI)
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const BUN = process.execPath; // o binário bun em execução — não depende do $PATH
// Cada teste sobe um ou mais `hx` frios (bun run src/cli.ts); com a máquina em carga 20–30 isso
// passa dos 5 s padrão. Teto explícito e generoso: lentidão não é falha, saída errada é.
setDefaultTimeout(30_000);

// SPEC-0013 Q54.5: o journal do CLIProxy mostrava 401 em trios (`GET /models`, `POST
// /chat/completions`, `GET /models`) a cada `bun test` — eram estes testes, que sobem `hx` com
// `HX_PROXY_KEY=invalida` sem `base_url` e caíam no proxy real (os `doctor`, com a chave real,
// somavam dezenas de `GET /models`). O proxy falso responde 401 como o CLIProxy e conta os hits.
const proxyHits: { path: string; auth: string }[] = [];
// SPEC-0014 R2: o doctor reprova chave vazia, proxy que rejeita a chave e modelo ausente do
// `/models`. Com a chave `doctor-ok` o proxy falso publica o modelo `m` dos projetos de teste.
const DOCTOR_KEY = "doctor-ok";
const DOCTOR_ENV = { ...process.env, HX_PROXY_KEY: DOCTOR_KEY };
const fakeProxy = Bun.serve({
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    const auth = req.headers.get("authorization") ?? "";
    proxyHits.push({ path, auth });
    if (auth === `Bearer ${DOCTOR_KEY}` && path.endsWith("/models")) {
      return Response.json({ data: [{ id: "m" }] });
    }
    // sondagem do doctor: o modelo responde
    if (auth === `Bearer ${DOCTOR_KEY}` && path.endsWith("/chat/completions")) {
      return Response.json({ choices: [{ message: { content: "o" } }] });
    }
    return Response.json({ error: "Invalid API key" }, { status: 401 });
  },
});
afterAll(() => fakeProxy.stop(true));
const FAKE_PROXY_URL = `http://127.0.0.1:${fakeProxy.port}/v1`;

/**
 * `hx doctor --json` com stdout e stderr lidos junto com a saída. IDLE.1 falhou sob carga com
 * `JSON.parse("")`: o filho não escreveu nada e o teste não dizia por quê (código, sinal, stderr).
 * Um filho morto (SIGKILL do OOM, 137) agora falha com a causa na mensagem.
 */
async function doctorJson(dir: string): Promise<Record<string, unknown>> {
  const p = Bun.spawn([BUN, "run", CLI, "doctor", "--json", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  if (!out.trim()) {
    throw new Error(
      `hx doctor --json sem stdout: exit=${code} signal=${p.signalCode ?? "-"} stderr=${err.slice(-1500)}`,
    );
  }
  return JSON.parse(out) as Record<string, unknown>;
}

function projeto(backend = "local"): string {
  const d = mkdtempSync(join(tmpdir(), "hx-cli-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(join(d, ".ai", "agents", "main.md"), "---\nname: main\ndescription: d\n---\np\n");
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: d\n---\np\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    `[models]\nmain = "m"\n[operations]\nbackend = "${backend}"\n[validation]\n[[validation.gates]]\nname = "ok"\ncmd = "true"\n[mcp]\nmax_session_usd = 1.5\nmax_session_tokens = 2000\nmax_workflow_calls = 3\n[llm]\nbase_url = "${FAKE_PROXY_URL}"\n`,
  );
  return d;
}

test("Q56.7 (A57): .mcp.json roda o servidor FORA do ai-jail — cada run aplica o próprio jail", () => {
  // Antes (SPEC-0011 F37) o servidor inteiro ia para o jail: os runs ficavam aninhados num jail
  // sem rede/chave e o ai-jail regravava o .ai-jail do repo. A garantia "não executa sem sandbox"
  // segue no backend de cada run (jail por padrão, falha fechado — Q31).
  const example = JSON.parse(readFileSync(join(import.meta.dir, "..", ".mcp.json"), "utf8"));
  expect(example).toEqual({
    mcpServers: {
      hx: { command: "bun", args: ["--env-file=.env", "src/cli.ts", "mcp"], cwd: "." },
    },
  });
});

test("hx check roda os portões e devolve 0 se verdes", async () => {
  // backend local: o teste é dos portões; com jail, o check exige ai-jail (D11).
  const dir = projeto();
  const proc = Bun.spawn([BUN, "run", CLI, "check", "--root", dir], { stdout: "pipe" });
  expect(await proc.exited).toBe(0);
  expect(await new Response(proc.stdout).text()).toContain("ok=ok");
}, 15_000);

test("hx doctor imprime a fiação sem lançar", async () => {
  const dir = projeto();
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await proc.exited).toBe(0);
  const out = await new Response(proc.stdout).text();
  expect(out).toContain("modelos:");
  expect(out).toContain("llm:");
  expect(out).toContain("workflows:");
  expect(out).toContain("mcp:");
  expect(out).toContain("operations: backend=local");
  expect(out).toContain("mcp server: fora do jail (plano de controle, Q56)");
  expect(out).toContain("mcp runs: destacados (hx_start)");
});

test("Q06.6: hx doctor lista modelo configurado sem preço", async () => {
  const dir = projeto(); // models.main = "m", fora do catálogo e sem [prices]
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await proc.exited).toBe(0);
  const out = await new Response(proc.stdout).text();
  expect(out).toMatch(/preços:.*sem preço: m\b/);
  // ADR-0048: $HX_HOME dos testes não tem pricing.json → o doctor manda atualizar (sem reprovar).
  expect(out).toContain("aviso: pricing.json ausente");
  const pj = Bun.spawn([BUN, "run", CLI, "doctor", "--json", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await pj.exited).toBe(0);
  const json = JSON.parse(await new Response(pj.stdout).text());
  expect(json.precos.semPreco).toContain("m");
  expect(json.precos.catalogo).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(json.precos.avisoCache).toMatch(/rode hx prices update/);
});

test("Q54.7: hx doctor avisa modelo em uso sem cadeia de fallback", async () => {
  const dir = projeto(); // models.main = "m", sem [fallback_models] para ele
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await proc.exited).toBe(0);
  expect(await new Response(proc.stdout).text()).toMatch(/fallback:.*sem cadeia: m\b/);
  const pj = Bun.spawn([BUN, "run", CLI, "doctor", "--json", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await pj.exited).toBe(0);
  expect(JSON.parse(await new Response(pj.stdout).text()).fallback.semCadeia).toEqual(["m"]);
});

test("hx doctor mostra observabilidade e cota", async () => {
  const dir = projeto();
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await proc.exited).toBe(0);
  const out = await new Response(proc.stdout).text();
  expect(out).toContain("observabilidade:");
  expect(out).toContain("cota:");
});

test("hx run: flag antes da tarefa não vira a tarefa; erro de proxy é limpo", async () => {
  const dir = projeto();
  const proc = Bun.spawn(
    [
      BUN,
      "run",
      CLI,
      "run",
      "--budget-usd",
      "0.10",
      "minha tarefa real",
      "--root",
      dir,
      "--no-review",
    ],
    { stdout: "pipe", stderr: "pipe", env: { ...process.env, HX_PROXY_KEY: "invalida" } },
  );
  const code = await proc.exited;
  const out = await new Response(proc.stdout).text();
  const err = await new Response(proc.stderr).text();
  expect(code).toBe(1);
  expect(`${err}${out}`).toContain('"task":"minha tarefa real"'); // #4: não pegou "0.10"
  expect(out).toContain('"outcome": "halted_llm_error"'); // #6: sem stack crua
});

test("Q54.5: hx run com chave inválida bate no proxy falso, nunca no real", async () => {
  const dir = projeto();
  const before = proxyHits.length;
  const proc = Bun.spawn([BUN, "run", CLI, "run", "tarefa", "--root", dir, "--no-review"], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HX_PROXY_KEY: "invalida" },
  });
  expect(await proc.exited).toBe(1);
  const hits = proxyHits.slice(before);
  expect(hits.length).toBeGreaterThan(0);
  expect(hits.every((h) => h.auth === "Bearer invalida")).toBe(true);
});

test("hx run --agentic usa o modo orquestrador-é-o-modelo", async () => {
  const dir = projeto();
  const proc = Bun.spawn([BUN, "run", CLI, "run", "faça algo", "--root", dir, "--agentic"], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HX_PROXY_KEY: "invalida" },
  });
  const code = await proc.exited;
  const out = `${await new Response(proc.stderr).text()}${await new Response(proc.stdout).text()}`;
  expect(out).toContain("agentic_run_start"); // entrou no caminho agêntico
  expect(code).toBe(1); // proxy inválido → não completa
});

test("hx sem subcomando entra na TUI (sem TTY: sai limpo, código 0) ", async () => {
  const dir = projeto();
  const proc = Bun.spawn([BUN, "run", CLI, "--root", dir], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HX_PROXY_KEY: "invalida" },
  });
  proc.stdin.end(); // EOF imediato → Ink encerra
  const code = await proc.exited;
  const out = `${await new Response(proc.stdout).text()}${await new Response(proc.stderr).text()}`;
  expect(out).not.toContain("uso: hx run | check | doctor");
  expect(code).toBe(0);
});

test("hx --headless '<tarefa>' roda o caminho headless (proxy inválido → halted_llm_error)", async () => {
  const dir = projeto();
  const proc = Bun.spawn(
    [BUN, "run", CLI, "--headless", "minha tarefa headless", "--root", dir, "--no-review"],
    { stdout: "pipe", stderr: "pipe", env: { ...process.env, HX_PROXY_KEY: "invalida" } },
  );
  const code = await proc.exited;
  const out = `${await new Response(proc.stderr).text()}${await new Response(proc.stdout).text()}`;
  expect(out).toContain('"task":"minha tarefa headless"');
  expect(out).toContain('"outcome": "halted_llm_error"');
  expect(code).toBe(1);
});

test("Q56.1: hx run --run-id <id> grava o run com esse id (o MCP o devolve antes do processo terminar)", async () => {
  const dir = projeto();
  const proc = Bun.spawn(
    [BUN, "run", CLI, "run", "--run-id", "20261005T230500-def456", "tarefa com id", "--root", dir],
    { stdout: "pipe", stderr: "pipe", env: { ...process.env, HX_PROXY_KEY: "invalida" } },
  );
  await proc.exited;
  const out = `${await new Response(proc.stderr).text()}${await new Response(proc.stdout).text()}`;
  expect(out).toContain('"runId": "20261005T230500-def456"');
  expect(out).toContain('"task":"tarefa com id"');
  expect(existsSync(join(dir, ".ai", "runs", "20261005T230500-def456", "events.jsonl"))).toBe(true);
});

test("hx doctor --json imprime JSON estruturado", async () => {
  const dir = projeto();
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", "--json", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await proc.exited).toBe(0);
  const out = await new Response(proc.stdout).text();
  const data = JSON.parse(out);
  expect(typeof data).toBe("object");
  expect(data).not.toBeNull();
});

test("hx doctor --json contém todos os campos esperados", async () => {
  const dir = projeto();
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", "--json", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await proc.exited).toBe(0);
  const out = await new Response(proc.stdout).text();
  const data = JSON.parse(out);
  expect(data).toHaveProperty("modelos");
  expect(data).toHaveProperty("llm");
  expect(data).toHaveProperty("agentes");
  expect(data).toHaveProperty("skills");
  expect(data).toHaveProperty("tools");
  expect(data).toHaveProperty("gates");
  expect(data).toHaveProperty("workflows");
  expect(data).toHaveProperty("mcp");
  expect(data).toHaveProperty("operations");
  expect(data.operations.backend).toBe("local");
  expect(data.mcp).toEqual({ maxSessionUsd: 1.5, maxSessionTokens: 2000, maxWorkflowCalls: 3 });
  expect(data).toHaveProperty("observabilidade");
  expect(data).toHaveProperty("cota");
  expect(data).toHaveProperty("proxy");
  expect(data).toHaveProperty("workers");
  expect(data.workers).toEqual({ configured: false, profiles: [] });
});

// SPEC-0012 F40: doctor mostra título/resumo/diagnósticos do contrato de design,
// nunca o corpo das seções.
test("F40: hx doctor sem .ai/design.md informa ausência", async () => {
  const dir = projeto();
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await proc.exited).toBe(0);
  expect(await new Response(proc.stdout).text()).toContain("design:    (ausente)");
});

test("F40: hx doctor com design.md inválido lista diagnósticos sem imprimir o corpo", async () => {
  const dir = projeto();
  writeFileSync(
    join(dir, ".ai", "design.md"),
    "# Sóbrio\n\n## Direção visual\nfocada\n\n## Inventado\nSEGREDO-DO-CORPO\n",
  );
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await proc.exited).toBe(0);
  const out = await new Response(proc.stdout).text();
  expect(out).toContain("design:    Sóbrio — focada");
  expect(out).toContain("unknown_section");
  expect(out).not.toContain("SEGREDO-DO-CORPO");

  const json = Bun.spawn([BUN, "run", CLI, "doctor", "--json", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await json.exited).toBe(0);
  const parsed = JSON.parse(await new Response(json.stdout).text());
  expect(parsed.design.present).toBe(true);
  expect(parsed.design.title).toBe("Sóbrio");
  expect(parsed.design.diagnostics.map((d: { code: string }) => d.code)).toContain(
    "unknown_section",
  );
});

// SPEC-0013 Q43.3: doctor checa o ai-memory quando [memory] está ligado.
test("Q43.3 hx doctor reporta ai-memory inalcançável e token ausente", async () => {
  const dir = projeto();
  writeFileSync(
    join(dir, "config.toml"),
    `${readFileSync(join(dir, "config.toml"), "utf8")}[memory]\nenabled = true\nurl = "http://127.0.0.1:9"\ntoken_env = "HX_Q43_TOKEN_AUSENTE"\n`,
  );
  const pj = Bun.spawn([BUN, "run", CLI, "doctor", "--json", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await pj.exited).toBe(0);
  const json = JSON.parse(await new Response(pj.stdout).text());
  expect(json.memoria).toMatchObject({
    enabled: true,
    url: "http://127.0.0.1:9",
    reachable: false,
    tokenEnv: "HX_Q43_TOKEN_AUSENTE",
    tokenPresent: false,
  });
  const p = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await p.exited).toBe(0);
  expect(await new Response(p.stdout).text()).toMatch(/ai-memory:.*inalcançável/);
});

// SPEC-0013 Q43.5: sem [memory].project o hx usa o nome da pasta — num worktree, o nome do
// worktree; o servidor ai-memory não consegue casar isso com o projeto real.
async function doctorMemoria(memoryToml: string) {
  const dir = projeto("local");
  writeFileSync(
    join(dir, "config.toml"),
    `${readFileSync(join(dir, "config.toml"), "utf8")}${memoryToml}`,
  );
  const pj = Bun.spawn([BUN, "run", CLI, "doctor", "--json", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await pj.exited).toBe(0);
  const json = JSON.parse(await new Response(pj.stdout).text());
  const p = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await p.exited).toBe(0);
  return { memoria: json.memoria, texto: await new Response(p.stdout).text(), dir };
}

test("Q43.5 hx doctor avisa quando [memory] está ligado sem [memory].project", async () => {
  const { memoria, texto, dir } = await doctorMemoria(
    '[memory]\nenabled = true\nurl = "http://127.0.0.1:9"\n',
  );
  expect(memoria.projectExplicit).toBe(false);
  expect(memoria.avisos.join("\n")).toMatch(/\[memory\]\.project.*nome da pasta.*worktree/);
  expect(texto).toMatch(/aviso:.*\[memory\]\.project/);
  expect(memoria.project).toBe(basename(dir));
});

test("Q43.5 com [memory].project explícito (ou [memory] desligado) não há aviso de projeto", async () => {
  const explicito = await doctorMemoria(
    '[memory]\nenabled = true\nurl = "http://127.0.0.1:9"\nproject = "hx"\n',
  );
  expect(explicito.memoria.projectExplicit).toBe(true);
  expect(explicito.memoria.avisos.join("\n")).not.toMatch(/\[memory\]\.project/);
  expect(explicito.texto).not.toMatch(/aviso:.*\[memory\]\.project/);
  const desligado = await doctorMemoria("");
  expect(desligado.memoria.avisos).toEqual([]);
});

// SPEC-0013 Q49.5: ligada sem projeto explícito, a memória fica DESLIGADA nas runs (o nome da
// pasta misturaria repositórios, ADR-0022 item 4); o doctor mostra isso no texto e no JSON.
test("Q49.5 hx doctor mostra a memória desligada sem [memory].project e o perfil", async () => {
  const sem = await doctorMemoria('[memory]\nenabled = true\nurl = "http://127.0.0.1:9"\n');
  expect(sem.memoria.active).toBe(false);
  expect(sem.memoria.avisos.join("\n")).toMatch(/DESLIGADA nas runs/);
  expect(sem.texto).toMatch(/ai-memory:.*DESLIGADA: sem \[memory\]\.project/);
  const com = await doctorMemoria(
    '[memory]\nenabled = true\nurl = "http://127.0.0.1:9"\nproject = "hx"\nprofile = "lean"\n',
  );
  expect(com.memoria).toMatchObject({ active: true, profile: "lean" });
  expect(com.texto).not.toMatch(/DESLIGADA/);
  expect(com.texto).toMatch(/perfil=lean/);
});

// Trilha M2: o doctor mostra o contrato resolvido (rota do /hook) e a alcançabilidade, e avisa
// quando o servidor está fora (as observações não serão gravadas).
test("M2.14 hx doctor mostra a rota /hook resolvida e avisa quando o ai-memory está fora", async () => {
  const { memoria, texto } = await doctorMemoria(
    '[memory]\nenabled = true\nurl = "http://127.0.0.1:9"\nproject = "hx"\n',
  );
  expect(memoria.contrato.route).toMatch(/^POST \/hook\?event=.*agent=hx/);
  expect(memoria.contrato.events).toContain("session-start");
  expect(memoria.reachable).toBe(false);
  expect(memoria.avisos.join("\n")).toMatch(/inalcançável.*memory_export_failed/);
  expect(texto).toMatch(/contrato: POST \/hook/);
});

test("M2.15 hx doctor reporta alcançável via /healthz com servidor falso", async () => {
  const server = Bun.serve({ port: 0, fetch: () => Response.json({ status: "ok" }) });
  try {
    const { memoria, texto } = await doctorMemoria(
      `[memory]\nenabled = true\nurl = "http://127.0.0.1:${server.port}"\nproject = "hx"\n`,
    );
    expect(memoria.reachable).toBe(true);
    expect(memoria.avisos.join("\n")).not.toMatch(/inalcançável/);
    expect(texto).toMatch(/alcançável/);
  } finally {
    server.stop(true);
  }
});

test("Q10.1: doctor lista eager skills ausentes por perfil, exit ≠ 0", async () => {
  const dir = projeto();
  writeFileSync(
    join(dir, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\neager_skills: inexistente\n---\np\n",
  );
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await proc.exited).not.toBe(0);
  const out = await new Response(proc.stdout).text();
  expect(out).toMatch(/eager ausentes:.*main → inexistente/);
  const pj = Bun.spawn([BUN, "run", CLI, "doctor", "--json", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await pj.exited).not.toBe(0);
  const json = JSON.parse(await new Response(pj.stdout).text());
  expect(json.eagerAusentes).toEqual([{ agent: "main", skill: "inexistente" }]);
}, 15_000);

test("Q10.4: doctor avisa se .ai/runs está rastreado pelo git", async () => {
  const dir = projeto();
  mkdirSync(join(dir, ".ai", "runs", "r1"), { recursive: true });
  writeFileSync(join(dir, ".ai", "runs", "r1", "report.json"), "{}");
  const git = (...a: string[]) =>
    Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: dir });
  git("init", "-q");
  const before = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  await before.exited;
  expect(await new Response(before.stdout).text()).not.toContain(".ai/runs rastreado");
  git("add", ".ai/runs");
  git("commit", "-qm", "runs");
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  await proc.exited;
  expect(await new Response(proc.stdout).text()).toContain(".ai/runs rastreado pelo git");
}, 15_000);

// SPEC-0013 Q28.1: `yolo` exige `--unsafe-yolo` e deixa aviso no report.
function projetoSemProxy(): string {
  const dir = projeto();
  writeFileSync(
    join(dir, "config.toml"),
    readFileSync(join(dir, "config.toml"), "utf8").replace(
      /base_url = "[^"]+"/,
      'base_url = "http://127.0.0.1:9/v1"',
    ),
  );
  return dir;
}

test("Q28.1: yolo sem --unsafe-yolo é recusado; com a flag, o report tem warnings: [yolo]", async () => {
  const dir = projetoSemProxy();
  const refused = Bun.spawn([BUN, "run", CLI, "run", "tarefa", "--yolo", "--root", dir], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(await refused.exited).toBe(2);
  expect(await new Response(refused.stderr).text()).toContain("--unsafe-yolo");

  const ok = Bun.spawn(
    [BUN, "run", CLI, "run", "tarefa", "--yolo", "--unsafe-yolo", "--root", dir],
    { stdout: "pipe", stderr: "pipe" },
  );
  await ok.exited; // proxy inexistente → halted, mas com report.json
  const runs = readdirSync(join(dir, ".ai", "runs"));
  expect(runs.length).toBe(1);
  const report = JSON.parse(
    readFileSync(join(dir, ".ai", "runs", runs[0] ?? "", "report.json"), "utf8"),
  );
  expect(report.warnings).toEqual(["yolo", "unsandboxed_run"]);
}, 30_000);

// A2.1: doctor com backend jail e sem ai-jail não lança: avisa e segue listando o diagnóstico.
// ADR-0027 / SPEC-0014 W6: symlinks into a PATH-only bin dir need admin on Windows; ai-jail is Linux-only (ADR-0027).
test.skipIf(process.platform === "win32")(
  "A2.1: doctor com jail e sem ai-jail imprime a linha clara, sai != 0 e continua",
  async () => {
    const dir = projeto("jail");
    const bin = mkdtempSync(join(tmpdir(), "hx-nojail-"));
    const git = Bun.which("git");
    if (git) symlinkSync(git, join(bin, "git"));
    const proc = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, PATH: bin },
    });
    const code = await proc.exited;
    const out = await new Response(proc.stdout).text();
    expect(code).not.toBe(0);
    expect(out).toContain('ai-jail: ausente — instale ou declare [operations].backend = "local"');
    expect(out).toContain("workflows:");
    expect(out).toContain("endpoint:");
  },
  20_000,
);

// Versão do ai-jail: o doctor mostra e avisa quando não é a validada (1.21.0).
// ADR-0027 / SPEC-0014 W6: the fake binary is a shebang script, which Windows cannot execute.
test.skipIf(process.platform === "win32")(
  "JV.3: doctor mostra a versão do ai-jail e avisa quando difere da validada",
  async () => {
    const dir = projeto("jail");
    const bin = mkdtempSync(join(tmpdir(), "hx-jail264-"));
    writeFileSync(join(bin, "ai-jail"), '#!/bin/sh\necho "ai-jail 2.6.4"\n');
    chmodSync(join(bin, "ai-jail"), 0o755);
    for (const tool of ["git", "systemd-run", "busctl"]) {
      const p = Bun.which(tool);
      if (p) symlinkSync(p, join(bin, tool));
    }
    const env = { ...process.env, PATH: bin };
    const txt = Bun.spawnSync([BUN, "run", CLI, "doctor", "--root", dir], { env, stdout: "pipe" });
    const out = txt.stdout.toString();
    expect(out).toContain("ai-jail:   2.6.4");
    expect(out).toContain("1.21.0");
    const js = Bun.spawnSync([BUN, "run", CLI, "doctor", "--json", "--root", dir], {
      env,
      stdout: "pipe",
    });
    const parsed = JSON.parse(js.stdout.toString());
    expect(parsed.aiJail).toMatchObject({ presente: true, versao: "2.6.4", validada: false });
  },
  30_000,
);

// NET: a rede é permissão do perfil; o doctor mostra quem tem internet (texto e JSON).
test("NET.2: hx doctor lista os perfis e workers com rede", async () => {
  const dir = projeto();
  writeFileSync(
    join(dir, ".ai", "agents", "web.md"),
    "---\nname: web\ndescription: d\nnetwork: open\ntools: read_file, web_fetch\n---\np\n",
  );
  writeFileSync(
    join(dir, ".ai", "workers.toml"),
    '[workers.researcher]\nbase = "researcher"\nnetwork = "open"\nread_paths = ["src/**"]\ntools = ["read_file", "web_search"]\n\n[workers.reader]\nbase = "reader"\nread_paths = ["src/**"]\ntools = ["read_file"]\n',
  );
  const json = Bun.spawn([BUN, "run", CLI, "doctor", "--json", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await json.exited).toBe(0);
  const data = JSON.parse(await new Response(json.stdout).text());
  expect(data.rede.agentes.web).toBe("open");
  expect(data.rede.agentes.main).toBe("none");
  expect(data.rede.agentes.manager).toBe("none");
  expect(data.rede.workers).toEqual({ researcher: "open", reader: "none" });
  expect(data.rede.shell).toContain("backend local"); // projeto() declara local
  const text = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  expect(await text.exited).toBe(0);
  const out = await new Response(text.stdout).text();
  expect(out).toMatch(/rede: +internet \(web_fetch\/web_search\) → agentes: [^\n]*\bweb\b/);
  expect(out).toContain("workers: researcher");
  expect(out).not.toMatch(/rede: [^\n]*agentes: [^;]*\bmain\b/);
}, 20_000);

test("IDLE.1: hx doctor mostra max_wall_seconds e max_idle_seconds (texto e --json)", async () => {
  const dir = projeto();
  writeFileSync(
    join(dir, "config.toml"),
    `${readFileSync(join(dir, "config.toml"), "utf8")}[budget]\nmax_wall_seconds = 7200\nmax_idle_seconds = 900\n`,
  );
  const proc = Bun.spawn([BUN, "run", CLI, "doctor", "--root", dir], {
    env: DOCTOR_ENV,
    stdout: "pipe",
  });
  const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  expect(out).toContain("max_wall_seconds=7200 max_idle_seconds=900");
  const data = (await doctorJson(dir)) as {
    orcamento: { budget: unknown; budgetAgentic: unknown };
  };
  expect(data.orcamento.budget).toMatchObject({ maxWallSeconds: 7200, maxIdleSeconds: 900 });
  expect(data.orcamento.budgetAgentic).toMatchObject({
    maxWallSeconds: 10800,
    maxIdleSeconds: 3600,
  });
  // dois `hx doctor` frios em sequência: sob carga 20–30 passam dos 5 s padrão do bun test
}, 60_000);

// ---- SPEC-0014 R3/R4: a CLI falha alto -------------------------------------

async function hx(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn([BUN, "run", CLI, ...args], { stdout: "pipe", stderr: "pipe" });
  const [code, out, err] = await Promise.all([
    p.exited,
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
  ]);
  return { code, out, err };
}

test("SPEC-0014 R3: config.toml inválido sai ≠ 0 com uma linha, sem stack trace", async () => {
  const dir = projeto();
  writeFileSync(join(dir, "config.toml"), "[models\nmain = \n");
  for (const args of [["run", "tarefa"], ["check"]]) {
    const r = await hx([...args, "--root", dir]);
    expect(r.code).not.toBe(0);
    const lines = r.err.trim().split("\n");
    expect(lines.length).toBe(1);
    expect(lines[0]).toStartWith("hx: ");
    expect(r.err).not.toMatch(/^\s+at /m);
  }
  expect(existsSync(join(dir, ".ai", "runs"))).toBe(false);
}, 30_000);

test("SPEC-0014 R3: Orchestrator.create falha com run criado → run_end com failureClass", async () => {
  const dir = projeto();
  // memória ligada sem projeto explícito: `memory_skipped` cria o diretório do run
  writeFileSync(
    join(dir, "config.toml"),
    `${readFileSync(join(dir, "config.toml"), "utf8")}[memory]\nenabled = true\n`,
  );
  mkdirSync(join(dir, ".ai", "workflows"), { recursive: true });
  writeFileSync(join(dir, ".ai", "workflows", "quebrado.ts"), "export const x = 1;\n");
  const r = await hx(["run", "tarefa", "--root", dir]);
  expect(r.code).not.toBe(0);
  expect(r.err.trim().split("\n")).toEqual([expect.stringContaining("workflow inválido")]);
  const runs = readdirSync(join(dir, ".ai", "runs")).filter((n) => !n.endsWith(".jsonl"));
  expect(runs.length).toBe(1);
  const events = readFileSync(join(dir, ".ai", "runs", runs[0] ?? "", "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  expect(events.at(-1)).toMatchObject({
    kind: "run_end",
    outcome: "halted_config",
    failureClass: "config",
  });
}, 30_000);

test("SPEC-0014 R4: --budget-usd inválido sai ≠ 0 antes de qualquer efeito", async () => {
  const dir = projeto();
  for (const v of ["abc", "0", "-1"]) {
    const r = await hx(["run", "tarefa", "--budget-usd", v, "--root", dir]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--budget-usd");
  }
  expect(existsSync(join(dir, ".ai", "runs"))).toBe(false);
}, 30_000);

test("SPEC-0014 R4: comando desconhecido sai ≠ 0 e sugere o mais próximo", async () => {
  const dir = projeto();
  const r = await hx(["rnu", "--root", dir]);
  expect(r.code).toBe(2);
  expect(r.err).toContain("comando desconhecido 'rnu'");
  expect(r.err).toContain("hx run");
  const longe = await hx(["xyzzyplugh", "--root", dir]);
  expect(longe.code).toBe(2);
  expect(longe.err).not.toContain("Você quis dizer");
  expect(existsSync(join(dir, ".ai", "runs"))).toBe(false);
}, 30_000);

// ---- hx help: uso em texto puro, sem TUI ----------------------------------

test("hx help, --help e -h imprimem o uso no stdout e saem 0; todo comando conhecido aparece", async () => {
  const dir = projeto();
  const desconhecido = await hx(["xyzzyplugh", "--root", dir]);
  expect(desconhecido.err).toContain("hx help");
  // a lista de comandos do erro é a mesma COMMANDS que despacha
  const comandos = (/Comandos: ([^.]+)\./.exec(desconhecido.err)?.[1] ?? "").split(", ");
  expect(comandos).toContain("help");
  expect(comandos).toContain("init");
  for (const args of [["help"], ["--help"], ["-h"]]) {
    const r = await hx([...args, "--root", dir]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toContain("uso:");
    expect(r.out).toContain("Primeiros passos:");
    expect(r.out).toContain("--llm-url <url>");
    expect(r.out).toContain("--judge-model <id>");
    for (const c of comandos) expect(r.out).toMatch(new RegExp(`^ {2}hx ${c}\\b`, "m"));
  }
}, 30_000);

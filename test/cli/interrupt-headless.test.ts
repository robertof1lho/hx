// Trilha R8: `hx run` headless trata SIGINT/SIGTERM — 1º sinal aborta de forma ordeira
// (halted_user, report/state, snapshot selado, saída 130/143); 2º sinal força a saída.
// O run interrompido é retomável com `hx resume` e o revert não o recusa.
import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");
const BUN = process.execPath;

const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

type Msg = Record<string, unknown>;

/**
 * Proxy OpenAI-compatível falso. `/models` responde 200; `/chat/completions` segue o roteiro.
 * Com `hold`, a 1ª chamada só responde quando `release()` é chamado (proxy lento); `entered`
 * resolve quando ela chega.
 */
function fakeProxy(script: Msg[], hold = false) {
  let release = () => {};
  const gate = hold
    ? new Promise<void>((r) => {
        release = r;
      })
    : Promise.resolve();
  let enter = () => {};
  const entered = new Promise<void>((r) => {
    enter = r;
  });
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path.endsWith("/models")) return Response.json({ data: [] });
      calls += 1;
      if (calls === 1) {
        enter();
        await gate;
      }
      const message = script.shift() ?? { content: "fim do roteiro" };
      return Response.json({
        model: "fake/coder",
        choices: [
          {
            finish_reason: "tool_calls" in message ? "tool_calls" : "stop",
            message: { role: "assistant", content: null, ...message },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}/v1`, release: () => release(), entered };
}

const escreve = (id: string): Msg => ({
  tool_calls: [
    {
      id,
      type: "function",
      function: {
        name: "write_file",
        arguments: JSON.stringify({ path: "feito.txt", content: "ok" }),
      },
    },
  ],
});

function projeto(llmUrl: string): string {
  const d = mkdtempSync(join(tmpdir(), "hx-sigint-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: write_file, read_file\n---\nprompt de main\n",
  );
  writeFileSync(
    join(d, ".ai", "agents", "reviewer.md"),
    "---\nname: reviewer\ndescription: d\ntools: read_file\n---\nprompt de reviewer\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    `[llm]\nbase_url = "${llmUrl}"\napi_key_env = "HX_FAKE_KEY"\n[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n[validation]\nreview_enabled = true\n[[validation.gates]]\nname = "testes"\ncmd = "test -f feito.txt"\n`,
  );
  Bun.spawnSync(["git", "init", "-q"], { cwd: d });
  return d;
}

function spawnCli(dir: string, args: string[]) {
  return Bun.spawn([BUN, "run", CLI, ...args, "--root", dir], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HX_HOME: join(dir, ".hx-home"), HX_FAKE_KEY: "chave-falsa" },
  });
}

async function done(proc: ReturnType<typeof spawnCli>) {
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

function onlyRun(dir: string): string {
  const runs = readdirSync(join(dir, ".ai", "runs"));
  expect(runs.length).toBe(1);
  return runs[0] ?? "";
}

const json = (p: string) => JSON.parse(readFileSync(p, "utf8"));

async function interrupted(signal: "SIGINT" | "SIGTERM", expected: number) {
  const proxy = fakeProxy([escreve("1"), { content: "feito" }], true);
  const dir = projeto(proxy.url);
  const proc = spawnCli(dir, ["run", "crie feito.txt"]);
  await proxy.entered; // IMPLEMENT em curso, LLM lento
  proc.kill(signal);
  // o sinal precisa chegar antes da resposta do LLM
  await Bun.sleep(300);
  proxy.release();
  const r = await done(proc);
  expect(r.code).toBe(expected);
  const id = onlyRun(dir);
  const runDir = join(dir, ".ai", "runs", id);
  expect(json(join(runDir, "report.json")).outcome).toBe("halted_user");
  expect(existsSync(join(runDir, "state.json"))).toBe(true);
  const events = readFileSync(join(runDir, "events.jsonl"), "utf8");
  expect(events).toContain('"run_interrupted"');
  expect(events).toContain(`"${signal}"`);
  return { dir, id };
}

test("R8.2: SIGINT no meio do IMPLEMENT → saída 130, halted_user, revert aceita; resume conclui (R8.3)", async () => {
  const { dir, id } = await interrupted("SIGINT", 130);

  const revert = await done(spawnCli(dir, ["run", "--revert", id, "--dry-run"]));
  expect(revert.stderr).not.toContain("sem selo");
  expect(revert.stderr).not.toContain("sem snapshot");
  expect(revert.code).toBe(0);

  const proxy = fakeProxy([escreve("2"), { content: "feito" }, { content: "APROVADO\nok" }]);
  writeFileSync(
    join(dir, "config.toml"),
    readFileSync(join(dir, "config.toml"), "utf8").replace(
      /base_url = "[^"]+"/,
      `base_url = "${proxy.url}"`,
    ),
  );
  const r = await done(spawnCli(dir, ["resume", id]));
  expect(r.code).toBe(0);
  const summary = JSON.parse(r.stdout.slice(r.stdout.indexOf("\n{") + 1));
  expect(summary.outcome).toBe("completed");
  expect(summary.resumedFrom).toBe(id);
}, 60_000);

test("R8.2: SIGTERM no meio do IMPLEMENT → saída 143 e halted_user", async () => {
  await interrupted("SIGTERM", 143);
}, 60_000);

test("R8.2: segundo SIGINT força a saída imediata (130) com o LLM ainda preso", async () => {
  const proxy = fakeProxy([], true);
  const dir = projeto(proxy.url);
  const proc = spawnCli(dir, ["run", "crie feito.txt"]);
  await proxy.entered;
  proc.kill("SIGINT");
  await Bun.sleep(300);
  proc.kill("SIGINT");
  const r = await Promise.race([done(proc), Bun.sleep(10_000).then(() => null)]);
  proxy.release();
  expect(r).not.toBeNull();
  expect(r?.code).toBe(130);
}, 30_000);

test("S1.1: SIGINT com o LLM preso por 30 s cancela o fetch → saída 130 em < 5 s, halted_user", async () => {
  let enter = () => {};
  const entered = new Promise<void>((r) => {
    enter = r;
  });
  // proxy lento: a chamada ao LLM só responderia depois de 30 s (bem abaixo do llm.timeoutS)
  const server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      if (new URL(req.url).pathname.endsWith("/models")) return Response.json({ data: [] });
      enter();
      await Bun.sleep(30_000);
      return Response.json({ choices: [{ message: { role: "assistant", content: "tarde" } }] });
    },
  });
  servers.push(server);
  const dir = projeto(`http://127.0.0.1:${server.port}/v1`);
  const proc = spawnCli(dir, ["run", "crie feito.txt"]);
  await entered;
  const t0 = performance.now();
  proc.kill("SIGINT");
  const r = await Promise.race([done(proc), Bun.sleep(10_000).then(() => null)]);
  if (!r) proc.kill("SIGKILL");
  expect(r).not.toBeNull();
  expect(performance.now() - t0).toBeLessThan(5_000);
  expect(r?.code).toBe(130);
  const runDir = join(dir, ".ai", "runs", onlyRun(dir));
  expect(json(join(runDir, "report.json")).outcome).toBe("halted_user");
}, 30_000);

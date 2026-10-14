import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JailOperations } from "../../src/operations/jail.ts";
import { runShell } from "../../src/operations/local.ts";
import {
  PIPESTATUS_PREFIX,
  splitPipestatus,
  withPipestatus,
} from "../../src/operations/pipestatus.ts";

// O código de saída de cada estágio do pipe é só informação (sem pipefail): o comando, o exit e
// os bytes de stdout/stderr ficam como sem o invólucro; a lista vem à parte.
const bash = Bun.which("bash");
const sh = Bun.which("sh");

async function both(shellPath: string, cmd: string) {
  const run = async (c: string) => {
    const p = Bun.spawn([shellPath, "-c", c], { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    return { stdout, stderr, exitCode };
  };
  const plain = await run(cmd);
  const raw = await run(withPipestatus(cmd));
  const { stderr, pipestatus } = splitPipestatus(raw.stderr);
  return { plain, wrapped: { ...raw, stderr }, pipestatus };
}

/** Linhas de um texto, ordenadas: compara o conteúdo sem depender da ordem de escrita. */
function lines(text: string): string[] {
  return text.split("\n").sort();
}

const CASES: [string, number[] | null, number][] = [
  ["false | true", [1, 0], 0],
  ["true | true", null, 0],
  ["echo x | grep y", [0, 1], 1],
  ["false", null, 1],
  ["exit 3", null, 3],
  ["echo a && false | true", [1, 0], 0],
  ["echo hi\nfalse | cat", [1, 0], 0],
  ["false | true\ntrue", null, 0],
  ["! false | false", [1, 1], 0],
  ["set -u; false | true", [1, 0], 0],
  ["set -x; false | true", [1, 0], 0],
  ["echo out; echo err >&2 | cat", null, 0],
  ["echo )", null, 2],
  ["", null, 0],
];

for (const [name, path] of [
  ["bash", bash],
  ["sh", sh],
] as const) {
  for (const [cmd, ps, code] of CASES) {
    test.skipIf(!path)(`${name} -c ${JSON.stringify(cmd)}: exit e bytes iguais`, async () => {
      const { plain, wrapped, pipestatus } = await both(path ?? "", cmd);
      expect(wrapped.exitCode).toBe(plain.exitCode);
      expect(wrapped.exitCode).toBe(code);
      expect(wrapped.stdout).toBe(plain.stdout);
      // Com `set -x` cada estágio do pipe escreve o próprio rastro, e os estágios rodam ao mesmo
      // tempo: `+ false` e `+ true` saem em qualquer ordem, mesmo sem o invólucro. Ali vale o
      // mesmo conjunto de linhas; nos demais casos, os mesmos bytes.
      if (cmd.includes("set -x")) expect(lines(wrapped.stderr)).toEqual(lines(plain.stderr));
      else expect(wrapped.stderr).toBe(plain.stderr);
      // `sh` é bash nesta máquina (Arch) ou dash (Ubuntu): no dash não há PIPESTATUS.
      const isBash =
        name === "bash" ||
        (await both(path ?? "", "echo ${BASH_VERSION-}")).plain.stdout.trim() !== "";
      expect(pipestatus).toEqual(isBash ? ps : null);
    });
  }
}

test("splitPipestatus: sem marcador, stderr intacto e sem lista", () => {
  expect(splitPipestatus("boom\n")).toEqual({ stderr: "boom\n", pipestatus: null });
});

test("splitPipestatus: tira o marcador e o eco do prefixo (erro de sintaxe do bash)", () => {
  const err = `bash: -c: line 1: \`${PIPESTATUS_PREFIX}echo )'\nx\n\n[hx:pipestatus 1 0]\n`;
  expect(splitPipestatus(err)).toEqual({
    stderr: "bash: -c: line 1: `echo )'\nx\n",
    pipestatus: [1, 0],
  });
});

// Sem dash nesta máquina, o caminho sem PIPESTATUS se exercita num shell POSIX real quando há:
// dash/busybox no PATH, ou as imagens debian (dash) e alpine (busybox ash) com HX_CONTAINER_E2E=1.
const posixShells: [string, string[]][] = [];
const dash = Bun.which("dash");
if (dash) posixShells.push(["dash", [dash]]);
const busybox = Bun.which("busybox");
if (busybox) posixShells.push(["busybox sh", [busybox, "sh"]]);
if (process.env.HX_CONTAINER_E2E === "1") {
  posixShells.push(["debian sh (dash)", ["docker", "run", "--rm", "debian:bookworm-slim", "sh"]]);
  posixShells.push(["alpine sh (ash)", ["docker", "run", "--rm", "alpine:3", "sh"]]);
}
for (const [name, argv] of posixShells) {
  test(`${name}: invólucro inerte (sem PIPESTATUS), exit e bytes iguais`, async () => {
    for (const [cmd, , code] of CASES) {
      const run = (c: string) => Bun.spawnSync([...argv, "-c", c]);
      const plain = run(cmd);
      const raw = run(withPipestatus(cmd));
      const { stderr, pipestatus } = splitPipestatus(raw.stderr.toString());
      expect(raw.exitCode).toBe(plain.exitCode);
      expect(raw.exitCode).toBe(code);
      expect(raw.stdout.toString()).toBe(plain.stdout.toString());
      expect(raw.stderr.toString()).toBe(plain.stderr.toString());
      expect(stderr).toBe(plain.stderr.toString());
      expect(pipestatus).toBeNull();
    }
  }, 120_000);
}

test.skipIf(!bash)("local (runShell): o invólucro passa pelo backend local", async () => {
  const root = mkdtempSync(join(tmpdir(), "hx-ps-"));
  const r = await runShell(withPipestatus("false | true"), root, 10);
  expect(r.exitCode).toBe(0);
  expect(splitPipestatus(r.stderr)).toEqual({ stderr: "", pipestatus: [1, 0] });
});

// O jail roda `sh -c`: onde o `sh` do host é bash (esta máquina) a lista aparece; com dash
// (Ubuntu) o invólucro é inerte — o shell do jail não muda (decisão da tarefa H).
test.skipIf(!Bun.which("ai-jail"))(
  "jail (sh -c): exit igual; lista só se o sh do jail é bash",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "hx-ps-jail-"));
    const ops = new JailOperations(root);
    const probe = await ops.run("echo ${BASH_VERSION-}", 30);
    const isBash = probe.stdout.trim() !== "";
    const r = await ops.run(withPipestatus("echo x | grep y"), 30);
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toBe("");
    const { pipestatus } = splitPipestatus(r.stderr);
    expect(pipestatus).toEqual(isBash ? [0, 1] : null);
  },
  60_000,
);

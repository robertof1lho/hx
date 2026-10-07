// Integração REAL do backend ssh (ADR-0009) — só roda com HX_SSH_E2E=1; na CI, pelo
// .github/workflows/e2e.yml (sshd local, SPEC-0014 R9).
//   HX_SSH_E2E=1 HX_SSH_E2E_HOST=root@127.0.0.1 \
//   HX_SSH_E2E_OPTS="-p 2223 -i /tmp/chave -o IdentitiesOnly=yes -F /dev/null \
//     -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR" \
//   bun test test/operations/ssh.e2e.test.ts
// `HX_SSH_E2E_OPTS` é separado por espaço (sem aspas internas).
import { expect, test } from "bun:test";
import { SSHOperations } from "../../src/operations/ssh.ts";
import { runGates } from "../../src/validation/gates.ts";
import { symlinkScenario } from "./realpath-scenario.ts";

const on = process.env.HX_SSH_E2E === "1";
const host = process.env.HX_SSH_E2E_HOST ?? "";
const opts = (process.env.HX_SSH_E2E_OPTS ?? "").split(" ").filter(Boolean);

test.skipIf(!on)(
  "ssh real: todas as operações + runGates",
  async () => {
    const root = `/tmp/hx-e2e-${Date.now()}`;
    const ops = new SSHOperations(root, host, opts, 20);
    expect((await ops.run("true", 10)).exitCode).not.toBe(0); // root ainda não existe
    ops.writeText(`${root}/a.txt`, "olá ção 😀\nlinha 2\n");
    expect(ops.readText(`${root}/a.txt`)).toBe("olá ção 😀\nlinha 2\n");
    ops.writeText(`${root}/nova/sub/b.txt`, 'it\'s "quoted" $HOME `x`');
    expect(ops.readText(`${root}/nova/sub/b.txt`)).toBe('it\'s "quoted" $HOME `x`');
    ops.writeText(`${root}/vazio.txt`, "");
    expect(ops.readText(`${root}/vazio.txt`)).toBe("");
    ops.writeText(`${root}/com espaço.txt`, "x");
    ops.writeText(`${root}/.oculto`, "x");
    expect(ops.exists(`${root}/a.txt`)).toBe(true);
    expect(ops.exists(`${root}/nada`)).toBe(false);
    expect(ops.isDir(`${root}/nova`)).toBe(true);
    expect(ops.isDir(`${root}/a.txt`)).toBe(false);
    expect(ops.listEntries(root).sort()).toEqual([
      [".oculto", false],
      ["a.txt", false],
      ["com espaço.txt", false],
      ["nova", true],
      ["vazio.txt", false],
    ]);
    expect(() => ops.readText(`${root}/nada`)).toThrow();

    const r = await ops.run("pwd; echo err >&2; exit 3", 10);
    expect(r).toEqual({ exitCode: 3, stdout: `${root}\n`, stderr: "err\n", timedOut: false });
    const t0 = Date.now();
    const slow = await ops.run("sleep 30", 1);
    expect(slow.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(10_000);
    await Bun.sleep(3000); // watchdog remoto: timeout+2s
    const orf = await ops.run("ps -ef | grep 'sleep 3[0]' || true", 10);
    expect(orf.stdout).toBe("");

    const rep = await runGates(
      [
        { name: "passa", cmd: "test -f a.txt" },
        { name: "falha", cmd: "echo quebrou; exit 1" },
      ],
      "/nao/usado/localmente",
      { ops },
    );
    expect(rep.results.map((g) => [g.name, g.passed])).toEqual([
      ["passa", true],
      ["falha", false],
    ]);
    expect(rep.results[1]?.output).toContain("quebrou");

    await ops.run(`rm -rf ${root}`, 10);
  },
  60_000,
);

test.skipIf(!on)(
  "ssh real: S1a — realpath no sshd e contenção de symlink",
  async () => {
    await symlinkScenario((root) => new SSHOperations(root, host, opts, 20));
  },
  60_000,
);

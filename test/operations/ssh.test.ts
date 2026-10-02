// paridade: reference/tests/test_operations.py
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContainerOperations } from "../../src/operations/container.ts";
import type { RunResult } from "../../src/operations/local.ts";
import {
  SSHOperations,
  listEntriesCmd,
  parseEntries,
  remoteWatchdogCmd,
  shQuote,
} from "../../src/operations/ssh.ts";

// Achado validando o backend container contra alpine real: o `find` do busybox
// não tem `-printf`, e listEntries voltava vazio. O comando agora é POSIX puro.
test("listEntriesCmd é POSIX: roda em sh e lista dirs, arquivos, ocultos e espaços", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-ls-"));
  mkdirSync(join(d, "pasta com espaço"));
  writeFileSync(join(d, "a.txt"), "");
  writeFileSync(join(d, ".oculto"), "");
  const p = Bun.spawnSync(["sh", "-c", listEntriesCmd(d)], { stdout: "pipe" });
  expect(p.exitCode).toBe(0);
  expect(parseEntries(Buffer.from(p.stdout).toString()).sort()).toEqual([
    [".oculto", false],
    ["a.txt", false],
    ["pasta com espaço", true],
  ]);
  const vazio = mkdtempSync(join(tmpdir(), "hx-ls-vazio-"));
  const v = Bun.spawnSync(["sh", "-c", listEntriesCmd(vazio)], { stdout: "pipe" });
  expect(v.exitCode).toBe(0);
  expect(parseEntries(Buffer.from(v.stdout).toString())).toEqual([]);
});

// --- C4: construção do comando é pura e determinística (sem spawn) ---

test("shQuote: quoting POSIX de aspas simples", () => {
  expect(shQuote("/remoto/app")).toBe("'/remoto/app'");
  expect(shQuote("a b")).toBe("'a b'");
  expect(shQuote("x'y")).toBe(`'x'\\''y'`);
});

test("SSHOperations.sshArgv: ssh <opts> <host> <remoteCmd>", () => {
  const ops = new SSHOperations("/remoto/app", "user@host", ["-p", "2222"]);
  expect(ops.sshArgv("cd '/remoto/app' && ls -la")).toEqual([
    "ssh",
    "-p",
    "2222",
    "user@host",
    "cd '/remoto/app' && ls -la",
  ]);
  expect(new SSHOperations("/remoto/app", "h").sshArgv("x")).toEqual(["ssh", "h", "x"]);
});

test("SSHOperations.runRemoteCmd: `cd <root> && <cmd>` (o que run() envia)", () => {
  expect(new SSHOperations("/remoto/app", "h").runRemoteCmd("ls -la")).toBe(
    "cd '/remoto/app' && ls -la",
  );
});

test("SSHOperations.writeRemoteCmd: `mkdir -p <parent> && cat > <path>` (o que writeText() envia)", () => {
  expect(new SSHOperations("/remoto/app", "h").writeRemoteCmd("/remoto/app/x.txt")).toBe(
    "mkdir -p '/remoto/app' && cat > '/remoto/app/x.txt'",
  );
  expect(new SSHOperations("/remoto/app", "h").writeRemoteCmd("sembarra")).toBe(
    "mkdir -p '.' && cat > 'sembarra'",
  );
});

test("ContainerOperations.execArgv: docker exec [-i] <container> sh -c <cmd>", () => {
  const ops = new ContainerOperations("/app", "c1");
  expect(ops.execArgv("ls", false)).toEqual(["docker", "exec", "c1", "sh", "-c", "ls"]);
  expect(ops.execArgv("cat > x", true)).toEqual([
    "docker",
    "exec",
    "-i",
    "c1",
    "sh",
    "-c",
    "cat > x",
  ]);
});

test("ContainerOperations.runRemoteCmd / writeRemoteCmd: mesmo wrapping do SSH", () => {
  const ops = new ContainerOperations("/app", "c1");
  expect(ops.runRemoteCmd("pytest")).toBe("cd '/app' && pytest");
  expect(ops.writeRemoteCmd("/app/a/b.txt")).toBe("mkdir -p '/app/a' && cat > '/app/a/b.txt'");
});

// --- caminho de erro: exitCode != 0 → throw (puro, sem spawn) ---

const FAIL: RunResult = { exitCode: 1, stdout: "", stderr: "no such file", timedOut: false };

class FailingSSH extends SSHOperations {
  protected sshSync(): RunResult {
    return FAIL;
  }
}
class FailingContainer extends ContainerOperations {
  protected execSync(): RunResult {
    return FAIL;
  }
}

test("SSHOperations.readText: propaga erro quando o comando remoto falha", () => {
  expect(() => new FailingSSH("/r", "h").readText("/r/x")).toThrow(/no such file/);
});

test("SSHOperations.writeText: propaga erro quando o comando remoto falha", () => {
  expect(() => new FailingSSH("/r", "h").writeText("/r/x", "c")).toThrow(/no such file/);
});

test("ContainerOperations.readText: propaga erro quando o comando falha", () => {
  expect(() => new FailingContainer("/r", "c").readText("/r/x")).toThrow(/no such file/);
});

test("exitCode != 0 em exists/isDir → false (não lança)", () => {
  const ops = new FailingSSH("/r", "h");
  expect(ops.exists("/r/x")).toBe(false);
  expect(ops.isDir("/r/x")).toBe(false);
});

// --- teste baseado em spawn: frágil no Windows / sem shell POSIX ---

const hasBash = !!(Bun.which("bash") ?? Bun.which("sh"));
const skipSpawn = process.platform === "win32" || !hasBash;

function fakeSshDir(): { dir: string; argvFile: string } {
  const dir = mkdtempSync(join(tmpdir(), "hx-ssh-"));
  const argvFile = join(dir, "argv.txt");
  const script = `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${argvFile}"\ncat\n`;
  writeFileSync(join(dir, "ssh"), script);
  chmodSync(join(dir, "ssh"), 0o755);
  return { dir, argvFile };
}

async function withPath(dir: string, fn: () => Promise<unknown>) {
  const old = process.env.PATH;
  process.env.PATH = `${dir}${process.platform === "win32" ? ";" : ":"}${old}`;
  try {
    await fn();
  } finally {
    process.env.PATH = old;
  }
}

test.skipIf(skipSpawn)("run() monta 'ssh <host> \"<watchdog(cd <root> && <cmd>)>\"'", async () => {
  const { dir, argvFile } = fakeSshDir();
  const ops = new SSHOperations("/remoto/app", "user@host", ["-p", "2222"]);
  await withPath(dir, () => ops.run("ls -la", 30));
  const argv = readFileSync(argvFile, "utf8").trim().split("\n");
  expect(argv).toEqual([
    "-p",
    "2222",
    "user@host",
    remoteWatchdogCmd("cd '/remoto/app' && ls -la", 30),
  ]);
});

// Achado validando contra sshd real: o timeout de run() matava só o cliente ssh
// local e o comando remoto seguia vivo. Aqui o "remoto" é o sh local: matamos o
// sh externo (o que o sshd faria ao perder o cliente — nada) e o neto tem de morrer.
test.skipIf(skipSpawn || !Bun.which("setsid"))(
  "remoteWatchdogCmd: comando que estoura o timeout morre mesmo com o cliente ssh já morto",
  async () => {
    const d = mkdtempSync(join(tmpdir(), "hx-wd-"));
    const pidFile = join(d, "pid");
    const cmd = remoteWatchdogCmd(`sleep 30 & echo $! > ${shQuote(pidFile)}; wait`, 1);
    const outer = Bun.spawn(["sh", "-c", cmd], { stdout: "ignore", stderr: "ignore" });
    await Bun.sleep(500);
    outer.kill("SIGKILL");
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    expect(alive()).toBe(true);
    await Bun.sleep(4000);
    expect(alive()).toBe(false);
  },
  10_000,
);

test.skipIf(skipSpawn)("remoteWatchdogCmd: preserva exit code, stdout e stderr", () => {
  const p = Bun.spawnSync(["sh", "-c", remoteWatchdogCmd("echo out; echo err >&2; exit 3", 5)], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(p.exitCode).toBe(3);
  expect(Buffer.from(p.stdout).toString()).toBe("out\n");
  expect(Buffer.from(p.stderr).toString()).toBe("err\n");
});

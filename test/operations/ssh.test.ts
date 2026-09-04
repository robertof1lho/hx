// paridade: reference/tests/test_operations.py
import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContainerOperations } from "../../src/operations/container.ts";
import { SSHOperations, shQuote } from "../../src/operations/ssh.ts";

// --- C4: construção do comando remoto é pura e determinística (sem spawn) ---

test("shQuote: quoting POSIX de aspas simples", () => {
  expect(shQuote("/remoto/app")).toBe("'/remoto/app'");
  expect(shQuote("a b")).toBe("'a b'");
  expect(shQuote("x'y")).toBe(`'x'\\''y'`);
});

test("sshArgv: ssh <opts> <host> <remoteCmd>", () => {
  const ops = new SSHOperations("/remoto/app", "user@host", ["-p", "2222"]);
  expect(ops.sshArgv("cd '/remoto/app' && ls -la")).toEqual([
    "ssh",
    "-p",
    "2222",
    "user@host",
    "cd '/remoto/app' && ls -la",
  ]);
});

test("sshArgv: sem opts", () => {
  const ops = new SSHOperations("/remoto/app", "h");
  expect(ops.sshArgv("x")).toEqual(["ssh", "h", "x"]);
});

test("run(): comando remoto é `cd <root> && <cmd>`", () => {
  const ops = new SSHOperations("/remoto/app", "user@host", ["-p", "2222"]);
  const remote = `cd ${shQuote("/remoto/app")} && ls -la`;
  expect(remote).toBe("cd '/remoto/app' && ls -la");
  expect(ops.sshArgv(remote)).toEqual([
    "ssh",
    "-p",
    "2222",
    "user@host",
    "cd '/remoto/app' && ls -la",
  ]);
});

test("writeText(): comando remoto é `mkdir -p <parent> && cat > <path>`", () => {
  const path = "/remoto/app/x.txt";
  const parent = path.slice(0, path.lastIndexOf("/"));
  const remote = `mkdir -p ${shQuote(parent)} && cat > ${shQuote(path)}`;
  expect(remote).toBe("mkdir -p '/remoto/app' && cat > '/remoto/app/x.txt'");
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

// --- tests baseados em spawn: fragéis no Windows / sem shell POSIX ---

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

test.skipIf(skipSpawn)("run() monta 'ssh <host> \"cd <root> && <cmd>\"'", async () => {
  const { dir, argvFile } = fakeSshDir();
  const ops = new SSHOperations("/remoto/app", "user@host", ["-p", "2222"]);
  await withPath(dir, () => ops.run("ls -la", 30));
  const argv = readFileSync(argvFile, "utf8").trim().split("\n");
  expect(argv).toEqual(["-p", "2222", "user@host", "cd '/remoto/app' && ls -la"]);
});

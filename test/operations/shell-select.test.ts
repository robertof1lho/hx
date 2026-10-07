// ADR-0027 / SPEC-0014 W4: escolha do shell de `run_command` e dos portões, com plataforma e
// `which` injetados (nada de mutar global entre testes).
import { expect, test } from "bun:test";
import { bashPath, describeShell, selectShell } from "../../src/operations/local.ts";
import { slashHitPath } from "../../src/tools/search.ts";

const onPath =
  (found: Record<string, string>) =>
  (bin: string): string | null =>
    found[bin] ?? null;

test("W4: no Linux, bash do PATH; sem bash, sh; sem nenhum, /bin/sh", () => {
  const bash = selectShell({ platform: "linux", which: onPath({ bash: "/usr/bin/bash" }) });
  expect(bash.kind).toBe("bash");
  expect(bash.argv("echo ok")).toEqual(["/usr/bin/bash", "-c", "echo ok"]);
  expect(selectShell({ platform: "linux", which: onPath({ sh: "/bin/dash" }) }).path).toBe(
    "/bin/dash",
  );
  expect(selectShell({ platform: "linux", which: onPath({}) }).argv("x")).toEqual([
    "/bin/sh",
    "-c",
    "x",
  ]);
});

test("W4: no Windows, o bash do Git for Windows no PATH", () => {
  const git = "C:\\Program Files\\Git\\bin\\bash.exe";
  const s = selectShell({ platform: "win32", which: onPath({ bash: git }) });
  expect(s).toMatchObject({ kind: "bash", path: git, windowsVerbatimArguments: false });
  expect(s.argv("echo ok")).toEqual([git, "-c", "echo ok"]);
});

test("W4: no Windows, o bash.exe do WSL (System32) é pulado; acha o Git Bash ao lado do git.exe", () => {
  const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
  const s = selectShell({
    platform: "win32",
    which: onPath({
      bash: "C:\\Windows\\System32\\bash.exe",
      git: "C:\\Program Files\\Git\\cmd\\git.exe",
    }),
    exists: (p) => p === gitBash,
  });
  expect(s).toMatchObject({ kind: "bash", path: gitBash });
  // layout `mingw64\bin\git.exe`
  const s2 = selectShell({
    platform: "win32",
    which: onPath({ git: "C:\\Program Files\\Git\\mingw64\\bin\\git.exe" }),
    exists: (p) => p === gitBash,
  });
  expect(s2.path).toBe(gitBash);
});

test("W4: no Windows sem bash, cmd.exe /d /s /c com a linha verbatim", () => {
  const s = selectShell({
    platform: "win32",
    which: onPath({
      bash: "C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe",
      "cmd.exe": "C:\\Windows\\System32\\cmd.exe",
    }),
    exists: () => false,
  });
  expect(s.kind).toBe("cmd");
  expect(s.windowsVerbatimArguments).toBe(true);
  expect(s.argv('echo "ok"')).toEqual([
    "C:\\Windows\\System32\\cmd.exe",
    "/d",
    "/s",
    "/c",
    '"echo "ok""',
  ]);
  expect(bashPath({ platform: "win32", which: onPath({}), exists: () => false })).toBe("bash");
});

test("W4: a frase do run_context diz qual shell vale, sem caminho absoluto", () => {
  const cmd = selectShell({ platform: "win32", which: onPath({}), exists: () => false });
  expect(describeShell(cmd, "win32")).toContain("cmd.exe /d /s /c");
  expect(describeShell(cmd, "win32")).toContain("not a POSIX shell");
  const gitBash = selectShell({
    platform: "win32",
    which: onPath({ bash: "C:\\Program Files\\Git\\bin\\bash.exe" }),
  });
  expect(describeShell(gitBash, "win32")).toBe(
    "bash -c on Windows — POSIX syntax; use / as the path separator",
  );
  expect(describeShell(gitBash, "win32")).not.toContain("Program Files");
  const linux = selectShell({ platform: "linux", which: onPath({ bash: "/usr/bin/bash" }) });
  expect(describeShell(linux, "linux")).toBe("bash -c — POSIX syntax; use / as the path separator");
});

test("W5: hit do grep com \\ no caminho sai com /, sem tocar no texto", () => {
  expect(slashHitPath("src\\a.ts:3:const re = /\\d+/;")).toBe("src/a.ts:3:const re = /\\d+/;");
  expect(slashHitPath("sem formato de hit \\ x")).toBe("sem formato de hit \\ x");
});

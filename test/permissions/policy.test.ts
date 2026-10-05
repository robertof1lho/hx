// SPEC-0013 Q54 (critério 2): classificador determinístico do modo auto, por tabela.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type PolicyOptions, classifyToolCall } from "../../src/permissions/policy.ts";

const root = mkdtempSync(join(tmpdir(), "hx-policy-"));
const ALLOW = ["bun test", "git status", "git diff", "ls", "cat", "rm", "git push", "chmod"];
const opts = (backend: string): PolicyOptions => ({
  allowPrefixes: ALLOW,
  backend,
  projectRoot: root,
});
const cmd = (command: string, backend = "jail") =>
  classifyToolCall("run_command", { command }, opts(backend)).kind;

describe("Q54.2 run_command", () => {
  test.each([
    ["bun test 2>&1 | tail -n 20", "jail"],
    ["bun test", "local"],
    ["git status && git diff -- a.ts", "ssh"],
    ["ls src", "container"],
  ])("allowlisted → allow: %s (%s)", (c, backend) => {
    expect(cmd(c, backend)).toBe("allow");
  });

  test.each(["echo hi", "node scripts/x.js", "python3 -c 1"])(
    "fora da allowlist e benigno: jail → allow, local/ssh/container → ask: %s",
    (c) => {
      expect(cmd(c, "jail")).toBe("allow");
      expect(cmd(c, "local")).toBe("ask");
      expect(cmd(c, "ssh")).toBe("ask");
      expect(cmd(c, "container")).toBe("ask");
    },
  );

  test.each([
    ["rm -rf build", "recursive/forced rm"],
    ["rm -f a.txt", "recursive/forced rm"],
    ["sudo rm -r x", "recursive/forced rm"],
    ['bash -c "rm -rf x"', "recursive/forced rm"],
    ["kill 123", "kill"],
    ["pkill bun", "pkill"],
    ["find . -name '*.tmp' -delete", "find"],
    ["find . -exec touch {} ;", "find"],
    ["git push origin main", "git push"],
    ["git -C . push", "git push"],
    ["git reset --hard HEAD~1", "git reset --hard"],
    ["git clean -fd", "git clean"],
    ["git checkout -- .", "git checkout"],
    ["git checkout .", "git checkout"],
    ["git restore .", "git restore"],
    ["git restore a b c d e", "git restore"],
    ["chmod -R 777 src", "chmod -R"],
    ["chown --recursive me src", "chown -R"],
  ])("destrutivo sempre pede aprovação, mesmo allowlisted e no jail: %s", (c, why) => {
    const v = classifyToolCall("run_command", { command: c }, opts("jail"));
    expect(v.kind).toBe("ask");
    if (v.kind === "ask") expect(v.reason).toContain(why);
  });

  test.each(["git clean -n", "git restore a.ts", "git checkout -- a.ts", "rm a.txt"])(
    "variantes não destrutivas não pedem por serem da família: %s",
    (c) => {
      expect(cmd(c, "jail")).toBe("allow");
    },
  );

  test.each([
    "cat /etc/passwd",
    "ls ../outro",
    "ls ~/.ssh",
    "cat src/../../x",
    "cd /tmp",
    "git diff --output=/tmp/x",
  ])("caminho fora da raiz → ask: %s", (c) => {
    const v = classifyToolCall("run_command", { command: c }, opts("jail"));
    expect(v.kind).toBe("ask");
    if (v.kind === "ask") expect(v.reason).toContain("outside the project root");
  });

  test("caminho absoluto dentro da raiz e /dev/null passam", () => {
    expect(cmd(`cat ${root}/a.txt`)).toBe("allow");
    expect(cmd("cat /dev/null")).toBe("allow");
  });

  test("comando que o parser recusa → ask (não dá para classificar)", () => {
    const v = classifyToolCall("run_command", { command: "echo x > a.txt" }, opts("jail"));
    expect(v.kind).toBe("ask");
  });

  test("yolo não pergunta nada", () => {
    const v = classifyToolCall(
      "run_command",
      { command: "rm -rf /" },
      { ...opts("local"), yolo: true },
    );
    expect(v.kind).toBe("allow");
  });
});

describe("Q54.2 escrita de arquivo", () => {
  test.each(["config.toml", ".env.local", "docs/adr/ADR-9.md", ".git/config", ".ai/hooks/x.ts"])(
    "caminho protegido → ask: %s",
    (path) => {
      const v = classifyToolCall("write_file", { path, content: "" }, opts("jail"));
      expect(v.kind).toBe("ask");
      if (v.kind === "ask") expect(v.reason).toContain("protected");
    },
  );

  test("fora da raiz → ask; dentro → allow; leitura nunca pergunta", () => {
    expect(classifyToolCall("edit_file", { path: "../x.ts" }, opts("jail")).kind).toBe("ask");
    expect(classifyToolCall("write_file", { path: "/etc/x" }, opts("jail")).kind).toBe("ask");
    expect(classifyToolCall("write_file", { path: "src/a.ts" }, opts("local")).kind).toBe("allow");
    expect(classifyToolCall("read_file", { path: "/etc/passwd" }, opts("local")).kind).toBe(
      "allow",
    );
  });
});

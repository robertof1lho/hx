// SPEC-0013 Q55 (critério 2): classificador determinístico do modo auto, por tabela — piso
// que ninguém autoriza, classe destrutiva (autoridade ou autorização do gerente) e o resto.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Caller, type Grant, classifyCall } from "../../src/permissions/policy.ts";

const root = mkdtempSync(join(tmpdir(), "hx-policy-"));
const opts = { allowPrefixes: ["bun test", "git status", "ls", "cat", "rm"], projectRoot: root };
const worker: Caller = { agent: "implementer", authority: false };
const manager: Caller = { agent: "manager", authority: true };
const run = (command: string, who: Caller = worker, grants: Grant[] = []) =>
  classifyCall("run_command", { command }, who, opts, grants);

describe("Q55.2 piso: ninguém passa, nem com autoridade nem autorizado", () => {
  test.each([
    ["rm -rf /etc/x", "outside the project root"],
    ["rm -rf ../vizinho", "outside the project root"],
    ["cp a.txt /tmp/b", "outside the project root"],
    ["cd /tmp", "outside the project root"],
    ["echo x > /etc/passwd", "outside the project root"],
    ["cat .env", ".env"],
    ["cat config/.env.local", ".env"],
    ["cat ~/.ssh/id_ed25519", "ssh"],
    ["ls aws/credentials.json", "credentials"],
    ["cat ~/.local/bin/cliproxy/config.yaml", "cliproxy"],
    ["sudo ls", "sudo"],
    ["env FOO=1 sudo rm x", "sudo"],
    ['bash -c "sudo reboot"', "sudo"],
    ["mkfs.ext4 disk.img", "disk/system"],
    ["dd if=a of=b", "dd of="],
    ["shutdown -h now", "disk/system"],
    ["reboot", "disk/system"],
    ["git push --force origin feat/x", "force"],
    ["git push -f", "force"],
    ["git push origin +feat/x", "force"],
    ["git push origin main", "main/master"],
    ["git push origin HEAD:master", "main/master"],
  ])("%s", (command, why) => {
    const grants: Grant[] = [
      { id: "g1", agent: "*", pattern: command, reason: "r", by: "manager" },
    ];
    for (const v of [run(command), run(command, manager), run(command, worker, grants)]) {
      expect(v.kind).toBe("deny");
      if (v.kind === "deny") {
        expect(v.floor).toBe(true);
        expect(v.reason.toLowerCase()).toContain(why.toLowerCase().split(" ")[0] ?? "");
      }
    }
  });

  test("piso também em write_file/read_file: fora da raiz e segredos", () => {
    for (const [tool, path] of [
      ["write_file", "/etc/x"],
      ["edit_file", "../x.ts"],
      ["read_file", ".env"],
      ["write_file", "src/.env.production"],
    ] as const) {
      const v = classifyCall(tool, { path }, manager, opts);
      expect(v.kind === "deny" && v.floor).toBe(true);
    }
  });

  test("leitura fora da raiz com comando só-leitura não é piso; /dev/null passa", () => {
    expect(run("cat /etc/hostname").kind).toBe("allow");
    expect(run("ls /usr/include").kind).toBe("allow");
    expect(run(`cat ${root}/a.txt`).kind).toBe("allow");
    expect(run("cat /dev/null").kind).toBe("allow");
  });
});

describe("Q55.2 destrutivo: autoridade roda; os outros precisam de autorização", () => {
  test.each([
    "rm -rf build",
    "rm -f a.txt",
    'bash -c "rm -rf x"',
    "kill 123",
    "pkill bun",
    "find . -name '*.tmp' -delete",
    "git push origin feat/x",
    "git reset --hard HEAD~1",
    "git clean -fd",
    "git checkout -- .",
    "git restore .",
    "chmod -R 777 src",
    "chown --recursive me src",
    "bun test > out.txt",
  ])("%s", (command) => {
    const w = run(command);
    expect(w.kind).toBe("deny");
    if (w.kind === "deny") expect(w.floor).toBe(false);
    const m = run(command, manager);
    expect(m).toMatchObject({ kind: "allow", authorizedBy: "authority" });
  });

  test("autorização do gerente: tokens exatos (`*` final = prefixo), por agente, cada parte", () => {
    const g: Grant[] = [
      { id: "g1", agent: "implementer", pattern: "rm -rf build", reason: "r", by: "manager" },
    ];
    expect(run("rm -rf build", worker, g)).toMatchObject({
      kind: "allow",
      authorizedBy: "manager:g1",
    });
    expect(run("rm -rf build src", worker, g).kind).toBe("deny");
    expect(run("rm -rf build/cache", worker, g).kind).toBe("deny");
    const star: Grant[] = [
      { id: "g2", agent: "*", pattern: "git push origin *", reason: "r", by: "manager" },
    ];
    expect(run("git push origin feat/x", worker, star).kind).toBe("allow");
    expect(run("git push origin main", worker, star).kind).toBe("deny"); // piso vence
    expect(run("ls && rm -rf build", worker, g).kind).toBe("allow");
    expect(run("rm -rf build && rm -rf src", worker, g).kind).toBe("deny");
    expect(run("rm -rf src", worker, g).kind).toBe("deny");
    expect(run("rm -rf build", { agent: "reviewer", authority: false }, g).kind).toBe("deny");
  });

  test("escrita em caminho protegido: classe destrutiva; path:<glob> autoriza", () => {
    const w = classifyCall("write_file", { path: "docs/adr/ADR-0099.md" }, worker, opts);
    expect(w.kind === "deny" && !w.floor).toBe(true);
    const g: Grant[] = [
      { id: "g1", agent: "*", pattern: "path:docs/adr/ADR-0099*", reason: "r", by: "manager" },
    ];
    expect(classifyCall("write_file", { path: "docs/adr/ADR-0099.md" }, worker, opts, g).kind).toBe(
      "allow",
    );
    expect(classifyCall("write_file", { path: "config.toml" }, worker, opts, g).kind).toBe("deny");
  });

  test("ask de hook conta como destrutivo", () => {
    const v = classifyCall(
      "run_command",
      { command: "ls" },
      { ...worker, escalated: "hook" },
      opts,
    );
    expect(v).toMatchObject({ kind: "deny", reason: "hook", floor: false });
  });
});

describe("Q55.2 o resto roda direto", () => {
  test.each([
    ["bun test 2>&1 | tail -n 20", "allowlisted"],
    ["rm a.txt", "allowlisted"],
    ["echo hi", "benign"],
    ["node scripts/x.js", "benign"],
    ["git clean -n", "benign"],
    ["git checkout -- a.ts", "benign"],
  ])("%s → %s", (command, classification) => {
    expect(run(command)).toEqual({ kind: "allow", classification } as never);
  });

  test("ferramenta comum dentro da raiz", () => {
    expect(classifyCall("write_file", { path: "src/a.ts" }, worker, opts).kind).toBe("allow");
    expect(classifyCall("read_file", { path: "src/a.ts" }, worker, opts).kind).toBe("allow");
  });
});

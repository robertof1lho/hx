// SPEC-0013 Q32: hooks do projeto (.ai/hooks) testados e sem dependência T1.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { register as registerProtected } from "../../.ai/hooks/protected_paths.ts";
import { register as registerSecurity } from "../../.ai/hooks/security_monitor.ts";
import pkg from "../../package.json";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { createDoc } from "../../src/wiki/scaffold.ts";

const allowsCommand = (command: string): boolean => {
  const h = new HookRegistry();
  registerSecurity(h);
  return h.checkToolCall("run_command", { command }).allow;
};

test("Q32.2 security_monitor bloqueia run_command com rm -rf", () => {
  const h = new HookRegistry();
  registerSecurity(h);
  expect(h.checkToolCall("run_command", { command: "rm -rf build" }).allow).toBe(false);
  expect(h.checkToolCall("run_command", { command: "ls -la" }).allow).toBe(true);
  expect(h.checkToolCall("read_file", { path: "rm -rf" }).allow).toBe(true);
});

describe("Q32 security_monitor alinhado ao parser de src/tools/shell.ts (Q04.2)", () => {
  test("formas que a Q04.2 manda permitir passam", () => {
    expect(allowsCommand("bun test 2>&1 | tail -50")).toBe(true);
    expect(allowsCommand("bun test src")).toBe(true);
    expect(allowsCommand("git diff -- a.ts")).toBe(true);
    expect(allowsCommand('grep -n "=>" src/a.ts')).toBe(true);
    expect(allowsCommand("grep -rn kill src")).toBe(true);
    // Descartar saída em /dev/null não escreve nada (run 20261014T131652-88b498 do finance-plan).
    expect(allowsCommand("cat a 2>/dev/null")).toBe(true);
    expect(allowsCommand("bun run lint > /dev/null 2>&1")).toBe(true);
  });

  test("redirecionamento real e destrutivos por outra grafia continuam bloqueados", () => {
    expect(allowsCommand("echo x > a.txt")).toBe(false);
    expect(allowsCommand("cat a 2>err.log")).toBe(false);
    expect(allowsCommand("rm --recursive --force x")).toBe(false);
    expect(allowsCommand("rm -R x")).toBe(false);
    expect(allowsCommand("ls && rm -f x")).toBe(false);
    expect(allowsCommand("find . -name '*.o' -delete")).toBe(false);
    expect(allowsCommand("sudo rm -rf /")).toBe(false);
    expect(allowsCommand("kill -9 1234")).toBe(false);
    expect(allowsCommand("echo $(rm -rf x)")).toBe(false);
  });
});

describe("R7.2 security_monitor: shell -c e opções de wrapper com valor", () => {
  test("comando interno de bash/sh/zsh -c é examinado", () => {
    expect(allowsCommand('bash -c "rm -rf x"')).toBe(false);
    expect(allowsCommand("sh -c 'rm -rf x'")).toBe(false);
    expect(allowsCommand('zsh -c "ls && kill 1"')).toBe(false);
    expect(allowsCommand('bash -lc "rm -rf x"')).toBe(false);
    expect(allowsCommand('sudo bash -c "rm -rf x"')).toBe(false);
    expect(allowsCommand("bash -c \"sh -c 'rm -rf x'\"")).toBe(false);
    expect(allowsCommand('bash -c "bun test"')).toBe(true);
    expect(allowsCommand('sh -c "git status"')).toBe(true);
  });

  test("valor de opção do wrapper não vira nome de comando", () => {
    expect(allowsCommand("sudo -u root rm -rf x")).toBe(false);
    expect(allowsCommand("sudo -E rm -rf x")).toBe(false);
    expect(allowsCommand("sudo -Eu root rm -rf x")).toBe(false);
    expect(allowsCommand("sudo --user root rm -rf x")).toBe(false);
    expect(allowsCommand("sudo -- rm -rf x")).toBe(false);
    expect(allowsCommand("env VAR=x rm -rf x")).toBe(false);
    expect(allowsCommand("env -u HOME rm -rf x")).toBe(false);
    expect(allowsCommand('env -S "rm -rf x"')).toBe(false);
    expect(allowsCommand("doas -u root rm -rf x")).toBe(false);
    expect(allowsCommand("xargs -n 1 rm -rf")).toBe(false);
    expect(allowsCommand("/usr/bin/sudo -u root rm -rf x")).toBe(false);
    expect(allowsCommand("sudo -u root ls")).toBe(true);
    expect(allowsCommand("env VAR=x bun test")).toBe(true);
  });
});

// tsc alcança .ai/hooks pelos imports deste teste; o biome, pelo script `check`.
test("Q32.1 bun run check cobre .ai/hooks", () => {
  expect(pkg.scripts.check).toContain("biome check src test .ai/hooks");
});

test("Q32.3 package.json sem minimatch", () => {
  const p = pkg as { dependencies?: Record<string, string> };
  expect(p.dependencies?.minimatch).toBeUndefined();
});

describe("Q32.3 protected_paths normaliza o caminho antes de casar", () => {
  const root = mkdtempSync(join(tmpdir(), "hx-protected-"));
  mkdirSync(join(root, ".git"), { recursive: true });
  mkdirSync(join(root, "docs"), { recursive: true });
  symlinkSync(join(root, ".git"), join(root, "atalho"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const deny = (path: string, tool = "write_file"): boolean => {
    const h = new HookRegistry();
    registerProtected(h, { projectRoot: root });
    return h.checkToolCall(tool, { path }).allow === false;
  };

  test("padrões diretos", () => {
    expect(deny("config.toml")).toBe(true);
    expect(deny("./config.toml")).toBe(true);
    expect(deny(".env")).toBe(true);
    expect(deny(".env.local")).toBe(true);
    expect(deny("docs/adr/0001-x.md")).toBe(true);
    expect(deny(".git")).toBe(true);
    expect(deny(".git/HEAD")).toBe(true);
    expect(deny("src/config.toml")).toBe(false);
    expect(deny("src/a.ts")).toBe(false);
    expect(deny(".env", "read_file")).toBe(false);
    expect(deny(".env", "edit_file")).toBe(true);
  });

  test("contornos reproduzidos na auditoria são negados", () => {
    expect(deny("docs/../config.toml")).toBe(true);
    expect(deny(join(root, "config.toml"))).toBe(true);
    expect(deny(".git/hooks/pre-commit")).toBe(true);
    expect(deny("sub/.env")).toBe(true);
    expect(deny("a/b/.env.production")).toBe(true);
    expect(deny(".ai/hooks/security_monitor.ts")).toBe(true);
    expect(deny(".ai/hooks/novo/x.ts")).toBe(true);
    expect(deny("docs/adr/sub/x.md")).toBe(true);
  });

  test("caminho fora da raiz (absoluto ou por ..) é negado", () => {
    expect(deny("/etc/passwd")).toBe(true);
    expect(deny("../fora.txt")).toBe(true);
    expect(deny(join(root, "src/a.ts"))).toBe(false);
  });

  // ADR-0027 / SPEC-0014 W6: symlinks need admin or developer mode on Windows.
  test.skipIf(process.platform === "win32")(
    "symlink que aponta para área protegida é resolvido (realpath)",
    () => {
      expect(deny("atalho/hooks/pre-commit")).toBe(true);
    },
  );
});

// R7.5: docs/adr não tem subpastas e `hx wiki new adr` grava no nível de topo pela CLI
// (fora do hook de escrita, que só guarda write_file/edit_file). Estender a proteção a
// docs/adr/** (R5) não quebra fluxo: documenta a regra e o caminho real de criação.
describe("R7.5 protected_paths: docs/adr/** e a criação de ADR pela CLI", () => {
  const root = mkdtempSync(join(tmpdir(), "hx-adr-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const decision = (tool: string, args: Record<string, unknown>): boolean => {
    const h = new HookRegistry();
    registerProtected(h, { projectRoot: root });
    return h.checkToolCall(tool, args).allow;
  };

  test("hx wiki new adr cria no topo de docs/adr, sem subpasta", () => {
    const out = createDoc(root, "adr", "Decisão de teste", new Date("2026-10-03"));
    expect(out).toContain("docs/adr/ADR-0001-decisao-de-teste.md");
    expect(existsSync(join(root, "docs", "adr", "ADR-0001-decisao-de-teste.md"))).toBe(true);
  });

  test("escrita direta do agente em docs/adr (topo e subpasta) é negada; a CLI via shell não é guardada", () => {
    expect(decision("write_file", { path: "docs/adr/ADR-0002-x.md" })).toBe(false);
    expect(decision("edit_file", { path: "docs/adr/sub/x.md" })).toBe(false);
    expect(decision("write_file", { path: "docs/spec/SPEC-0001-x.md" })).toBe(true);
    expect(decision("run_command", { command: 'hx wiki new adr "x"' })).toBe(true);
  });
});

describe("S2.1 security_monitor: su -c examinado como bash -c", () => {
  test("comando interno de su -c / --command é examinado", () => {
    expect(allowsCommand('su -c "rm -rf x"')).toBe(false);
    expect(allowsCommand("su root -c 'rm -rf x'")).toBe(false);
    expect(allowsCommand('su - -c "rm -rf x"')).toBe(false);
    expect(allowsCommand('su -l root -c "kill 1"')).toBe(false);
    expect(allowsCommand('su -lc "rm -rf x"')).toBe(false);
    expect(allowsCommand('su --command="rm -rf x" root')).toBe(false);
    expect(allowsCommand('su --command "rm -rf x"')).toBe(false);
    expect(allowsCommand('su -s /bin/bash root -c "rm -rf x"')).toBe(false);
    expect(allowsCommand('sudo su -c "rm -rf x"')).toBe(false);
    expect(allowsCommand('runuser -u root -- sh -c "rm -rf x"')).toBe(false);
  });

  test("su -c com comando inofensivo passa", () => {
    expect(allowsCommand('su -c "bun test"')).toBe(true);
    expect(allowsCommand("su root -c 'git status'")).toBe(true);
  });
});

describe("S2.2 security_monitor: opção de wrapper desconhecida deixa o hook conservador", () => {
  test("wrappers com opção desconhecida, valor ou operando posicional não escondem o comando", () => {
    expect(allowsCommand("sudo --opcao-nova rm -rf x")).toBe(false);
    expect(allowsCommand("sudo -Z valor rm -rf x")).toBe(false);
    expect(allowsCommand("timeout 5 rm -rf x")).toBe(false);
    expect(allowsCommand("timeout -s KILL 5 rm -rf x")).toBe(false);
    expect(allowsCommand("timeout --signal=KILL 5s kill 1")).toBe(false);
    expect(allowsCommand("nice -n 5 rm -rf x")).toBe(false);
    expect(allowsCommand("nice -5 rm -rf x")).toBe(false);
    expect(allowsCommand("nohup rm -rf x")).toBe(false);
    expect(allowsCommand("stdbuf -o L rm -rf x")).toBe(false);
    expect(allowsCommand("stdbuf -oL rm -rf x")).toBe(false);
    expect(allowsCommand("ionice -c 3 rm -rf x")).toBe(false);
    expect(allowsCommand("ionice -c3 -n7 nice -n 5 timeout 9 rm -rf x")).toBe(false);
    expect(allowsCommand("env --opcao-nova valor rm -rf x")).toBe(false);
    expect(allowsCommand("xargs --opcao-nova valor rm -rf")).toBe(false);
    expect(allowsCommand("time --opcao-nova valor rm -rf x")).toBe(false);
    expect(allowsCommand("exec -Z valor rm -rf x")).toBe(false);
    expect(allowsCommand("doas -Z valor rm -rf x")).toBe(false);
    expect(allowsCommand("nohup --opcao-nova valor rm -rf x")).toBe(false);
    expect(allowsCommand("timeout -- 5 rm -rf x")).toBe(false);
  });

  test("wrappers com comando inofensivo continuam passando", () => {
    expect(allowsCommand("timeout 60 bun test")).toBe(true);
    expect(allowsCommand("nice -n 10 bun test")).toBe(true);
    expect(allowsCommand("stdbuf -oL bun test")).toBe(true);
    expect(allowsCommand("ionice -c 3 git status")).toBe(true);
    expect(allowsCommand("sudo --opcao-nova ls -la")).toBe(true);
    expect(allowsCommand("nohup bun run dev")).toBe(true);
  });
});

describe("S2.3 protected_paths: configuração de política em .ai/*.toml", () => {
  const root = mkdtempSync(join(tmpdir(), "hx-policy-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const allows = (tool: string, path: string): boolean => {
    const h = new HookRegistry();
    registerProtected(h, { projectRoot: root });
    return h.checkToolCall(tool, { path }).allow;
  };

  test("escrita em .ai/workers.toml e outros .ai/*.toml é negada", () => {
    expect(allows("write_file", ".ai/workers.toml")).toBe(false);
    expect(allows("edit_file", ".ai/workers.toml")).toBe(false);
    expect(allows("write_file", "./.ai/politica.toml")).toBe(false);
    expect(allows("write_file", ".ai/CONTEXT.md")).toBe(true);
    expect(allows("read_file", ".ai/workers.toml")).toBe(true);
  });
});

// S2.4: tsc checa .ai/hooks/*.ts diretamente, não só o que os testes importam.
test("S2.4 tsconfig inclui .ai/hooks", async () => {
  const tsconfig = (await Bun.file(join(import.meta.dir, "../../tsconfig.json")).json()) as {
    include: string[];
  };
  expect(tsconfig.include).toContain(".ai/hooks");
});

// PROMPTING.md: o motivo que o modelo vê é inglês e começa com `BLOCKED:`; o loop o
// repassa verbatim (sem prefixo dobrado).
describe("C7 motivos de bloqueio dos hooks começam com BLOCKED:", () => {
  const root = mkdtempSync(join(tmpdir(), "hx-blocked-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("security_monitor", () => {
    const h = new HookRegistry();
    registerSecurity(h);
    const d = h.checkToolCall("run_command", { command: "rm -rf build" });
    expect(d.allow).toBe(false);
    expect(d.reason).toMatch(/^BLOCKED: run_command 'rm -rf build': potentially destructive/);
    expect(d.reason).toContain("recursive/forced rm");
  });

  test("protected_paths (padrão protegido e fora da raiz)", () => {
    const h = new HookRegistry();
    registerProtected(h, { projectRoot: root });
    const inside = h.checkToolCall("write_file", { path: "config.toml" });
    expect(inside.reason).toMatch(/^BLOCKED: write_file on 'config.toml': .*'config.toml'/);
    const outside = h.checkToolCall("edit_file", { path: "/etc/passwd" });
    expect(outside.reason).toMatch(
      /^BLOCKED: edit_file on '\/etc\/passwd': .*outside the project root/,
    );
  });
});

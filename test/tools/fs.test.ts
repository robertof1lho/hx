import { expect, test } from "bun:test";
// paridade: reference/tests/test_tools.py, test_operations.py
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sandbox, fsTools } from "../../src/tools/fs.ts";
import { fakeOps } from "../fake-ops.ts";

// ADR-0027 / SPEC-0014 W5: o Sandbox devolve caminho com "/" (no Windows, `join` usa "\").
const fwd = (p: string): string => p.replace(/\\/g, "/");

function proj(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-fs-"));
  mkdirSync(join(d, "src"));
  writeFileSync(join(d, "src", "app.ts"), "export const x = 1;\n");
  return d;
}

test("sandbox contém o caminho — nega escape", () => {
  const sb = new Sandbox(proj());
  expect(() => sb.resolve("../fora")).toThrow(/outside the sandbox/);
  expect(() => sb.resolve("../projeto-vizinho/x")).toThrow(); // prefixo parecido
  expect(() => sb.resolve("..\\fora.txt")).toThrow(/outside the sandbox/); // separador Windows
  expect(() => sb.resolve("sub\\..\\..\\fora")).toThrow(/outside the sandbox/);
});

test("read_file / write_file / edit_file", async () => {
  const tools = fsTools(new Sandbox(proj()));
  const read = tools.find((t) => t.name === "read_file")!;
  const write = tools.find((t) => t.name === "write_file")!;
  const edit = tools.find((t) => t.name === "edit_file")!;
  expect(await write.fn({ path: "novo.txt", content: "a\nb\n" })).toMatch(/^ok:/);
  expect(await read.fn({ path: "novo.txt" })).toContain("1\ta");
  expect(await edit.fn({ path: "novo.txt", old: "a", new: "A" })).toMatch(/edited/);
  expect(await edit.fn({ path: "novo.txt", old: "ZZZ", new: "" })).toMatch(
    /^ERROR: 'old' not found/,
  );
});

test("sandbox restringe leitura e escrita aos grants", async () => {
  const tools = fsTools(new Sandbox(proj(), { readPaths: ["src/**"], writePaths: ["src/**"] }));
  const read = tools.find((t) => t.name === "read_file")!;
  const write = tools.find((t) => t.name === "write_file")!;
  expect(() => read.fn({ path: "fora.txt" })).toThrow("path not granted for read");
  expect(() => write.fn({ path: "fora.txt", content: "x" })).toThrow("path not granted for write");
  expect(await write.fn({ path: "src/novo.ts", content: "export {};" })).toMatch(/^ok:/);
});

test("edit_file: substituição é literal, não interpreta $& / $1", async () => {
  const sb = new Sandbox(proj());
  const tools = fsTools(sb);
  const write = tools.find((t) => t.name === "write_file")!;
  const read = tools.find((t) => t.name === "read_file")!;
  const edit = tools.find((t) => t.name === "edit_file")!;
  await write.fn({ path: "s.sh", content: "echo ALVO\n" });
  await edit.fn({ path: "s.sh", old: "ALVO", new: 'preço=$& e "$1"' });
  expect(await read.fn({ path: "s.sh" })).toContain('preço=$& e "$1"');
});

// SPEC-0013 Q27: a contenção resolve symlink (realpath do ancestral existente).
// ADR-0027 / SPEC-0014 W6: symlinks need admin or developer mode on Windows.
test.skipIf(process.platform === "win32")(
  "Q27.1 write_file via symlink para /tmp dá erro",
  async () => {
    const d = proj();
    const fora = mkdtempSync(join(tmpdir(), "hx-fora-"));
    symlinkSync(fora, join(d, "link"));
    const write = fsTools(new Sandbox(d)).find((t) => t.name === "write_file")!;
    expect(() => write.fn({ path: "link/x.txt", content: "x" })).toThrow(/outside the sandbox/);
    expect(existsSync(join(fora, "x.txt"))).toBe(false);
  },
);

// ADR-0027 / SPEC-0014 W6: symlinks need admin or developer mode on Windows.
test.skipIf(process.platform === "win32")(
  "Q27.2 read_file via symlink para fora dá erro",
  async () => {
    const d = proj();
    const fora = mkdtempSync(join(tmpdir(), "hx-fora-"));
    writeFileSync(join(fora, "segredo.txt"), "s");
    symlinkSync(join(fora, "segredo.txt"), join(d, "s.txt"));
    const read = fsTools(new Sandbox(d)).find((t) => t.name === "read_file")!;
    expect(() => read.fn({ path: "s.txt" })).toThrow(/outside the sandbox/);
  },
);

// S1a: a contenção por realpath vale em qualquer backend que implemente
// `Operations.realpath` (ssh/container resolvem DENTRO do backend). Operations falso
// com um "filesystem" de symlinks: prefixo → destino.
function opsWithLinks(links: Record<string, string>, root = "/remoto") {
  const calls: string[] = [];
  const ops = {
    ...fakeOps(),
    root,
    realpath(p: string): string {
      calls.push(p);
      const longestFirst = Object.entries(links).sort((a, b) => b[0].length - a[0].length);
      for (const [from, to] of longestFirst) {
        if (p === from || p.startsWith(`${from}/`)) return to + p.slice(from.length);
      }
      return p;
    },
  };
  return { ops, calls };
}

test("S1a.6: backend remoto — symlink para fora da raiz é negado em leitura e escrita", () => {
  const { ops } = opsWithLinks({ "/remoto/link": "/etc" });
  const sb = new Sandbox(ops);
  expect(() => sb.resolve("link/passwd")).toThrow(/outside the sandbox.*\/etc\/passwd/);
  expect(() => sb.resolve("link/novo.txt", "write")).toThrow(/outside the sandbox/);
  expect(() => sb.resolve("link")).toThrow(/outside the sandbox/);
});

test("S1a.7: backend remoto — caminho interno passa; raiz que é symlink não bloqueia a si mesma", () => {
  const plain = new Sandbox(opsWithLinks({}).ops);
  expect(plain.resolve("src/a.ts")).toBe("/remoto/src/a.ts");
  // /remoto → /srv/real: o realpath do filho começa com o realpath da raiz
  const sb = new Sandbox(opsWithLinks({ "/remoto": "/srv/real" }).ops);
  expect(sb.resolve("src/a.ts")).toBe("/remoto/src/a.ts");
  // prefixo parecido não conta como dentro: /srv/real-outro
  const sneaky = new Sandbox(
    opsWithLinks({ "/remoto": "/srv/real", "/remoto/x": "/srv/real-outro" }).ops,
  );
  expect(() => sneaky.resolve("x/f")).toThrow(/outside the sandbox/);
});

test("S1a.8: realpath do backend falhando nega o acesso (falha fechada)", () => {
  const ops = {
    ...fakeOps(),
    realpath(): string {
      throw new Error("ssh: connection refused");
    },
  };
  expect(() => new Sandbox(ops).resolve("a.txt")).toThrow(/realpath.*connection refused/);
});

test("S1a.9: a raiz real é resolvida uma vez quando a raiz existe", () => {
  const { ops, calls } = opsWithLinks({});
  const sb = new Sandbox({ ...ops, exists: () => true });
  sb.resolve("a");
  sb.resolve("b");
  sb.resolve("c");
  expect(calls.filter((c) => c === "/remoto").length).toBe(1);
  expect(calls.filter((c) => c !== "/remoto").length).toBe(3);
});

test("S1a.10: backend sem realpath (ex.: jail) segue só com a checagem textual", () => {
  expect(new Sandbox(fakeOps()).resolve("a/b.txt")).toBe("/remoto/a/b.txt");
  expect(() => new Sandbox(fakeOps()).resolve("../x")).toThrow(/outside the sandbox/);
});

// ADR-0027 / SPEC-0014 W6: symlinks need admin or developer mode on Windows.
test.skipIf(process.platform === "win32")(
  "S1a.11: local — symlink pendente (destino ainda inexistente) para fora é negado",
  () => {
    const d = proj();
    const fora = mkdtempSync(join(tmpdir(), "hx-fora-"));
    symlinkSync(join(fora, "novo.txt"), join(d, "pendente.txt"));
    const write = fsTools(new Sandbox(d)).find((t) => t.name === "write_file")!;
    expect(() => write.fn({ path: "pendente.txt", content: "x" })).toThrow(/outside the sandbox/);
    expect(existsSync(join(fora, "novo.txt"))).toBe(false);
    // pendente para dentro da raiz continua permitido
    symlinkSync(join(d, "interno-novo.txt"), join(d, "pendente-ok.txt"));
    expect(new Sandbox(d).resolve("pendente-ok.txt", "write")).toBe(
      fwd(join(d, "pendente-ok.txt")),
    );
  },
);

// SPEC-0013 Q26 — só a checagem; a cascata não entra sem relatório A×B (Q26.2).
test("Q26.1 edição após modificação externa pós-leitura falha com 'releia o arquivo'", async () => {
  const d = proj();
  const tools = fsTools(new Sandbox(d));
  const read = tools.find((t) => t.name === "read_file")!;
  const edit = tools.find((t) => t.name === "edit_file")!;
  await read.fn({ path: "src/app.ts" });
  writeFileSync(join(d, "src", "app.ts"), "export const x = 1;\nexport const y = 2;\n");
  expect(await edit.fn({ path: "src/app.ts", old: "x = 1", new: "x = 3" })).toMatch(
    /read the file again/,
  );
  await read.fn({ path: "src/app.ts" });
  expect(await edit.fn({ path: "src/app.ts", old: "x = 1", new: "x = 3" })).toMatch(/edited/);
  // a própria edição não conta como modificação externa
  expect(await edit.fn({ path: "src/app.ts", old: "y = 2", new: "y = 4" })).toMatch(/edited/);
});

test("Q26.3 casamento ambíguo é recusado listando as ocorrências", async () => {
  const d = proj();
  writeFileSync(join(d, "dup.txt"), "a\nfoo\nb\nfoo\n");
  const edit = fsTools(new Sandbox(d)).find((t) => t.name === "edit_file")!;
  const out = await edit.fn({ path: "dup.txt", old: "foo", new: "bar" });
  expect(out).toMatch(/^ERROR: 'old' appears 2 times/);
  expect(out).toContain("line 2");
  expect(out).toContain("line 4");
});

// ---------- SPEC-0011 F31 / SPEC-0013 Q44: política do worker (segredos e escopo real) ----------
function scoped(): string {
  const d = proj();
  mkdirSync(join(d, "docs"));
  writeFileSync(join(d, ".env"), "TOKEN=abc\n");
  writeFileSync(join(d, "docs", ".env"), "TOKEN=docs\n");
  writeFileSync(join(d, "docs", ".env.example"), "TOKEN=\n");
  writeFileSync(join(d, "docs", "server.pem"), "-----BEGIN-----\n");
  writeFileSync(join(d, "docs", "ok.md"), "# ok\n");
  mkdirSync(join(d, "docs", ".ssh"));
  writeFileSync(join(d, "docs", ".ssh", "id_ed25519"), "k\n");
  mkdirSync(join(d, ".ai", "runs", "r1"), { recursive: true });
  writeFileSync(join(d, ".ai", "runs", "r1", "events.jsonl"), "{}\n");
  return d;
}

test("F31.8 segredos são negados mesmo dentro de read_paths (leitura e escrita)", () => {
  const d = scoped();
  const sb = new Sandbox(d, {
    readPaths: ["docs/**", "src/**", ".ai/**", "**"],
    writePaths: ["docs/**"],
    denySecrets: true,
  });
  for (const p of [".env", "docs/.env", "docs/server.pem", "docs/.ssh/id_ed25519", ".git/config"]) {
    expect(() => sb.resolve(p)).toThrow(/secret|credenciais|\.git/);
  }
  expect(() => sb.resolve(".ai/runs/r1/events.jsonl")).toThrow(/run logs/);
  expect(() => sb.resolve("docs/.env", "write")).toThrow(/secret/);
  expect(() => sb.resolve("docs/novo.key", "write")).toThrow(/secret/);
  // controle: modelos sem valor e arquivos comuns continuam acessíveis
  expect(sb.resolve("docs/.env.example")).toBe(fwd(join(d, "docs", ".env.example")));
  expect(sb.resolve("docs/ok.md")).toBe(fwd(join(d, "docs", "ok.md")));
});

test("F31.8 sem denySecrets o comportamento anterior se mantém (agente em processo)", () => {
  const d = scoped();
  expect(new Sandbox(d).resolve(".env")).toBe(fwd(join(d, ".env")));
});

test("F31.8 read_file do worker nega o segredo em vez de devolver o conteúdo", () => {
  const d = scoped();
  const sb = new Sandbox(d, { readPaths: ["docs/**"], denySecrets: true });
  const read = fsTools(sb).find((t) => t.name === "read_file")!;
  expect(() => read.fn({ path: "docs/.env" })).toThrow(/secret/);
});

// ADR-0027 / SPEC-0014 W6: symlinks need admin or developer mode on Windows.
test.skipIf(process.platform === "win32")(
  "F31.9 symlink dentro do projeto para arquivo FORA do escopo efetivo é negado pelo caminho real",
  () => {
    const d = scoped();
    // docs/atalho.md → src/app.ts: o texto do caminho está em docs/**, o destino real não
    symlinkSync(join(d, "src", "app.ts"), join(d, "docs", "atalho.md"));
    // docs/env-link → ../.env: destino é segredo e está fora de docs/**
    symlinkSync(join(d, ".env"), join(d, "docs", "env-link"));
    const sb = new Sandbox(d, {
      readPaths: ["docs/**"],
      writePaths: ["docs/**"],
      denySecrets: true,
    });
    expect(() => sb.resolve("docs/atalho.md")).toThrow(/not granted for read/);
    expect(() => sb.resolve("docs/atalho.md", "write")).toThrow(/not granted for write/);
    expect(() => sb.resolve("docs/env-link")).toThrow();
    // symlink que fica dentro do escopo continua valendo
    symlinkSync(join(d, "docs", "ok.md"), join(d, "docs", "ok-link.md"));
    expect(sb.resolve("docs/ok-link.md")).toBe(fwd(join(d, "docs", "ok-link.md")));
  },
);

// ADR-0027 / SPEC-0014 W6: symlinks need admin or developer mode on Windows.
test.skipIf(process.platform === "win32")(
  "F31.9 sem escopo declarado (agente em processo) symlink interno segue permitido",
  () => {
    const d = scoped();
    symlinkSync(join(d, "src", "app.ts"), join(d, "docs", "atalho.md"));
    expect(new Sandbox(d).resolve("docs/atalho.md")).toBe(fwd(join(d, "docs", "atalho.md")));
  },
);

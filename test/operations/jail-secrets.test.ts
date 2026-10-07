// SPEC-0011 F31: política de segredos de arquivo (nome/caminho), usada pelas ferramentas de
// arquivo do worker e pelo `--mask` do jail por caminho.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findSecretPaths, isSecretPath, secretReason } from "../../src/operations/secrets.ts";

test("F31.8 isSecretPath: ambiente, credenciais, chaves, .git, .ssh e logs de run", () => {
  for (const p of [
    ".env",
    "app/.env",
    ".env.local",
    ".env.production",
    "docs/ENV/.ENV",
    ".npmrc",
    ".netrc",
    "x/.git-credentials",
    "server.pem",
    "certs/tls.key",
    "id_rsa",
    "home/.ssh/config",
    ".aws/credentials",
    ".git/config",
    "sub/.git/HEAD",
    ".ai/runs/r1/events.jsonl",
    ".hx/runs/r1/state.json",
    "keystore.jks",
  ]) {
    expect(isSecretPath(p)).toBe(true);
  }
});

test("F31.8 isSecretPath: modelos, chave pública e código comum seguem legíveis", () => {
  for (const p of [
    ".env.example",
    ".env.sample",
    ".env.template",
    "id_rsa.pub",
    "src/secrets.ts", // nome parecido, não é credencial
    "docs/chaves.md",
    ".ai/workers.toml",
    ".ai/agents/curator.md",
    "README.md",
    "src/env.ts",
    "runs/notas.md", // `runs` sem `.ai`/`.hx` à frente
  ]) {
    expect(isSecretPath(p)).toBe(false);
  }
  expect(secretReason("a/.env")).toMatch(/secret file/);
  expect(secretReason(".git/config")).toMatch(/\.git/);
  expect(secretReason("ok.md")).toBeNull();
});

function tree(): string {
  const root = mkdtempSync(join(tmpdir(), "hx-secrets-"));
  for (const d of ["src/lib", "docs/.ssh", "node_modules/pkg", ".git", ".ai/runs/r1"]) {
    mkdirSync(join(root, d), { recursive: true });
  }
  for (const f of [
    "src/.env",
    "src/lib/tls.pem",
    "src/lib/ok.ts",
    "docs/.env.example",
    "docs/.ssh/id_ed25519",
    "node_modules/pkg/.env", // não se desce em node_modules
    ".git/config",
    ".git/HEAD",
    ".ai/runs/r1/events.jsonl",
    "README.md",
  ]) {
    writeFileSync(join(root, f), "x");
  }
  return root;
}

test("F31.13 findSecretPaths: acha os segredos, pula node_modules, mascara .ai/runs e .ssh inteiros", () => {
  const root = tree();
  const found = findSecretPaths([root])
    .map((p) => p.slice(root.length + 1))
    .sort();
  expect(found).toEqual([".ai/runs", ".git", "docs/.ssh", "src/.env", "src/lib/tls.pem"]);
});

test("F31.16 findSecretPaths com keepGit: só a config do .git é mascarada", () => {
  const root = tree();
  const found = findSecretPaths([root], { keepGit: true }).map((p) => p.slice(root.length + 1));
  expect(found).toContain(".git/config");
  expect(found).not.toContain(".git");
  expect(found).not.toContain(".git/HEAD");
});

// ADR-0027 / SPEC-0014 W6: symlinks need admin or developer mode on Windows.
test.skipIf(process.platform === "win32")(
  "F31.13 findSecretPaths não segue symlink e ignora caminho ausente",
  () => {
    const root = tree();
    const fora = mkdtempSync(join(tmpdir(), "hx-secrets-fora-"));
    writeFileSync(join(fora, ".env"), "x");
    symlinkSync(fora, join(root, "src", "link-fora"));
    const found = findSecretPaths([root, join(root, "nao-existe")]).map((p) =>
      p.slice(root.length + 1),
    );
    expect(found.some((p) => p.includes("link-fora"))).toBe(false);
  },
);

test("F31.13 findSecretPaths falha FECHADO quando a varredura estoura o limite (não deixa segredo sem máscara)", () => {
  const root = tree();
  expect(() => findSecretPaths([root], { maxEntries: 3 })).toThrow(/excedeu 3 entradas/);
});

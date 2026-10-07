// SPEC-0017 D9: `hx init` escreve `[[lsp.servers]]` COMENTADO por pilha detectada, sem instalar
// nem ligar nada; descomentado, o exemplo carrega como config válido.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configTemplate } from "../../src/cli-commands/init.ts";
import { detectStack } from "../../src/cli-commands/project-template.ts";
import { loadConfig } from "../../src/config/index.ts";

function root(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "hx-init-lsp-"));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return dir;
}

const uncomment = (text: string): string =>
  text
    .split("\n")
    .filter(
      (l) =>
        /^# (\[\[lsp\.servers\]\]|name|command|args|languages|initialization_options) /.test(l) ||
        l === "# [[lsp.servers]]",
    )
    .map((l) => l.slice(2))
    .join("\n");

test("D9: TS/Node → exemplo comentado do typescript-language-server, desligado", async () => {
  const dir = root({ "package.json": '{"scripts":{"test":"bun test"}}' });
  const text = configTemplate(dir, "v0", "local", detectStack(dir));
  expect(text).toContain("# [[lsp.servers]]");
  expect(text).toContain('# command = "typescript-language-server"');
  expect(text).not.toMatch(/^\[\[lsp\.servers\]\]/m);
  writeFileSync(join(dir, "config.toml"), text);
  expect((await loadConfig(dir)).lsp.servers).toBeUndefined();
  // descomentado, vale (outro diretório: o TOML carregado fica em cache por caminho)
  const on = root({});
  writeFileSync(join(on, "config.toml"), uncomment(text));
  expect((await loadConfig(on)).lsp.servers?.map((s) => [s.name, s.command, s.languages])).toEqual([
    ["typescript", "typescript-language-server", [".ts", ".tsx", ".js", ".jsx"]],
  ]);
});

test("D4: exemplo TS desliga o servidor só-sintaxe e pede typescript@5 (o 7 não traz tsserver.js)", async () => {
  const dir = root({ "package.json": '{"scripts":{"test":"bun test"}}' });
  const text = configTemplate(dir, "v0", "local", detectStack(dir));
  expect(text).toContain('# initialization_options = { tsserver = { useSyntaxServer = "never" } }');
  expect(text).toContain("npm i -D typescript-language-server typescript@5");
  const on = root({});
  writeFileSync(join(on, "config.toml"), uncomment(text));
  expect((await loadConfig(on)).lsp.servers?.[0]?.initializationOptions).toEqual({
    tsserver: { useSyntaxServer: "never" },
  });
  // as outras pilhas não ganham opções de TS
  const py = root({ "pyproject.toml": "" });
  expect(configTemplate(py, "v0", "local", detectStack(py))).not.toContain(
    "initialization_options",
  );
});

test("D9: um exemplo por pilha (Python, Go, Rust); sem pilha, nenhum", () => {
  const multi = root({ "pyproject.toml": "", "go.mod": "", "Cargo.toml": "" });
  const text = configTemplate(multi, "v0", "local", detectStack(multi));
  for (const cmd of ["pyright-langserver", "gopls", "rust-analyzer"]) {
    expect(text).toContain(`# command = "${cmd}"`);
  }
  expect(text).not.toContain("typescript-language-server");
  const vazio = root({});
  expect(configTemplate(vazio, "v0", "local", detectStack(vazio))).not.toContain("lsp.servers");
});

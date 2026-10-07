// SPEC-0017 C8: `[[lsp.servers]]` malformado falha fechado na carga do config, citando o campo.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";

async function load(
  body: string,
): Promise<{ error: string; cfg?: Awaited<ReturnType<typeof loadConfig>> }> {
  const dir = mkdtempSync(join(tmpdir(), "hx-lspcfg-"));
  writeFileSync(join(dir, "config.toml"), body);
  return loadConfig(dir).then(
    (cfg) => ({ error: "", cfg }),
    (e: unknown) => ({ error: String(e) }),
  );
}

const ok =
  '[[lsp.servers]]\nname = "ts"\ncommand = "typescript-language-server"\nargs = ["--stdio"]\nlanguages = [".ts", ".tsx"]\n';

test("C8: entrada válida vira LspServerConfig com padrões", async () => {
  const { error, cfg } = await load(ok);
  expect(error).toBe("");
  expect(cfg?.lsp.servers).toEqual([
    {
      name: "ts",
      command: "typescript-language-server",
      args: ["--stdio"],
      env: {},
      languages: [".ts", ".tsx"],
      timeoutS: 30,
      readyTimeoutS: 30,
    },
  ]);
  const root = await load(`${ok}root_uri = "packages/web"\ntimeout_s = 60\n`);
  expect(root.cfg?.lsp.servers?.[0]).toMatchObject({ rootUri: "packages/web", timeoutS: 60 });
});

test("C8: sem [[lsp.servers]] o recurso fica desligado", async () => {
  expect((await load("")).cfg?.lsp.servers).toBeUndefined();
});

test("C8: sem command falha citando command", async () => {
  const { error } = await load('[[lsp.servers]]\nname = "ts"\nlanguages = [".ts"]\n');
  expect(error).toContain("[[lsp.servers]] #1 'ts': command");
});

test("C8: name duplicado falha citando name", async () => {
  const { error } = await load(`${ok}${ok.replace('".ts", ".tsx"', '".js"')}`);
  expect(error).toContain("[[lsp.servers]] #2: name 'ts' repetido");
});

test("C8: languages vazio ou ausente falha citando languages", async () => {
  expect(
    (await load('[[lsp.servers]]\nname = "ts"\ncommand = "x"\nlanguages = []\n')).error,
  ).toContain("languages");
  expect((await load('[[lsp.servers]]\nname = "ts"\ncommand = "x"\n')).error).toContain(
    "languages",
  );
});

test("C8: name inválido, extensão em dois servidores e timeout_s inválido falham", async () => {
  expect(
    (await load('[[lsp.servers]]\nname = "a b"\ncommand = "x"\nlanguages = [".ts"]\n')).error,
  ).toContain("name");
  const dup = `${ok}[[lsp.servers]]\nname = "outro"\ncommand = "y"\nlanguages = [".TS"]\n`;
  expect((await load(dup)).error).toContain("'.ts' já coberta pelo servidor 'ts'");
  expect((await load(`${ok}timeout_s = 0\n`)).error).toContain("timeout_s");
  expect((await load(`${ok.replace("args", "args = 1\n#")}`)).error).toContain("args");
});

test("D4: initialization_options passa literal (chaves sem conversão) e ready_timeout_s é lido", async () => {
  const { error, cfg } = await load(
    `${ok}initialization_options = { tsserver = { useSyntaxServer = "never" }, preferences = { quotePreference = "double" } }\nready_timeout_s = 5\n`,
  );
  expect(error).toBe("");
  expect(cfg?.lsp.servers?.[0]).toMatchObject({
    initializationOptions: {
      tsserver: { useSyntaxServer: "never" },
      preferences: { quotePreference: "double" },
    },
    readyTimeoutS: 5,
  });
});

test("D4: initialization_options que não é tabela e ready_timeout_s inválido falham citando o campo", async () => {
  expect((await load(`${ok}initialization_options = "never"\n`)).error).toContain(
    "initialization_options",
  );
  expect((await load(`${ok}ready_timeout_s = -1\n`)).error).toContain("ready_timeout_s");
});

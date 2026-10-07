// ADR-0028 / SPEC-0014 D4: o teto de comandos e de rede dos workers vem do projeto — comandos dos
// portões ∪ `allow_commands` da política; rede = o que a política declara. Ferramentas, caminhos
// e skills continuam como interseção com o vanilla (ADR-0016).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseNetworkAllowlist } from "../../src/operations/jail.ts";
import { allowlistReason, parsePrefixes } from "../../src/tools/shell.ts";
import { resolveWorkerCapabilities } from "../../src/workers/capabilities.ts";
import { type WorkerPolicy, loadWorkerPolicies } from "../../src/workers/config.ts";
import { VANILLA_WORKER_PROFILES, isProjectDecided } from "../../src/workers/profiles.ts";

async function policies(toml: string): Promise<Record<string, WorkerPolicy>> {
  const root = mkdtempSync(join(tmpdir(), "hx-cap-projeto-"));
  mkdirSync(join(root, ".hx"));
  writeFileSync(join(root, ".hx", "workers.toml"), toml);
  return loadWorkerPolicies(root);
}

const PYTHON_WRITER = `
[workers.code-writer]
base = "code-writer"
read_paths = ["src/**", "tests/**", "pyproject.toml"]
write_paths = ["src/**", "tests/**"]
tools = ["read_file", "write_file", "edit_file", "run_command"]
allow_commands = ["ruff check ."]
`;

const allowed = (commands: string[], cmd: string): boolean =>
  allowlistReason(cmd, parsePrefixes(commands), "/app") === null;

test("SPEC-0014 G2: code-writer num projeto Python roda pytest quando é comando de portão", async () => {
  const policy = (await policies(PYTHON_WRITER))["code-writer"];
  if (!policy) throw new Error("política ausente");
  const cap = resolveWorkerCapabilities(policy, {}, { gateCommands: ["pytest", "ruff check ."] });
  expect(cap.allowCommands).toEqual(["ruff check .", "pytest"]);
  expect(allowed(cap.allowCommands, "pytest tests/test_x.py -k carrinho")).toBe(true);
  expect(allowed(cap.allowCommands, "ruff check src")).toBe(false); // prefixo inteiro: "ruff check ."
});

test("SPEC-0014 G2: continua sem rodar comando fora dos portões e da allowlist", async () => {
  const policy = (await policies(PYTHON_WRITER))["code-writer"];
  if (!policy) throw new Error("política ausente");
  const cap = resolveWorkerCapabilities(policy, {}, { gateCommands: ["pytest"] });
  for (const cmd of ["bun test", "pip install requests", "curl https://example.com", "rm -rf src"])
    expect(allowed(cap.allowCommands, cmd)).toBe(false);
  // grant só restringe: pedir um comando fora do teto falha
  expect(() =>
    resolveWorkerCapabilities(
      policy,
      { allowCommands: ["make deploy"] },
      { gateCommands: ["pytest"] },
    ),
  ).toThrow("allow_commands do grant excede a política do projeto");
  expect(
    resolveWorkerCapabilities(policy, { allowCommands: ["pytest"] }, { gateCommands: ["pytest"] })
      .allowCommands,
  ).toEqual(["pytest"]);
});

test("SPEC-0014 G2: worker sem run_command não herda os comandos dos portões", async () => {
  const policy = (
    await policies(`
[workers.leitor]
base = "reader"
read_paths = ["src/**"]
tools = ["read_file"]
`)
  ).leitor;
  if (!policy) throw new Error("política ausente");
  expect(resolveWorkerCapabilities(policy, {}, { gateCommands: ["pytest"] }).allowCommands).toEqual(
    [],
  );
});

test("SPEC-0014 G6: um projeto libera example.com a um worker (allowlist Q38 alcançável)", async () => {
  const policy = (
    await policies(`
[workers.code-writer]
base = "code-writer"
read_paths = ["src/**"]
write_paths = ["src/**"]
tools = ["read_file", "run_command"]
allow_commands = ["pytest"]
network = ["example.com"]
`)
  )["code-writer"];
  if (!policy) throw new Error("política ausente");
  const cap = resolveWorkerCapabilities(policy);
  expect(cap.network).toEqual(["example.com"]);
  expect(parseNetworkAllowlist(cap.network)).toEqual(["example.com"]);
  // grant pode restringir a rede? não: rede nunca é delegável (só a política a define)
  expect(() => resolveWorkerCapabilities(policy, { network: [] })).toThrow(/delegável/);
});

test("ADR-0028: os vanilla não fixam comando de pilha nem rede; o projeto decide", () => {
  for (const name of ["code-writer", "test-runner", "reviewer"]) {
    const caps = VANILLA_WORKER_PROFILES[name]?.capabilities;
    if (!caps) throw new Error(`vanilla ausente: ${name}`);
    expect(isProjectDecided(caps.allowCommands)).toBe(true);
    expect(isProjectDecided(caps.network)).toBe(true);
    expect([...caps.allowCommands]).toEqual(["*"]);
  }
  expect(JSON.stringify(VANILLA_WORKER_PROFILES)).not.toMatch(/bun |loopback/);
  // perfis sem shell não ganham comandos
  expect(VANILLA_WORKER_PROFILES.reader?.capabilities.allowCommands).toEqual([]);
  expect(VANILLA_WORKER_PROFILES.curator?.capabilities.allowCommands).toEqual([]);
  // listas derivadas do vanilla não herdam o "aceita tudo"
  const derived = VANILLA_WORKER_PROFILES["code-writer"]?.capabilities.allowCommands.filter(
    () => true,
  );
  expect(derived?.includes("rm")).toBe(false);
});

test("ADR-0028: ferramentas e skills continuam como interseção com o vanilla", async () => {
  await expect(
    policies(`
[workers.r]
base = "reader"
tools = ["read_file", "run_command"]
`),
  ).rejects.toThrow(/tools contém capacidade não permitida: run_command/);
});

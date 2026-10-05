// Barras invertidas como o bash (SPEC-0013 Q53): o filtro tem de enxergar o MESMO comando
// que o bash executa. Casos reais: run 20261005T201818-f5c59e (observatório, F3d-3),
// `grep` de leitura recusados porque `\"` fechava as aspas e o `|` da regex virava pipe.
import { expect, test } from "bun:test";
import { parseCommand } from "../../src/tools/shell.ts";

const REAIS = [
  String.raw`grep -o -E "\"(args|result)\": .{0,120}" test/fixtures/runs-reais/payload/events.jsonl`,
  String.raw`grep -o -E "\"(seq|kind|agent|tool|ok|iteration|model|inTokens|outTokens|usd|ts)\": [^,]{1,40}," test/fixtures/runs-reais/payload/events.jsonl`,
  String.raw`grep -o -E -e "\"(args|result)\": .{0,100}" -e "\"(ok|ms|ts)\": [^,]{1,20}" test/fixtures/runs-reais/payload/events.jsonl`,
  String.raw`grep -o -E "\"kind\": ?\"[a-z_]+\"|\"ts\": ?[0-9.]+|\"task\": ?\".{0,40}|\"outcome\": ?\"[a-z_]+\"" test/fixtures/runs-reais/agentico/events.jsonl`,
  String.raw`grep -o "^{\"ts\": [0-9.]*, \"runId\": \"[^\"]*\", \"seq\": [0-9]*, \"kind\": \"[a-z_]*\", \"agent\": \"[a-z]*\"[^[]\{0,300\}" test/fixtures/runs-reais/payload/events.jsonl`,
];

// argv que o bash produz para `cmd`, sem executar o programa: troca o programa por printf.
function bashArgv(cmd: string): string[] {
  const args = cmd.replace(/^\S+/, "");
  const p = Bun.spawnSync(["bash", "-c", `set -f; f() { printf '%s\\0' "$@"; }; f ${args}`]);
  return p.stdout.toString().split("\0").slice(0, -1);
}

function tokensOf(cmd: string): string[][] {
  const r = parseCommand(cmd);
  if ("error" in r) throw new Error(r.error);
  return r.parts.map((p) => p.tokens);
}

test("Q53.1: os comandos reais recusados viram UMA parte, com os argumentos que o bash vê", () => {
  for (const cmd of REAIS) {
    const parts = tokensOf(cmd);
    expect(parts.length).toBe(1);
    expect(parts[0]?.slice(1)).toEqual(bashArgv(cmd));
  }
});

test("Q53.2: barra invertida fora de aspas — `\\|`, `\\;` e `\\ ` são literais, como no bash", () => {
  for (const cmd of [
    String.raw`grep a\|b src`,
    String.raw`grep a\;b src`,
    String.raw`grep a\ b src`,
  ]) {
    const parts = tokensOf(cmd);
    expect(parts.length).toBe(1);
    expect(parts[0]?.slice(1)).toEqual(bashArgv(cmd));
  }
});

test('Q53.3: entre aspas duplas só \\" \\\\ \\$ \\` escapam; o resto mantém a barra', () => {
  const cmd = String.raw`grep "a\"b\\c\$d\nx" src`;
  expect(tokensOf(cmd)[0]?.slice(1)).toEqual(bashArgv(cmd));
  expect(tokensOf(cmd)[0]?.[1]).toBe(String.raw`a"b\c$d\nx`);
});

test("Q53.4: segurança — operador real continua dividindo; substituição continua recusada", () => {
  expect(tokensOf(String.raw`grep "a\"" src | rm -rf x`).map((t) => t[0])).toEqual(["grep", "rm"]);
  const sub = { error: "command substitution (` or $() is not allowed" };
  expect(parseCommand(String.raw`grep "$(id)" src`)).toEqual(sub);
  expect(parseCommand('grep "`id`" src')).toEqual(sub);
  expect(parseCommand(String.raw`grep "a\\$(id)" src`)).toEqual(sub);
  // escapado, é texto literal para o bash: permitido
  expect(tokensOf(String.raw`grep "\$(id)" src`)[0]?.[1]).toBe("$(id)");
  expect(tokensOf(String.raw`grep "\`id\`" src`)[0]?.[1]).toBe("`id`");
  expect(tokensOf(String.raw`grep \$\(id\) src`)[0]?.[1]).toBe("$(id)");
  // aspas realmente não fechadas continuam erro
  expect(parseCommand(String.raw`grep "abc\" src`)).toEqual({ error: "unclosed double quote" });
  // barra no fim do comando: continuação de linha, recusada
  expect(parseCommand("grep abc \\")).toEqual({ error: "trailing backslash is not allowed" });
  // `\` antes de > e & não vira operador (literal no bash)
  expect(tokensOf(String.raw`grep a\>b src`)[0]?.[1]).toBe("a>b");
  expect(tokensOf(String.raw`grep a\&b src`)[0]?.[1]).toBe("a&b");
});

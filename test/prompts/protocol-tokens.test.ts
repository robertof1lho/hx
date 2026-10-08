// Tokens de protocolo (`.ai/PROMPTING.md`): o que o código lê tem de estar na tabela, e os enums
// dos perfis com `output_schema` têm de bater com ela. Mudar um lado sem o outro quebra aqui.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseFrontmatter } from "../../src/skills/frontmatter.ts";
import { REPORT_STATUSES } from "../../src/tools/subagent.ts";

const ROOT = resolve(import.meta.dir, "..", "..");

/** Linhas da tabela "Protocol tokens (parsed by code)". */
function tokenTable(): string[] {
  const text = readFileSync(join(ROOT, ".ai", "PROMPTING.md"), "utf8");
  const start = text.indexOf("## Protocol tokens");
  expect(start).toBeGreaterThanOrEqual(0);
  const section = text.slice(start).split(/\n## /)[0] ?? "";
  return section.split("\n").filter((l) => l.startsWith("| `"));
}

/** A linha da tabela que traz todos os `tokens`, cada um entre crases. */
function rowWith(tokens: readonly string[]): string | undefined {
  return tokenTable().find((row) => tokens.every((t) => row.includes(`\`${t}\``)));
}

/** Perfil → campo do schema com o enum de protocolo e os tokens que a tabela declara. */
const SCHEMA_TOKENS: Record<string, { field: string; tokens: string[] }> = {
  "completion-judge": { field: "verdict", tokens: ["COMPLETE", "INCOMPLETE", "BLOCKED"] },
  "security-reviewer": { field: "verdict", tokens: ["PASS", "BLOCK"] },
  "silent-failure-hunter": { field: "verdict", tokens: ["PASS", "BLOCK"] },
  oracle: { field: "assessment", tokens: ["on_track", "change_course", "blocker"] },
};

describe("tokens de protocolo", () => {
  test("a linha de status do implementer que o código lê está na tabela", () => {
    expect([...REPORT_STATUSES]).toEqual([
      "DONE",
      "DONE_WITH_CONCERNS",
      "NEEDS_CONTEXT",
      "BLOCKED",
    ]);
    expect(rowWith(REPORT_STATUSES)).toBeDefined();
  });

  test("tokens já lidos pelo código seguem na tabela", () => {
    expect(rowWith(["APPROVED", "REJECTED"])).toBeDefined();
    expect(rowWith(["ERROR:", "BLOCKED:"])).toBeDefined();
    expect(rowWith(["applied", "no changes", "CONFLICT:"])).toBeDefined();
  });

  test("enums dos juízes e passes especializados estão na tabela", () => {
    for (const { tokens } of Object.values(SCHEMA_TOKENS)) expect(rowWith(tokens)).toBeDefined();
    expect(rowWith(["NONE"])).toContain("winner");
  });

  test("perfis presentes em .ai/agents declaram no schema o mesmo enum da tabela", () => {
    for (const [name, { field, tokens }] of Object.entries(SCHEMA_TOKENS)) {
      const path = join(ROOT, ".ai", "agents", `${name}.md`);
      if (!existsSync(path)) continue; // perfil ainda não integrado neste repositório
      const raw = parseFrontmatter(readFileSync(path, "utf8")).meta.output_schema ?? "";
      const schema = JSON.parse(raw) as { properties?: Record<string, { enum?: unknown }> };
      expect(schema.properties?.[field]?.enum).toEqual(tokens);
    }
  });
});

import { expect, test } from "bun:test";
// paridade: reference/tests/test_eager_skills.py (parcial), profiles no e2e
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProfiles } from "../../src/subagents/profiles.ts";

test("loadProfiles le .md com frontmatter", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-ag-"));
  writeFileSync(
    join(d, "main.md"),
    "---\nname: main\ndescription: implementa\ntools: read_file, write_file\nmax_iterations: 30\n---\nvocê é o main\n",
  );
  writeFileSync(
    join(d, "reviewer.md"),
    "---\nname: reviewer\ndescription: revisa\nmodel: claude-sonnet-5\ntools: read_file\neager_skills: revisao\n---\nvocê revisa\n",
  );
  const p = loadProfiles(d);
  expect(Object.keys(p).sort()).toEqual(["main", "reviewer"]);
  expect(p.main!.tools).toEqual(["read_file", "write_file"]);
  expect(p.main!.maxIterations).toBe(30);
  expect(p.main!.model).toBeNull();
  expect(p.reviewer!.model).toBe("claude-sonnet-5");
  expect(p.reviewer!.eagerSkills).toEqual(["revisao"]);
  expect(p.main!.systemPrompt).toBe("você é o main");
});

test("loadProfiles em camadas: o último root a definir um nome vence (ADR-0018)", () => {
  const vanilla = mkdtempSync(join(tmpdir(), "hx-ag-vanilla-"));
  const local = mkdtempSync(join(tmpdir(), "hx-ag-local-"));
  writeFileSync(join(vanilla, "main.md"), "---\nname: main\ndescription: vanilla\n---\nv\n");
  writeFileSync(
    join(vanilla, "reviewer.md"),
    "---\nname: reviewer\ndescription: vanilla\n---\nv\n",
  );
  writeFileSync(join(local, "main.md"), "---\nname: main\ndescription: local\n---\nl\n");

  const p = loadProfiles([vanilla, join(tmpdir(), "hx-ag-inexistente-1"), local]);
  expect(Object.keys(p).sort()).toEqual(["main", "reviewer"]);
  expect(p.main!.description).toBe("local");
  expect(p.reviewer!.description).toBe("vanilla");
});

test("Q17.3/Q16: require_completion e limiares de repetição vêm do frontmatter", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-ag-q17-"));
  writeFileSync(
    join(d, "rev.md"),
    "---\nname: rev\nrequire_completion: true\nrepetition_warn: 4\nrepetition_stop: 8\n---\nx\n",
  );
  writeFileSync(join(d, "plain.md"), "---\nname: plain\n---\ny\n");
  const p = loadProfiles(d);
  expect(p.rev!.requireCompletion).toBe(true);
  expect(p.rev!.repetition).toEqual({ warnAfter: 4, stopAfter: 8 });
  expect(p.plain!.requireCompletion).toBe(false);
  expect(p.plain!.repetition).toBeUndefined();
});

test("Q34.1: output_schema do frontmatter vira outputSchema; JSON inválido falha alto", () => {
  const d = mkdtempSync(join(tmpdir(), "hx-ag-"));
  writeFileSync(
    join(d, "rev.md"),
    '---\nname: rev\noutput_schema: {"type":"object","required":["a"]}\n---\nx\n',
  );
  writeFileSync(join(d, "plain.md"), "---\nname: plain\n---\nx\n");
  const p = loadProfiles(d);
  expect(p.rev!.outputSchema).toEqual({ type: "object", required: ["a"] });
  expect(p.plain!.outputSchema).toBeUndefined();

  const bad = mkdtempSync(join(tmpdir(), "hx-ag-"));
  writeFileSync(join(bad, "x.md"), "---\nname: x\noutput_schema: {nope\n---\nx\n");
  expect(() => loadProfiles(bad)).toThrow(/output_schema/);
});

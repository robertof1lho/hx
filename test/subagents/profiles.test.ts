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

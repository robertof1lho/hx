// ADR-0043: `[models] panel_reviewer` (cadeia do segundo juiz) e `[budget] max_review_rounds`
// (teto de segurança das rodadas de correção).
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { defaultBudget } from "../../src/kernel/budget.ts";

async function cfg(toml: string) {
  const d = mkdtempSync(join(tmpdir(), "hx-panel-cfg-"));
  writeFileSync(join(d, "config.toml"), toml);
  return loadConfig(d);
}

test("padrões: gemini-3-flash no painel e 8 rodadas de correção", async () => {
  const c = await cfg("");
  expect(c.panelReviewer).toEqual(["gemini-3-flash"]);
  expect(c.budget.maxReviewRounds).toBe(8);
  expect(defaultBudget().maxReviewRounds).toBe(8);
});

test("panel_reviewer aceita um modelo, uma lista ou [] (desliga); max_review_rounds configurável", async () => {
  expect((await cfg('[models]\npanel_reviewer = "gemini-x"\n')).panelReviewer).toEqual([
    "gemini-x",
  ]);
  expect(
    (await cfg('[models]\npanel_reviewer = ["gemini-a", "deepseek-b"]\n')).panelReviewer,
  ).toEqual(["gemini-a", "deepseek-b"]);
  const off = await cfg("[models]\npanel_reviewer = []\n[budget]\nmax_review_rounds = 3\n");
  expect(off.panelReviewer).toEqual([]);
  expect(off.budget.maxReviewRounds).toBe(3);
  // não vira um papel de modelo
  expect(off.models.panel_reviewer).toBeUndefined();
  await expect(cfg("[models]\npanel_reviewer = 3\n")).rejects.toThrow(/panel_reviewer/);
});

import { expect, test } from "bun:test";
import { nomeConta, situacaoConta } from "../src/proxy/nome.ts";

test("nome legível da conta: provedor capitalizado; id curto só com duas do mesmo provedor", () => {
  const todas = [{ conta: "claude#4c6d71a0a4b1b91e" }, { conta: "codex#44b3e4c7978ef789" }, { conta: "antigravity#d3f30805" }];
  expect(todas.map((c) => nomeConta(c.conta, todas))).toEqual(["Claude", "Codex", "Antigravity"]);
  const duas = [{ conta: "claude#4c6d71a0" }, { conta: "claude#9a1bffff" }];
  expect(nomeConta("claude#9a1bffff", duas)).toBe("Claude ·9a1b");
  expect(nomeConta("gemini-cli#ab12")).toBe("Gemini Cli");
});

test("situação: usage_limit_reached vira 'sem cota'", () => {
  expect(situacaoConta({ status: "error", mensagem: '{"type":"usage_limit_reached"}' })).toBe("sem cota");
  expect(situacaoConta({ status: "cooldown" })).toBe("cooldown");
  expect(situacaoConta({ status: "" })).toBe("indisponível");
});

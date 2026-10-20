import { expect, test } from "bun:test";
import { nomeConta, provedorLogin, situacaoConta } from "../src/proxy/nome.ts";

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

test("situação: token vencido / auth_unavailable vira 'login vencido'; provedor do hx proxy login", () => {
  expect(situacaoConta({ status: "error", mensagem: "503 auth_unavailable: no auth available" })).toBe("login vencido");
  expect(situacaoConta({ status: "error", mensagem: "invalid_grant" })).toBe("login vencido");
  expect(situacaoConta({ status: "error", mensagem: "invalid API key" })).toBe("error");
  expect(situacaoConta({ status: "x", loginVencido: true })).toBe("login vencido");
  expect(["codex", "claude", "antigravity", "gemini-cli", "openrouter"].map(provedorLogin)).toEqual(["openai", "claude", "gemini", "gemini", ""]);
});

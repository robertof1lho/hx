// A TUI do `hx setup` (ink): lista com setas e filtro, texto, chave mascarada, s/N, quadros de
// instrução e o resumo de cada resposta no log — sobre o mesmo `Asker` do modo de linhas.
import { expect, test } from "bun:test";
import { render } from "ink-testing-library";
import { SetupApp, SetupStore, cleanLabel, storeAsker } from "../../src/tui/setup-ui.tsx";

const tick = () => new Promise((r) => setTimeout(r, 30));
const DOWN = "\u001B[B";
const UP = "\u001B[A";

function tela() {
  const store = new SetupStore();
  const asker = storeAsker(store);
  const ui = render(<SetupApp store={store} from={0} onCancel={() => {}} />);
  return { store, asker, ...ui };
}

test("rótulos do modo de linhas viram título + padrão", () => {
  expect(cleanLabel("modelo do implementador (número ou id) [gpt-5.5]: ")).toEqual({
    label: "modelo do implementador (número ou id)",
    dflt: "gpt-5.5",
  });
  expect(cleanLabel("escolha: ")).toEqual({ label: "escolha", dflt: "" });
});

test("lista: setas movem o cursor, Enter escolhe, e a resposta fica no log", async () => {
  const t = tela();
  const answer = t.asker.select?.("Qual provedor de LLM?", [
    { label: "OpenAI", hint: "— sem login" },
    { label: "Claude (Anthropic)", hint: "✓ 1 conta" },
    { label: "Gemini" },
  ]);
  await tick();
  expect(t.lastFrame()).toContain("› OpenAI");
  expect(t.lastFrame()).toContain("✓ 1 conta");
  t.stdin.write(DOWN);
  await tick();
  expect(t.lastFrame()).toContain("› Claude (Anthropic)");
  t.stdin.write(UP);
  await tick();
  t.stdin.write(UP);
  await tick();
  expect(t.lastFrame()).toContain("› Gemini"); // dá a volta
  t.stdin.write("\r");
  expect(await answer).toEqual({ index: 2 });
  await tick();
  expect(t.lastFrame()).toContain("◇ Qual provedor de LLM? · Gemini");
  expect(t.lastFrame()).toContain("trabalhando");
  t.unmount();
});

test("lista curta aceita o número da opção", async () => {
  const t = tela();
  const answer = t.asker.select?.("escolha", [{ label: "a" }, { label: "b" }]);
  await tick();
  t.stdin.write("2");
  expect(await answer).toEqual({ index: 1 });
  t.unmount();
});

test("lista de modelos: digitar filtra; sem opção, o texto vale como id", async () => {
  const t = tela();
  const ids = ["claude-opus-5-5", "claude-sonnet-5-5", "gpt-5.5", "gemini-3-pro"];
  const answer = t.asker.select?.(
    "modelo do implementador",
    ids.map((label) => ({ label })),
    { allowCustom: true, initial: 2 },
  );
  await tick();
  expect(t.lastFrame()).toContain("› gpt-5.5");
  t.stdin.write("son");
  await tick();
  expect(t.lastFrame()).toContain("› claude-sonnet-5-5");
  expect(t.lastFrame()).not.toContain("gpt-5.5");
  t.stdin.write("\r");
  expect(await answer).toEqual({ index: 1 });

  const custom = t.asker.select?.(
    "modelo dos juízes",
    ids.map((label) => ({ label })),
    {
      allowCustom: true,
    },
  );
  await tick();
  t.stdin.write("meu-modelo");
  await tick();
  expect(t.lastFrame()).toContain("Enter usa o texto digitado");
  t.stdin.write("\r");
  expect(await custom).toEqual({ custom: "meu-modelo" });
  t.unmount();
});

test("lista longa rola com uma janela de 10", async () => {
  const t = tela();
  const many = Array.from({ length: 30 }, (_, i) => ({ label: `modelo-${i}` }));
  void t.asker.select?.("modelo", many, { initial: 0, allowCustom: true });
  await tick();
  expect(t.lastFrame()).toContain("↓ mais 20");
  expect(t.lastFrame()).not.toContain("modelo-15");
  t.unmount();
});

test("chave: mascarada na tela e no log", async () => {
  const t = tela();
  const v = t.asker.secret?.("chave da API do OpenRouter: ");
  await tick();
  t.stdin.write("sk-segredo");
  await tick();
  expect(t.lastFrame()).toContain("••••••••••");
  expect(t.lastFrame()).not.toContain("sk-segredo");
  t.stdin.write("\r");
  expect(await v).toBe("sk-segredo");
  await tick();
  expect(t.lastFrame()).not.toContain("sk-segredo");
  t.unmount();
});

test("texto: Enter vazio devolve vazio (o padrão é de quem pergunta) e mostra o padrão", async () => {
  const t = tela();
  const v = t.asker.ask("variável de ambiente com a chave [HX_LLM_KEY]: ");
  await tick();
  expect(t.lastFrame()).toContain("HX_LLM_KEY");
  t.stdin.write("\r");
  expect(await v).toBe("");
  await tick();
  expect(t.lastFrame()).toContain("◇ variável de ambiente com a chave · HX_LLM_KEY");
  t.unmount();
});

test("s/N: Enter usa o padrão; s responde sim", async () => {
  const t = tela();
  const a = t.asker.confirm("statusline", "Mostrar os runs na statusline? [s/N]", false);
  await tick();
  expect(t.lastFrame()).toContain("(s/N)");
  t.stdin.write("\r");
  expect(await a).toBe(false);
  const b = t.asker.confirm("setup", "Refazer o login? [s/N]", false);
  await tick();
  t.stdin.write("s");
  expect(await b).toBe(true);
  t.unmount();
});

test("quadro de instruções e cores das linhas", async () => {
  const t = tela();
  t.asker.out?.("✓ CLIProxy encontrado");
  t.asker.note?.("Login Claude (Anthropic)", ["Abra o link abaixo.", "ssh -N -L 54545:…"]);
  await tick();
  const f = t.lastFrame() ?? "";
  expect(f).toContain("✓ CLIProxy encontrado");
  expect(f).toContain("Login Claude (Anthropic)");
  expect(f).toContain("ssh -N -L 54545:…");
  expect(f).toMatch(/╭/);
  t.unmount();
});

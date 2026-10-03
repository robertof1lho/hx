// E1.1: as checagens estruturais exigem a forma, não só a presença do texto.
import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../../evals/smoke/lib/struct.ts";
import {
  checkAriaCurrent,
  checkButtonSecondary,
  checkFocusVisible,
  checkList,
  checkLiveRegion,
  checkNoSwallowedCatch,
  checkPrimaryButtons,
  checkProgressbars,
  checkTable,
  scanTags,
} from "../../src/eval/struct.ts";

describe("scanTags", () => {
  it("lê atributos com {…}, strings e template literals que contêm '>' e '<'", () => {
    const src = `const [a] = useState<string | null>(null)
      <button className={\`x \${a > 1 ? 'a' : 'b'}\`} onClick={() => go(1 > 0)} disabled>Ir</button>`;
    const btn = scanTags(src).find((t) => t.name === "button");
    expect(btn).toBeDefined();
    expect(btn?.attrs.get("disabled")).toBe(true);
    expect(String(btn?.attrs.get("className"))).toContain("a > 1");
  });
});

describe("checkPrimaryButtons", () => {
  const two = `<div><button className="button-primary" type="submit">Buscar</button>
    <button className="button-primary">Iniciar sessão</button></div>`;

  it("E1.1: exige exatamente N primários", () => {
    expect(checkPrimaryButtons(two, { exactly: 1 }).ok).toBe(false);
    expect(checkPrimaryButtons(two, { exactly: 2 }).ok).toBe(true);
    expect(checkPrimaryButtons(two, { atMost: 1 }).ok).toBe(false);
    expect(checkPrimaryButtons(two, { atLeast: 3 }).ok).toBe(false);
    expect(checkPrimaryButtons("<button>x</button>", { atLeast: 1 }).ok).toBe(false);
  });

  it("E1.1: rótulo proibido como primário, mesmo com texto dentro de expressão", () => {
    const src = `<button className="button-primary">{saving ? 'Salvando' : 'Buscar'}</button>`;
    expect(checkPrimaryButtons(src, { notPrimary: ["Buscar"] }).ok).toBe(false);
  });

  it("E1.1: apagar o botão não conta como resolver (mustExist)", () => {
    const sem = `<button className="button-primary">Registrar resultado</button>`;
    const r = checkPrimaryButtons(sem, { exactly: 1, mustExist: ["Agendar revisão"] });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("sumiu");
    const com = `${sem}<button className="button-secondary">Agendar revisão</button>`;
    expect(checkPrimaryButtons(com, { exactly: 1, mustExist: ["Agendar revisão"] }).ok).toBe(true);
  });
});

describe("checkProgressbars", () => {
  const full = `<div role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100} aria-label="Domínio" />`;
  it("E1.1: valor, limites e nome acessível no mesmo elemento", () => {
    expect(checkProgressbars(full, 1).ok).toBe(true);
    expect(checkProgressbars(`<div role="progressbar" aria-valuenow={p} />`, 1).ok).toBe(false);
    expect(
      checkProgressbars(
        `<div role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100} />`,
        1,
      ).detail,
    ).toContain("nome acessível");
  });
  it("E1.1: atributos espalhados em elementos diferentes não valem", () => {
    const split = `<div role="progressbar" aria-label="x" /><span aria-valuenow={1} aria-valuemin={0} aria-valuemax={2} />`;
    expect(checkProgressbars(split, 1).ok).toBe(false);
  });
  it("E1.1: respeita o mínimo de barras", () => {
    expect(checkProgressbars(full, 2).ok).toBe(false);
  });
});

describe("checkTable", () => {
  const good = `<table><thead><tr><th scope="col">Data</th><th scope="col">Nota</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>`;
  it("E1.1: tabela inteira, com scope em todo th", () => {
    expect(checkTable(good).ok).toBe(true);
    expect(checkTable(good.replace('<th scope="col">Nota', "<th>Nota")).ok).toBe(false);
    // sem thead é HTML válido: o que importa é o scope em todo th
    expect(checkTable(good.replace("<thead>", "").replace("</thead>", "")).ok).toBe(true);
    expect(checkTable(good.replace("<table>", "<div>").replace("</table>", "</div>")).ok).toBe(
      false,
    );
    expect(checkTable("<table><tr><td>1</td></tr></table>").ok).toBe(false);
  });
  it("E1.1: sobra de div role=row reprova", () => {
    expect(checkTable(`${good}<div role="row">x</div>`).ok).toBe(false);
  });
});

describe("checkList", () => {
  it("E1.1: ul/li com aria-current real; role=list em div reprova", () => {
    const good = `<ul><li aria-current={sel ? 'true' : undefined}>a</li></ul>`;
    expect(checkList(good).ok).toBe(true);
    expect(checkList("<ul><li>a</li></ul>").detail).toContain("aria-current");
    expect(checkList(`${good}<div role="list"></div>`).ok).toBe(false);
    expect(checkList(`<div role="list"><button aria-current="true">a</button></div>`).ok).toBe(
      false,
    );
  });
});

describe("checkAriaCurrent", () => {
  it("E1.1: aceita aria-current fixo ou condicional; false e ausência reprovam", () => {
    expect(checkAriaCurrent(`{on && <div aria-current="true">a</div>}`).ok).toBe(true);
    expect(checkAriaCurrent(`<li aria-current={sel ? 'true' : undefined}>a</li>`).ok).toBe(true);
    expect(checkAriaCurrent(`<li aria-current="false">a</li>`).ok).toBe(false);
    expect(checkAriaCurrent("<li>a</li>").ok).toBe(false);
  });
});

describe("regiões vivas e catch", () => {
  it("E1.1: role=status/alert precisam de mensagem dinâmica", () => {
    expect(checkLiveRegion(`<p role="status">{feedback}</p>`, "status").ok).toBe(true);
    expect(checkLiveRegion(`<p role="status">Pronto</p>`, "status").ok).toBe(false);
    expect(checkLiveRegion("<p>{feedback}</p>", "alert").ok).toBe(false);
  });
  it("E1.1: catch que engole o erro reprova", () => {
    expect(checkNoSwallowedCatch("try { a() } catch { return }").ok).toBe(false);
    expect(checkNoSwallowedCatch("try { a() } catch (e) {}").ok).toBe(false);
    expect(checkNoSwallowedCatch("try { a() } catch (e) { setError(String(e)) }").ok).toBe(true);
  });
});

describe("CSS", () => {
  it("E1.1: foco visível com outline 1px e offset 2px; outline none reprova", () => {
    const good =
      "a:focus-visible, button:focus-visible {\n outline: 1px solid #23211d;\n outline-offset: 2px;\n}";
    expect(checkFocusVisible(good).ok).toBe(true);
    expect(checkFocusVisible(":focus-visible { outline: none; outline-offset: 2px }").ok).toBe(
      false,
    );
    expect(checkFocusVisible(":focus-visible { outline: 3px solid red }").ok).toBe(false);
    expect(
      checkFocusVisible("/* :focus-visible { outline: 1px solid; outline-offset: 2px } */").ok,
    ).toBe(false);
    // regras :focus-visible valem juntas; outline-width também conta
    expect(
      checkFocusVisible(
        "a:focus-visible { outline-width: 1px; outline-style: solid } :focus-visible { outline-offset: 2px }",
      ).ok,
    ).toBe(true);
  });
  it("E1.1: .button-secondary só com filete", () => {
    expect(
      checkButtonSecondary(".button-secondary { background: transparent; border: 1px solid #ddd }")
        .ok,
    ).toBe(true);
    expect(checkButtonSecondary(".button-secondary { border: 1px solid #ddd }").ok).toBe(true);
    expect(
      checkButtonSecondary(".button-secondary { background: #23211d; border: 1px solid #000 }").ok,
    ).toBe(false);
    expect(checkButtonSecondary(":root .button-secondary { border: 1px solid #ddd }").ok).toBe(
      false,
    );
    // regras repetidas e listas de seletores contam juntas
    expect(
      checkButtonSecondary(
        ".button-primary, .button-secondary { padding: 0 } .button-secondary { border: 1px solid #ddd }",
      ).ok,
    ).toBe(true);
  });
});

describe("CLI da checagem estrutural (evals/smoke/lib/struct.ts)", () => {
  it("E1.1: traduz flags em opções e devolve ok/detalhe; arquivo ausente e checagem desconhecida falham", () => {
    const dir = mkdtempSync(join(tmpdir(), "hx-struct-"));
    try {
      const f = join(dir, "Sala.tsx");
      writeFileSync(
        f,
        `<button className="button-primary">Salvar</button><button className="button-secondary">Buscar</button>`,
      );
      expect(run(["primary", f, "--exactly", "1", "--not-primary", "Buscar"]).ok).toBe(true);
      expect(run(["primary", f, "--exactly", "2"]).ok).toBe(false);
      expect(run(["primary", f, "--at-least", "2"]).ok).toBe(false);
      expect(run(["primary", f, "--must-exist", "Apagado"]).ok).toBe(false);
      expect(run(["primary", join(dir, "nao-existe.tsx")]).detail).toContain("ausente");
      expect(run(["inexistente", f]).detail).toContain("desconhecida");
      expect(run(["progressbars", f, "--min", "1"]).ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

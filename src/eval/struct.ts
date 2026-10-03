// E1.1: checagens estruturais dos oráculos da suíte. Determinísticas, sem LLM (Q11.3).
// Um grep só prova que o texto existe; estas checagens leem o JSX/CSS e exigem a forma:
// exatamente um botão primário, role/aria completos no mesmo elemento, tabela e lista
// semânticas inteiras, foco visível com a medida do contrato. Não é um parser de TSX:
// é um varredor de tags que entende `{…}`, strings e template literals dentro de atributos.

export interface JsxTag {
  name: string;
  /** Valor cru de cada atributo (`true` para atributo sem valor). Spread não entra. */
  attrs: Map<string, string | true>;
  closing: boolean;
  selfClosing: boolean;
  start: number;
  /** Índice logo depois do `>` da tag. */
  end: number;
}

export interface Check {
  ok: boolean;
  detail: string;
}

const MAX_TAG = 4000;

function skipString(src: string, i: number): number {
  const q = src[i];
  let j = i + 1;
  while (j < src.length && src[j] !== q) j += src[j] === "\\" ? 2 : 1;
  return j + 1;
}

function skipTemplate(src: string, i: number): number {
  let j = i + 1;
  while (j < src.length && src[j] !== "`") {
    if (src[j] === "\\") j += 2;
    else if (src[j] === "$" && src[j + 1] === "{") j = skipBraces(src, j + 1);
    else j += 1;
  }
  return j + 1;
}

/** `i` aponta para `{`; devolve o índice logo depois do `}` correspondente. */
function skipBraces(src: string, i: number): number {
  let depth = 0;
  let j = i;
  while (j < src.length) {
    const c = src[j];
    if (c === "'" || c === '"') j = skipString(src, j);
    else if (c === "`") j = skipTemplate(src, j);
    else {
      if (c === "{") depth += 1;
      else if (c === "}") {
        depth -= 1;
        if (depth === 0) return j + 1;
      }
      j += 1;
    }
  }
  return src.length;
}

const NAME = /<(\/?)([A-Za-z][\w.:-]*)/y;
const ATTR_NAME = /[^\s=/>{'"`]+/y;

function parseTag(src: string, lt: number): JsxTag | null {
  NAME.lastIndex = lt;
  const m = NAME.exec(src);
  if (!m) return null;
  const closing = m[1] === "/";
  const name = m[2] ?? "";
  const attrs = new Map<string, string | true>();
  let i = lt + m[0].length;
  while (i < src.length && i - lt < MAX_TAG) {
    const c = src[i];
    if (c === undefined) break;
    if (/\s/.test(c)) {
      i += 1;
    } else if (c === ">") {
      return { name, attrs, closing, selfClosing: false, start: lt, end: i + 1 };
    } else if (c === "/" && src[i + 1] === ">") {
      return { name, attrs, closing, selfClosing: true, start: lt, end: i + 2 };
    } else if (c === "{") {
      i = skipBraces(src, i); // {...spread}
    } else if (c === "'" || c === '"' || c === "`" || c === "/") {
      return null; // não é uma tag JSX (ex.: genérico, comparação)
    } else {
      ATTR_NAME.lastIndex = i;
      const a = ATTR_NAME.exec(src);
      if (!a) return null;
      i += a[0].length;
      if (src[i] !== "=") {
        attrs.set(a[0], true);
        continue;
      }
      i += 1;
      const v = src[i];
      let j = i;
      if (v === '"' || v === "'") j = skipString(src, i);
      else if (v === "{") j = skipBraces(src, i);
      else return null;
      attrs.set(a[0], src.slice(i, j));
      i = j;
    }
  }
  return null;
}

/** Todas as tags JSX/HTML do arquivo, em ordem de aparição. */
export function scanTags(src: string): JsxTag[] {
  const out: JsxTag[] = [];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) break;
    const t = parseTag(src, lt);
    if (t) {
      out.push(t);
      i = t.end;
    } else {
      i = lt + 1;
    }
  }
  return out;
}

/** Texto cru entre a tag de abertura e o fechamento correspondente (sem as tags filhas). */
export function innerText(src: string, tags: JsxTag[], open: JsxTag): string {
  if (open.selfClosing || open.closing) return "";
  let depth = 1;
  for (const t of tags) {
    if (t.start < open.end || t.name !== open.name || t.selfClosing) continue;
    depth += t.closing ? -1 : 1;
    if (depth === 0) {
      return src
        .slice(open.end, t.start)
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    }
  }
  return "";
}

const attrValue = (t: JsxTag, name: string): string | true | undefined => t.attrs.get(name);

function hasAttr(t: JsxTag, name: string): boolean {
  const v = attrValue(t, name);
  return v !== undefined && v !== '""' && v !== "''" && v !== "{undefined}" && v !== "{null}";
}

function literal(t: JsxTag, name: string): string | null {
  const v = attrValue(t, name);
  if (typeof v !== "string") return null;
  const m = /^["']([^"']*)["']$/.exec(v) ?? /^\{["'`]([^"'`]*)["'`]\}$/.exec(v);
  return m?.[1] ?? null;
}

const open = (tags: JsxTag[]): JsxTag[] => tags.filter((t) => !t.closing);

const ok = (detail: string): Check => ({ ok: true, detail });
const fail = (detail: string): Check => ({ ok: false, detail });

export interface PrimaryOpts {
  exactly?: number;
  atLeast?: number;
  atMost?: number;
  /** Rótulos que NÃO podem ser primários (regex sobre o texto do botão). */
  notPrimary?: string[];
  /** Rótulos que precisam continuar existindo como botão (impede "resolver" apagando). */
  mustExist?: string[];
}

function classOf(t: JsxTag): string {
  const v = attrValue(t, "className");
  return typeof v === "string" ? v : "";
}

/** Botões `button-primary`: contagem exata, rótulos proibidos e botões que devem existir. */
export function checkPrimaryButtons(src: string, o: PrimaryOpts): Check {
  const tags = scanTags(src);
  const buttons = open(tags).filter((t) => t.name === "button");
  const primaries = buttons.filter((t) => /\bbutton-primary\b/.test(classOf(t)));
  const labels = primaries.map((t) => innerText(src, tags, t));
  const problems: string[] = [];
  if (o.exactly !== undefined && primaries.length !== o.exactly) {
    problems.push(
      `esperava exatamente ${o.exactly} botão primário, achou ${primaries.length} (${labels.join(" | ")})`,
    );
  }
  if (o.atLeast !== undefined && primaries.length < o.atLeast) {
    problems.push(`esperava ao menos ${o.atLeast} botão primário, achou ${primaries.length}`);
  }
  if (o.atMost !== undefined && primaries.length > o.atMost) {
    problems.push(`esperava no máximo ${o.atMost} botões primários, achou ${primaries.length}`);
  }
  for (const re of o.notPrimary ?? []) {
    const hit = labels.find((l) => new RegExp(re).test(l));
    if (hit !== undefined) problems.push(`botão '${hit}' ainda é primário`);
  }
  for (const re of o.mustExist ?? []) {
    const any = buttons.some((t) => new RegExp(re).test(innerText(src, tags, t)));
    if (!any) problems.push(`o botão /${re}/ sumiu (a tarefa pede mudar o papel, não remover)`);
  }
  return problems.length
    ? fail(problems.join("; "))
    : ok(`${primaries.length} botão(ões) primário(s): ${labels.join(" | ")}`);
}

/** Barras de progresso: cada `role="progressbar"` com valor, limites e nome acessível. */
export function checkProgressbars(src: string, min: number): Check {
  const bars = open(scanTags(src)).filter((t) => literal(t, "role") === "progressbar");
  const problems: string[] = [];
  if (bars.length < min)
    problems.push(`esperava ao menos ${min} progressbar, achou ${bars.length}`);
  bars.forEach((t, n) => {
    const missing = ["aria-valuenow", "aria-valuemin", "aria-valuemax"].filter(
      (a) => !hasAttr(t, a),
    );
    if (!hasAttr(t, "aria-label") && !hasAttr(t, "aria-labelledby")) missing.push("nome acessível");
    if (missing.length) problems.push(`progressbar #${n + 1} sem ${missing.join(", ")}`);
  });
  return problems.length
    ? fail(problems.join("; "))
    : ok(`${bars.length} progressbar(s) completas`);
}

/** Tabela semântica: `<table>`, todo `<th>` com scope (ao menos um `col`), sem roles de grade falsa. */
export function checkTable(src: string): Check {
  const tags = open(scanTags(src));
  const problems: string[] = [];
  const names = (n: string) => tags.filter((t) => t.name === n);
  if (!names("table").length) problems.push("sem <table>");
  const ths = names("th");
  if (!ths.length) problems.push("sem <th>");
  const loose = ths.filter((t) => literal(t, "scope") !== "col" && literal(t, "scope") !== "row");
  if (loose.length) problems.push(`${loose.length} <th> sem scope`);
  if (ths.length && !ths.some((t) => literal(t, "scope") === "col")) {
    problems.push('nenhum <th scope="col">');
  }
  const fake = tags.filter((t) =>
    /^(row|rowgroup|columnheader|cell|grid|table)$/.test(literal(t, "role") ?? ""),
  );
  if (fake.length)
    problems.push(`${fake.length} elemento(s) ainda usam role de grade (div role="row")`);
  return problems.length ? fail(problems.join("; ")) : ok(`tabela com ${ths.length} <th> corretos`);
}

/** Lista semântica `<ul>/<ol>` com `<li>`, sem `div role="list"` e com `aria-current` real. */
export function checkList(src: string): Check {
  const tags = open(scanTags(src));
  const problems: string[] = [];
  if (!tags.some((t) => t.name === "ul" || t.name === "ol")) problems.push("sem <ul>/<ol>");
  if (!tags.some((t) => t.name === "li")) problems.push("sem <li>");
  const fake = tags.filter(
    (t) => t.name !== "ul" && t.name !== "ol" && /^(list|listitem)$/.test(literal(t, "role") ?? ""),
  );
  if (fake.length)
    problems.push(`${fake.length} elemento(s) com role list/listitem no lugar de ul/li`);
  const current = tags.filter(
    (t) => hasAttr(t, "aria-current") && literal(t, "aria-current") !== "false",
  );
  if (!current.length) problems.push("nenhum elemento com aria-current");
  return problems.length ? fail(problems.join("; ")) : ok("lista semântica com aria-current");
}

/** `role="status"`/`role="alert"` precisam existir e carregar texto dinâmico (`{…}`). */
export function checkLiveRegion(src: string, role: "status" | "alert"): Check {
  const tags = scanTags(src);
  const regions = open(tags).filter((t) => literal(t, "role") === role);
  if (!regions.length) return fail(`sem elemento role="${role}"`);
  const dynamic = regions.filter((t) => /\{[^}]+\}/.test(innerText(src, tags, t)));
  if (!dynamic.length) return fail(`role="${role}" sem conteúdo dinâmico ({mensagem})`);
  return ok(`${regions.length} região(ões) role="${role}"`);
}

/** Nenhum `catch` que engole o erro (vazio ou só `return`). */
export function checkNoSwallowedCatch(src: string): Check {
  const re = /catch\s*(\([^)]*\))?\s*\{\s*(return\s*;?)?\s*\}/g;
  const hits = src.match(re) ?? [];
  return hits.length
    ? fail(`${hits.length} catch engolindo erro: ${hits[0]}`)
    : ok("nenhum catch engole erro");
}

function rules(css: string): { selector: string; body: string }[] {
  const out: { selector: string; body: string }[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(re)) {
    out.push({ selector: (m[1] ?? "").trim(), body: m[2] ?? "" });
  }
  return out;
}

/** Foco visível global: regra com `:focus-visible`, contorno de 1px e offset de 2px (contrato). */
export function checkFocusVisible(css: string): Check {
  // as regras com :focus-visible valem juntas (contorno numa, cor/offset em outra)
  const hits = rules(css).filter((r) => r.selector.includes(":focus-visible"));
  const body = hits.map((r) => r.body).join(";");
  const width =
    /outline\s*:\s*(?!none|0\b)[^;]*\b1px\b/.test(body) ||
    (/outline-width\s*:\s*1px/.test(body) && !/outline-style\s*:\s*none/.test(body));
  const offset = /outline-offset\s*:\s*2px/.test(body);
  return hits.length && width && offset
    ? ok(`foco visível: ${hits[0]?.selector.slice(0, 60)}`)
    : fail("sem regra :focus-visible com outline de 1px e outline-offset de 2px");
}

/** Algum elemento com `aria-current` que não seja literalmente "false". */
export function checkAriaCurrent(src: string): Check {
  const hit = open(scanTags(src)).filter(
    (t) => hasAttr(t, "aria-current") && literal(t, "aria-current") !== "false",
  );
  return hit.length
    ? ok(`${hit.length} elemento(s) com aria-current`)
    : fail("nenhum elemento com aria-current");
}

/** `.button-secondary` só com filete: borda presente e sem fundo preenchido. */
export function checkButtonSecondary(css: string): Check {
  const hits = rules(css).filter((r) =>
    r.selector.split(",").some((part) => part.trim() === ".button-secondary"),
  );
  if (!hits.length) return fail("sem regra .button-secondary");
  const body = hits.map((r) => r.body).join(";");
  if (!/\bborder(-color)?\s*:/.test(body)) return fail(".button-secondary sem borda (filete)");
  for (const h of hits) {
    const bg = /\bbackground(-color)?\s*:\s*([^;]+)/.exec(h.body)?.[2]?.trim();
    if (bg !== undefined && !/^(transparent|none|inherit)$/.test(bg)) {
      return fail(`.button-secondary preenchido (${bg})`);
    }
  }
  return ok(".button-secondary só filete");
}

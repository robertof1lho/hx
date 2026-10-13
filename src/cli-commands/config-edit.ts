// Edição cirúrgica de um config.toml existente (`hx setup`): troca só as chaves e tabelas pedidas
// e preserva o resto do texto, comentários inclusive. Trabalha por linha, tabela a tabela; quem
// chama confere o resultado com o parser TOML e, se não bater, cai no backup.

/** Cabeçalho de tabela simples (`[a.b]`, com comentário opcional); `[[x]]` não casa. */
const TABLE = /^\s*\[([^[\]]+)\]\s*(#.*)?$/;
/** Qualquer cabeçalho (`[x]` ou `[[x]]`): fim da tabela corrente. */
const ANY_HEADER = /^\s*\[/;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Linhas `[início, fim)` do corpo da tabela `name` (sem o cabeçalho), ou null. */
function tableRange(
  lines: readonly string[],
  name: string,
): { header: number; end: number } | null {
  for (let i = 0; i < lines.length; i++) {
    const m = TABLE.exec(lines[i] ?? "");
    if (!m || m[1]?.trim() !== name) continue;
    let end = i + 1;
    while (end < lines.length && !ANY_HEADER.test(lines[end] ?? "")) end++;
    return { header: i, end };
  }
  return null;
}

/** Fim útil de um trecho: depois da última linha não vazia (comentário de seção seguinte fica fora). */
function lastContent(lines: readonly string[], from: number, to: number): number {
  let last = from;
  for (let i = from; i < to; i++) {
    const l = (lines[i] ?? "").trim();
    if (l !== "" && !l.startsWith("#")) last = i + 1;
  }
  return last;
}

/**
 * Põe `key = value` (value já em TOML) na tabela `table`. Troca a linha da chave; sem ela, troca
 * o exemplo comentado (`# key = …`); sem nenhum, acrescenta depois da última chave da tabela.
 * Tabela ausente vai ao fim do texto.
 */
export function setKey(text: string, table: string, key: string, value: string): string {
  const lines = text.split("\n");
  const line = `${key} = ${value}`;
  const range = tableRange(lines, table);
  if (!range) return appendTable(text, table, [line]);
  const k = escapeRe(key);
  const real = new RegExp(`^\\s*${k}\\s*=`);
  const commented = new RegExp(`^\\s*#\\s*${k}\\s*=`);
  for (const re of [real, commented]) {
    for (let i = range.header + 1; i < range.end; i++) {
      if (re.test(lines[i] ?? "")) {
        lines[i] = line;
        return lines.join("\n");
      }
    }
  }
  lines.splice(lastContent(lines, range.header + 1, range.end) || range.header + 1, 0, line);
  return lines.join("\n");
}

/** Tira a linha `key = …` da tabela `table` (nada muda se não houver). */
export function removeKey(text: string, table: string, key: string): string {
  const lines = text.split("\n");
  const range = tableRange(lines, table);
  if (!range) return text;
  const re = new RegExp(`^\\s*${escapeRe(key)}\\s*=`);
  for (let i = range.header + 1; i < range.end; i++) {
    if (re.test(lines[i] ?? "")) {
      lines.splice(i, 1);
      return lines.join("\n");
    }
  }
  return text;
}

/**
 * Troca o corpo inteiro da tabela `table` por `body` (linhas `chave = valor`). Tabela ausente
 * entra logo depois de `after` (quando existe) ou no fim do texto.
 */
export function replaceTable(
  text: string,
  table: string,
  body: readonly string[],
  after?: string,
): string {
  const lines = text.split("\n");
  const range = tableRange(lines, table);
  if (range) {
    const keep = lastContent(lines, range.header + 1, range.end);
    // comentários e linhas em branco no fim do trecho pertencem à seção seguinte
    lines.splice(range.header + 1, Math.max(keep, range.header + 1) - range.header - 1, ...body);
    return lines.join("\n");
  }
  const anchor = after ? tableRange(lines, after) : null;
  if (anchor) {
    const at = lastContent(lines, anchor.header + 1, anchor.end) || anchor.header + 1;
    lines.splice(at, 0, "", `[${table}]`, ...body);
    return lines.join("\n");
  }
  return appendTable(text, table, body);
}

function appendTable(text: string, table: string, body: readonly string[]): string {
  const base = text === "" || text.endsWith("\n") ? text : `${text}\n`;
  return `${base}${base === "" ? "" : "\n"}[${table}]\n${body.join("\n")}\n`;
}

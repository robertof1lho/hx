// decisão: ADR-0044 (emenda 2026-10-21: título e corpo da entrega escritos pelo `pr-writer`)
// Fatos da entrega (diff --stat, commits do run, assuntos recentes do alvo) lidos pelo código e
// entregues ao `pr-writer`; o texto dele vira o título/corpo do PR ou o corpo do merge. Qualquer
// falha do escritor cai no texto do report: a entrega nunca espera nem para por ele.
import type { IssueRef } from "./report.ts";
import type { Runner } from "./runner.ts";

/** Teto do título (convenção de assunto de commit do git). */
export const TITLE_MAX = 72;

/** O que o `pr-writer` recebe; tudo lido por código, nada inventado pelo modelo. */
export interface PrWriterInput {
  /** `pr`: título e corpo de um PR; `merge`: título e corpo da mensagem do merge `--no-ff`. */
  mode: "pr" | "merge";
  task?: string;
  /** Resumo do report do run: desfecho, portões, revisão, critérios com evidência. */
  report: string;
  /** `git diff --stat <base>...<head>`. */
  diffStat: string;
  /** `git log --format='%h %s' <base>..<head>`: os commits do run. */
  commits: string;
  /** Assuntos dos últimos commits do alvo: estilo (conventional commits?) e idioma do repo. */
  recentSubjects: string;
  issue?: IssueRef;
}

export interface PrText {
  title: string;
  body: string;
}

/** Chama o `pr-writer`; lança ou devolve undefined quando não houver texto. */
export type PrWriter = (input: PrWriterInput) => Promise<PrText | undefined>;

async function out(run: Runner, argv: string[]): Promise<string> {
  try {
    const r = await run(argv);
    return r.code === 0 ? r.stdout.trim() : "";
  } catch {
    return "";
  }
}

/** Lê os fatos git da entrega pelo `Runner`; erro vira campo vazio (nunca lança). */
export async function gatherPrFacts(
  run: Runner,
  base: string,
  head: string,
): Promise<Pick<PrWriterInput, "diffStat" | "commits" | "recentSubjects">> {
  const [diffStat, commits, recentSubjects] = await Promise.all([
    out(run, ["git", "diff", "--stat", `${base}...${head}`]),
    out(run, ["git", "log", "--format=%h %s", `${base}..${head}`]),
    out(run, ["git", "log", "-n", "20", "--no-merges", "--format=%s", base]),
  ]);
  return { diffStat, commits, recentSubjects };
}

/** Linha de referência da issue (`Closes #n` com `--close`, senão `Refs #n`). */
export function issueLine(issue: IssueRef): string {
  return `${issue.close ? "Closes" : "Refs"} #${issue.number}`;
}

/**
 * Valida o texto do escritor: título de uma linha, não vazio, até `TITLE_MAX` (corta), corpo
 * não vazio; a linha da issue é garantida por código. Devolve undefined se não serve.
 */
export function normalizePrText(text: PrText | undefined, issue?: IssueRef): PrText | undefined {
  if (!text || typeof text.title !== "string" || typeof text.body !== "string") return undefined;
  const title = (text.title.split("\n")[0] ?? "").trim();
  let body = text.body.trim();
  if (!title || !body) return undefined;
  if (issue && !new RegExp(`#${issue.number}\\b`).test(body)) body += `\n\n${issueLine(issue)}`;
  return { title: title.length > TITLE_MAX ? title.slice(0, TITLE_MAX).trimEnd() : title, body };
}

export interface WrittenText {
  text: PrText;
  source: "writer" | "fallback";
  /** Por que o escritor não serviu (com `source: "fallback"`). */
  error?: string;
}

/** O texto do escritor, ou o `fallback` quando ele falha, lança ou devolve lixo. */
export async function writeOrFallback(
  writer: PrWriter | undefined,
  input: PrWriterInput,
  fallback: PrText,
): Promise<WrittenText> {
  if (!writer) return { text: fallback, source: "fallback", error: "no_writer" };
  try {
    const text = normalizePrText(await writer(input), input.issue);
    if (text) return { text, source: "writer" };
    return { text: fallback, source: "fallback", error: "empty_or_invalid" };
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    return { text: fallback, source: "fallback", error };
  }
}

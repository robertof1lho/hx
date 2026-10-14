// ADR proposto pelo curador worker (ADR-0035). `docs/adr/**` segue protegido para todo agente:
// o worker devolve o texto no relatório (`ADR proposta`) e o harness o grava no número que
// reservou, sempre com status `proposed`, só em número livre ou na página que esta run gravou.
// decisão: ADR-0035
import { existsSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { slugify } from "./scaffold.ts";

const ADR_DIR = "docs/adr";
// Bloco cercado (``` ou ~~~, 3+), fechado pela mesma cerca.
const FENCE_RE = /^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\1[ \t]*$/gm;
const STATUS_RE = /^- \*\*Status:\*\*.*$/m;

export interface ProposedAdr {
  title: string;
  /** Texto do ADR como o curador o escreveu (sem a cerca). */
  text: string;
}

export type AdrDelivery =
  | { kind: "absent" }
  | { kind: "written"; path: string }
  | { kind: "refused"; reason: string };

/** O bloco cercado do relatório cujo H1 é `# ADR-<number>: <título>` (`:`, `—`, `–` ou `-`). */
export function extractProposedAdr(report: string, number: string): ProposedAdr | null {
  const h1 = new RegExp(`^# ADR-${number}\\s*[:—–-]\\s*(.+?)\\s*$`);
  for (const m of report.matchAll(FENCE_RE)) {
    const text = (m[2] ?? "").trim();
    const title = h1.exec(text.split("\n", 1)[0] ?? "")?.[1];
    if (title) return { title, text };
  }
  return null;
}

/** Status forçado a `proposed`: o curador redige, não aceita decisões. */
function asProposal(text: string): string {
  if (STATUS_RE.test(text)) return text.replace(STATUS_RE, "- **Status:** proposed");
  const [h1, ...rest] = text.split("\n");
  const body = rest.join("\n").replace(/^\n+/, "");
  return `${h1}\n\n- **Status:** proposed\n${body}`;
}

/**
 * Grava o ADR proposto no número reservado. `owned` é o caminho que esta run já gravou
 * (CORRECT regrava, mesmo com outro título); qualquer outro arquivo com o número recusa:
 * ADR existente é imutável.
 */
export function deliverProposedAdr(
  root: string,
  number: string,
  report: string,
  owned?: string,
): AdrDelivery {
  const adr = extractProposedAdr(report, number);
  if (!adr) return { kind: "absent" };
  return writeProposedAdr(root, number, adr, owned);
}

/**
 * Grava `adr` no número reservado (o H1 do texto é reescrito com esse número), sempre com
 * status `proposed`. Mesma regra de posse do `deliverProposedAdr`; o `onboard` (ADR-0037) usa
 * direto, com os ADRs de pilha que o onboarder devolve no JSON.
 */
export function writeProposedAdr(
  root: string,
  number: string,
  adr: ProposedAdr,
  owned?: string,
): AdrDelivery {
  const slug = slugify(adr.title);
  if (slug === "") return { kind: "refused", reason: `ADR-${number}: título sem slug` };
  const dir = join(root, ADR_DIR);
  const taken = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.startsWith(`ADR-${number}-`) || f === `ADR-${number}.md`)
        .map((f) => `${ADR_DIR}/${f}`)
        .filter((rel) => rel !== owned)
    : [];
  if (taken.length > 0) {
    return { kind: "refused", reason: `ADR-${number} já existe (${taken.join(", ")})` };
  }
  const path = `${ADR_DIR}/ADR-${number}-${slug}.md`;
  if (owned && owned !== path && existsSync(join(root, owned))) unlinkSync(join(root, owned));
  mkdirSync(dir, { recursive: true });
  const [, ...rest] = adr.text.split("\n");
  const text = [`# ADR-${number}: ${adr.title}`, ...rest].join("\n");
  writeFileSync(join(root, path), `${asProposal(text)}\n`);
  return { kind: "written", path };
}

// Completude de uma SPEC (ADR-0020): o que dá para verificar sem LLM. Se o curador entrega o
// template quase intacto ou critérios sem "Como se verifica", isto reprova antes de gastar
// uma revisão. Se o problema é real ou a decisão é boa é julgamento do revisor.
import { loadDocs } from "./docs.ts";
import { TEMPLATES } from "./templates.ts";

const REQUIRED = [
  { key: "problema", label: "Problema" },
  { key: "decis", label: "Decisões" },
  { key: "criterios", label: "Critérios de aceite" },
  { key: "fora de escopo", label: "Fora de escopo" },
];

// SPEC-0016 D1: §Domínio é obrigatória só nas specs datadas a partir do dia em que o template a
// ganhou. Critério por data (e não por marcador no template) porque a spec escrita do zero, sem
// passar por `hx wiki new`, também é cobrada; as specs anteriores continuam passando como estão.
// §Modelo e §Plano são opcionais: os portões só as conferem quando existem (`dominio-coerente`).
export const DOMAIN_REQUIRED_FROM = "2026-10-07";

export function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

// Linhas de instrução do template (parágrafos soltos): se ainda estão na spec, ela não foi escrita.
const TEMPLATE_PROSE = TEMPLATES.SPEC.split("\n")
  .map((l) => l.trim())
  .filter((l) => l.length > 20 && !/^[#|\-<]/.test(l));

export function sections(body: string): Map<string, string> {
  const out = new Map<string, string>();
  let current: string | null = null;
  let buf: string[] = [];
  const flush = (): void => {
    if (current !== null) out.set(current, buf.join("\n"));
    buf = [];
  };
  for (const line of body.split("\n")) {
    const h2 = /^##\s+(.+?)\s*$/.exec(line);
    if (h2?.[1]) {
      flush();
      current = fold(h2[1]);
    } else if (current !== null) {
      buf.push(line);
    }
  }
  flush();
  return out;
}

export function tableRows(text: string): string[][] {
  return text
    .split("\n")
    .filter((l) => l.trim().startsWith("|"))
    .map((l) =>
      l
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => c.trim()),
    )
    .filter((cells) => !cells.every((c) => /^[-: ]*$/.test(c)));
}

/** Pendências da spec `id`; lista vazia = completa. */
export function checkSpecComplete(root: string, id: string): string[] {
  const doc = loadDocs(root).find((d) => d.id === id && d.kind === "spec");
  if (!doc) return [`${id} não existe em docs/spec/`];
  const issues: string[] = [];
  const secs = sections(doc.body);

  for (const { key, label } of REQUIRED) {
    if (![...secs.keys()].some((k) => k.includes(key))) issues.push(`falta a seção '${label}'`);
  }
  if (
    (doc.date ?? "") >= DOMAIN_REQUIRED_FROM &&
    ![...secs.keys()].some((k) => /^(\d+\.\s*)?dominio\b/.test(k))
  ) {
    issues.push("falta a seção 'Domínio'");
  }

  for (const line of TEMPLATE_PROSE) {
    if (doc.body.includes(line))
      issues.push(`ainda contém texto do template: "${line.slice(0, 50)}…"`);
  }

  const criteriaKey = [...secs.keys()].find((k) => k.includes("criterios"));
  if (criteriaKey !== undefined) {
    const rows = tableRows(secs.get(criteriaKey) ?? "").slice(1); // sem o cabeçalho
    if (rows.length === 0) {
      issues.push("a tabela de critérios não tem nenhuma linha");
    }
    for (const cells of rows) {
      if (!cells[1] || !cells[2]) {
        issues.push(`critério ${cells[0] || "?"} sem texto ou sem 'Como se verifica'`);
      }
    }
  }

  const noCode = doc.body.replace(/^```[\s\S]*?^```/gm, "").replace(/`[^`]*`/g, "");
  for (const m of noCode.matchAll(/<([A-Za-zÀ-ú][^<>\n]{3,})>/g)) {
    issues.push(`marcador de preenchimento esquecido: <${m[1]}>`);
  }
  return issues;
}

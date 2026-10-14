// Completude de uma SPEC (ADR-0020): o que dá para verificar sem LLM. Se o curador entrega o
// template quase intacto ou critérios sem "How to verify", isto reprova antes de gastar
// uma revisão. Se o problema é real ou a decisão é boa é julgamento do revisor.
import { loadDocs } from "./docs.ts";
import { TEMPLATES } from "./templates.ts";

// Títulos dobrados aceitos em inglês e em português (specs antigas).
const REQUIRED = [
  { keys: ["problem"], label: "Problem" },
  { keys: ["decis"], label: "Decisions" },
  { keys: ["criteri"], label: "Acceptance criteria" },
  { keys: ["out of scope", "fora de escopo"], label: "Out of scope" },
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
// Inclui as do template antigo em português, que um projeto pode ainda ter em docs/templates/.
const LEGACY_SPEC_PROSE_PT = [
  "O que falha ou falta hoje, com evidência (arquivo:linha, run, relato). Sem solução aqui.",
  "História de domínio opcional: frases numeradas no vocabulário dos termos (ator, verbo, objeto).",
  "Termo novo entra no glossário (.ai/CONTEXT.md) pela skill modelo-de-dominio.",
  "Cada decisão com ID (D1, D2…) e o porquê. A que for cara de reverter vira ADR e é citada aqui.",
  "Só quando a spec cria ou muda regra de negócio; senão, apague a seção. Uma tabela por agregado,",
  "e cada invariante cita o ID do critério que a verifica.",
  "Comportamento pode seguir a forma EARS: QUANDO <gatilho>, O SISTEMA DEVE <resposta>.",
  "Só quando o trabalho se divide em tarefas; senão, apague a seção. Todo critério cai numa tarefa;",
  "tarefas da mesma onda (mesmas dependências satisfeitas) não alteram o mesmo arquivo.",
  "O que esta spec deliberadamente não faz, e o gatilho para fazer depois.",
  "O que ainda pode mudar a decisão. Pergunta que só o dono do produto responde vai aqui.",
];
const TEMPLATE_PROSE = [
  ...TEMPLATES.SPEC.split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 20 && !/^[#|\-<]/.test(l)),
  ...LEGACY_SPEC_PROSE_PT,
];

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

  for (const { keys, label } of REQUIRED) {
    if (![...secs.keys()].some((k) => keys.some((key) => k.includes(key))))
      issues.push(`falta a seção '${label}'`);
  }
  if (
    (doc.date ?? "") >= DOMAIN_REQUIRED_FROM &&
    ![...secs.keys()].some((k) => /^(\d+\.\s*)?(dominio|domain)\b/.test(k))
  ) {
    issues.push("falta a seção 'Domain'");
  }

  for (const line of TEMPLATE_PROSE) {
    if (doc.body.includes(line))
      issues.push(`ainda contém texto do template: "${line.slice(0, 50)}…"`);
  }

  const criteriaKey = [...secs.keys()].find((k) => k.includes("criteri"));
  if (criteriaKey !== undefined) {
    const rows = tableRows(secs.get(criteriaKey) ?? "").slice(1); // sem o cabeçalho
    if (rows.length === 0) {
      issues.push("a tabela de critérios não tem nenhuma linha");
    }
    for (const cells of rows) {
      if (!cells[1] || !cells[2]) {
        issues.push(`critério ${cells[0] || "?"} sem texto ou sem 'How to verify'`);
      }
    }
  }

  const noCode = doc.body.replace(/^```[\s\S]*?^```/gm, "").replace(/`[^`]*`/g, "");
  for (const m of noCode.matchAll(/<([A-Za-zÀ-ú][^<>\n]{3,})>/g)) {
    issues.push(`marcador de preenchimento esquecido: <${m[1]}>`);
  }
  return issues;
}

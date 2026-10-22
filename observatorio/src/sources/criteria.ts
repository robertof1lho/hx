// Critérios da revisão de um run (hx ADR-0043), para a aba "critérios" da TUI: um item por critério
// com o status em cada rodada de revisão, a rodada em que passou (e ficou passando), quantas rodadas
// falhou e onde os juízes do painel discordaram.
//
// Fontes, por rodada (um `review_ledger` fecha a rodada): o `review_ledger` (`round`, `approved`,
// `total`, `failing[]` — autoridade sobre o que falha), o `review_panel` anterior (`judges[]`,
// `verdicts[]`) e as notas do `review` anterior, de onde saem o título de cada critério e o voto de
// cada juiz (seções `### Juiz <modelo>`, tabelas `| # | Critério | Veredito | … |` e o bloco
// ```criteria com uma linha JSON por critério). As notas têm teto de 4000 caracteres no hx: o que
// não couber fica sem título ou com o voto do juiz desconhecido (`null`), nunca inventado.
//
// Inferências (o ledger só lista os que falham):
// - critério fora de `failing` passou na rodada — salvo quando as tabelas da rodada cobrem o
//   `total` inteiro e não o citam: aí ele não fazia parte da rodada (`absent`);
// - juiz que aprovou deu `met` a todos (o hx força o veredito a bater com o ledger);
// - com um só juiz reprovando, o `failing` é dele: falha nele, passa nos outros.
// Redutor incremental (uma linha por vez), como as etapas: o cache lê o arquivo uma vez só.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Verdict = "met" | "unmet" | "partial";
export type CriterionStatus = Verdict | "absent";

export interface CriterionJudge {
  judge: string;
  /** null = o voto deste juiz no critério não está nos eventos. */
  status: Verdict | null;
}

export interface CriterionRound {
  round: number;
  status: CriterionStatus;
  /** Votos por juiz quando a rodada teve painel; vazio sem painel. */
  judges: CriterionJudge[];
}

export interface RunCriterion {
  id: string;
  title: string | null;
  rounds: CriterionRound[];
  /** Status na última rodada em que o critério apareceu. */
  finalStatus: CriterionStatus;
  /** Rodada em que passou e seguiu passando até o fim; null se termina falhando. */
  passedRound: number | null;
  /** Rodadas em que falhou (unmet ou partial). */
  failingRounds: number;
  /** Em alguma rodada, um juiz deu met e outro não. */
  judgesDisagreed: boolean;
}

export interface CriteriaRound {
  round: number;
  approved: boolean;
  total: number;
  failing: number;
  /** Juízes do painel com o veredito geral de cada um; vazio sem painel. */
  judges: { name: string; ok: boolean }[];
}

export interface RunCriteria {
  rounds: CriteriaRound[];
  items: RunCriterion[];
}

type Raw = Record<string, unknown>;

/** O que um juiz (ou a revisão sem painel) escreveu nas notas de uma rodada. */
interface Section {
  judge: string | null;
  /** Votos por critério, na ordem em que aparecem. */
  verdicts: Map<string, Verdict>;
  titles: Map<string, string>;
}

interface RawRound {
  round: number;
  approved: boolean;
  total: number;
  failing: string[];
  panel: { judges: string[]; verdicts: boolean[] } | null;
  sections: Section[];
}

export interface CriteriaState {
  rounds: RawRound[];
  /** Notas e painel vistos desde o último `review_ledger` (a rodada em aberto). */
  pendingNotes: Section[] | null;
  pendingPanel: { judges: string[]; verdicts: boolean[] } | null;
}

export function freshCriteriaState(): CriteriaState {
  return { rounds: [], pendingNotes: null, pendingPanel: null };
}

const TITLE_MAX = 120;

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** Texto de veredito (tabela em pt-BR ou en, ou o `verdict` do bloco criteria) → Verdict. */
export function verdictOf(text: string): Verdict | null {
  const t = text.replace(/[*_`]/g, "").trim().toLowerCase();
  if (t === "") return null;
  if (/parcial|em parte|partial/.test(t)) return "partial";
  if (/^(não|nao|unmet|not met)|não atendido|nao atendido/.test(t)) return "unmet";
  if (/^(atendido|met|corrigido|ok|sim|yes)/.test(t)) return "met";
  return null;
}

function cleanTitle(text: string): string {
  const t = text.replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim();
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1)}…` : t;
}

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());

/** Tabelas `| # | Critério | Veredito | … |` de um trecho das notas. */
function parseTables(text: string, sec: Section): void {
  let cols: { id: number; title: number; verdict: number } | null = null;
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("|")) {
      cols = null;
      continue;
    }
    const cs = cells(t);
    const verdictCol = cs.findIndex((c) => /^(veredito|verdict)$/i.test(c));
    if (verdictCol >= 0) {
      const titleCol = cs.findIndex((c) => /^(crit[ée]rio|criterion)$/i.test(c));
      cols = { id: 0, title: titleCol, verdict: verdictCol };
      continue;
    }
    if (cols === null || /^[-:\s|]+$/.test(t)) continue;
    const id = (cs[cols.id] ?? "").replace(/[*`]/g, "").trim();
    if (id === "" || id.length > 16 || /\s/.test(id)) continue;
    const v = verdictOf(cs[cols.verdict] ?? "");
    if (v !== null && !sec.verdicts.has(id)) sec.verdicts.set(id, v);
    const title = cols.title >= 0 ? cleanTitle(cs[cols.title] ?? "") : "";
    if (title !== "" && !sec.titles.has(id)) sec.titles.set(id, title);
  }
}

/** Bloco ```criteria (uma linha JSON por critério); vale sobre a tabela. Linha cortada fica fora. */
function parseFence(text: string, sec: Section): void {
  const fences = [...text.matchAll(/```[ \t]*criteria[^\n]*\n([\s\S]*?)(?:```|$)/gi)];
  const body = fences.at(-1)?.[1];
  if (body === undefined) return;
  for (const line of body.split("\n")) {
    const l = line.trim().replace(/,$/, "");
    if (!l.startsWith("{")) continue;
    try {
      const v: unknown = JSON.parse(l);
      if (typeof v !== "object" || v === null) continue;
      const r = v as Raw;
      const id = typeof r.id === "string" || typeof r.id === "number" ? String(r.id).trim() : "";
      const verdict = typeof r.verdict === "string" ? verdictOf(r.verdict) : null;
      if (id !== "" && verdict !== null) sec.verdicts.set(id, verdict);
    } catch {
      // linha cortada pelo teto das notas
    }
  }
}

/** As notas de uma revisão, por juiz (`### Juiz <modelo>`); sem cabeçalho, uma seção anônima. */
export function parseNotes(notes: string): Section[] {
  const parts: { judge: string | null; text: string }[] = [];
  let cur: { judge: string | null; lines: string[] } = { judge: null, lines: [] };
  const flush = () => {
    const text = cur.lines.join("\n");
    if (cur.judge !== null || text.trim() !== "") parts.push({ judge: cur.judge, text });
  };
  for (const line of notes.split("\n")) {
    const m = /^###\s+Juiz\s+(\S+)\s*$/.exec(line.trim());
    if (m?.[1] !== undefined) {
      flush();
      cur = { judge: m[1], lines: [] };
    } else {
      cur.lines.push(line);
    }
  }
  flush();
  return parts.map((p) => {
    const sec: Section = { judge: p.judge, verdicts: new Map(), titles: new Map() };
    parseTables(p.text, sec);
    parseFence(p.text, sec);
    return sec;
  });
}

export function applyCriteriaLine(st: CriteriaState, line: string): void {
  const t = line.trim();
  if (!t) return;
  let e: Raw;
  try {
    const v: unknown = JSON.parse(t);
    if (typeof v !== "object" || v === null || Array.isArray(v)) return;
    e = v as Raw;
  } catch {
    return;
  }
  switch (str(e.kind)) {
    case "review_panel": {
      const judges = Array.isArray(e.judges) ? e.judges.map(String) : [];
      const verdicts = Array.isArray(e.verdicts) ? e.verdicts.map((v) => v === "approved") : [];
      st.pendingPanel = { judges, verdicts };
      return;
    }
    case "review":
      st.pendingNotes = typeof e.notes === "string" ? parseNotes(e.notes) : [];
      return;
    case "review_ledger": {
      // `{ round }` sozinho: a revisão não teve ledger (hx grava assim quando não há resumo).
      if (Array.isArray(e.failing)) {
        const failing = e.failing.map(String);
        st.rounds.push({
          round: typeof e.round === "number" ? e.round : st.rounds.length + 1,
          approved: e.approved === true,
          total: typeof e.total === "number" ? e.total : failing.length,
          failing,
          panel: st.pendingPanel,
          sections: st.pendingNotes ?? [],
        });
      }
      st.pendingNotes = null;
      st.pendingPanel = null;
      return;
    }
  }
}

const RANK: Record<Verdict, number> = { met: 0, partial: 1, unmet: 2 };

/** Votos por juiz de um critério que falha (`failing`) ou passa nesta rodada. */
function judgesOf(r: RawRound, id: string, failing: boolean): CriterionJudge[] {
  const p = r.panel;
  if (p === null || p.judges.length < 2) return [];
  const rejecting = p.judges.filter((_, i) => p.verdicts[i] !== true);
  return p.judges.map((judge, i) => {
    if (p.verdicts[i] === true || !failing) return { judge, status: "met" as const };
    const own = r.sections.find((s) => s.judge === judge)?.verdicts.get(id);
    if (own !== undefined) return { judge, status: own };
    // Só ele reprovou: o `failing` da rodada é dele.
    if (rejecting.length === 1) return { judge, status: "unmet" as const };
    return { judge, status: null };
  });
}

/** Os critérios do run; null quando nenhuma revisão gravou ledger. */
export function finishCriteria(st: CriteriaState): RunCriteria | null {
  if (st.rounds.length === 0) return null;
  // Ordem: como aparecem nas tabelas, depois os que só aparecem no `failing`.
  const order: string[] = [];
  const titles = new Map<string, string>();
  const seen = new Set<string>();
  const add = (id: string) => {
    if (!seen.has(id)) {
      seen.add(id);
      order.push(id);
    }
  };
  for (const r of st.rounds) {
    for (const s of r.sections) {
      for (const id of s.verdicts.keys()) add(id);
      for (const [id, title] of s.titles) {
        add(id);
        if (!titles.has(id)) titles.set(id, title);
      }
    }
    for (const id of r.failing) add(id);
  }

  const items: RunCriterion[] = order.map((id) => {
    const rounds: CriterionRound[] = st.rounds.map((r) => {
      const named = new Set<string>();
      let worst: Verdict | null = null;
      for (const s of r.sections) {
        for (const k of s.verdicts.keys()) named.add(k);
        for (const k of s.titles.keys()) named.add(k);
        const v = s.verdicts.get(id);
        if (v !== undefined && v !== "met" && (worst === null || RANK[v] > RANK[worst])) worst = v;
      }
      const failing = r.failing.includes(id);
      let status: CriterionStatus;
      if (failing) status = worst ?? "unmet";
      else if (!named.has(id) && named.size >= r.total && r.total > 0) status = "absent";
      else status = "met";
      return { round: r.round, status, judges: status === "absent" ? [] : judgesOf(r, id, failing) };
    });
    const present = rounds.filter((r) => r.status !== "absent");
    const finalStatus = present.at(-1)?.status ?? "absent";
    let passedRound: number | null = null;
    if (finalStatus === "met") {
      for (let i = present.length - 1; i >= 0; i--) {
        const r = present[i] as CriterionRound;
        if (r.status !== "met") break;
        passedRound = r.round;
      }
    }
    const judgesDisagreed = rounds.some((r) => {
      const known = r.judges.filter((j) => j.status !== null);
      return known.some((j) => j.status === "met") && known.some((j) => j.status !== "met");
    });
    return {
      id,
      title: titles.get(id) ?? null,
      rounds,
      finalStatus,
      passedRound,
      failingRounds: rounds.filter((r) => r.status === "unmet" || r.status === "partial").length,
      judgesDisagreed,
    };
  });

  return {
    rounds: st.rounds.map((r) => ({
      round: r.round,
      approved: r.approved,
      total: r.total,
      failing: r.failing.length,
      judges: r.panel === null ? [] : r.panel.judges.map((name, i) => ({ name, ok: r.panel?.verdicts[i] === true })),
    })),
    items,
  };
}

/** Lê o events.jsonl inteiro (sem cache; o servidor usa `createRunCache`). */
export function readCriteria(runDir: string): RunCriteria | null {
  const path = join(runDir, "events.jsonl");
  if (!existsSync(path)) return null;
  const st = freshCriteriaState();
  for (const line of readFileSync(path, "utf8").split("\n")) applyCriteriaLine(st, line);
  return finishCriteria(st);
}

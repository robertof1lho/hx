// Etapa atual de um run vivo: o `▶ <etapa> (<agente>)` da statusline do Claude Code do operador.
//
// Espelho da linha 3 de `~/.claude/statusline.sh` (bloco "LINHA 3 — run do hx em andamento"; o
// `hx cc statusline` repassa a saída dela, ver `src/cli-commands/cc.ts` do hx). O script não vive no
// repositório e é jq sobre events.jsonl, então não dá para importá-lo: esta é a mesma regra, pura.
//   etapa  = .next do último `phase_done` // `.phase` do state.json (não vazia) // .agent do último
//            `agent_start` // "…"
//   agente = .agent do último `llm_call` // .agent do último `agent_start` // ""; só aparece quando não
//            é vazio nem "main"
// `//` do jq só pula null/ausente: o ÚLTIMO evento do tipo decide, mesmo sem o campo (não volta aos
// anteriores). Se o script mudar, mude aqui e em `test/stage.test.ts` (que fixa as saídas dele).

export interface RunStage {
  stage: string;
  /** Agente da chamada mais recente; null quando a statusline não o mostra (vazio ou "main"). */
  agent: string | null;
}

/** O que a regra lê, já reduzido dos eventos (`RunEventsState`) e do state.json. */
export interface StageInputs {
  /** `.next` do último `phase_done` (null se não há ou se o último não tem `next` texto). */
  phaseNext: string | null;
  /** `.phase` do state.json. */
  statePhase: string | null;
  /** `.agent` do último `agent_start`. */
  agentStart: string | null;
  /** `.agent` do último `llm_call`. */
  llmAgent: string | null;
}

export function deriveStage(i: StageInputs): RunStage {
  const statePhase = i.statePhase === "" ? null : i.statePhase;
  const stage = i.phaseNext ?? statePhase ?? i.agentStart ?? "…";
  const agent = i.llmAgent ?? i.agentStart ?? "";
  return { stage, agent: agent !== "" && agent !== "main" ? agent : null };
}

/** O texto da statusline, sem cores: `▶ etapa (agente)` ou `▶ etapa`. */
export function stageLine(s: RunStage): string {
  return s.agent === null ? `▶ ${s.stage}` : `▶ ${s.stage} (${s.agent})`;
}

/** `.phase` texto do state.json; null se ausente, ilegível ou de outro tipo. */
export function statePhaseFromText(text: string | null): string | null {
  if (text === null) return null;
  try {
    const o: unknown = JSON.parse(text);
    if (typeof o !== "object" || o === null) return null;
    const phase = (o as Record<string, unknown>).phase;
    return typeof phase === "string" ? phase : null;
  } catch {
    return null;
  }
}

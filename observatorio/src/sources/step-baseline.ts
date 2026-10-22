// Referência de cada etapa ("normal" do projeto): a mediana da duração e do custo de cada fase (ou
// agente delegado) nos runs terminados mais recentes do mesmo projeto, sem o run aberto. A TUI marca o
// card da etapa que passou muito disso ("⏱ 2,3× a mediana do IMPLEMENT").
// Custo: a TUI consulta o detalhe a cada ~2 s. A amostra do projeto (quais runs entram) fica guardada
// por alguns segundos; as etapas de cada run são lidas fora da requisição (em fatias, no laço de
// eventos) e relidas só quando o carimbo (tamanho:mtime) do events.jsonl muda; a ordem vem do nome da
// pasta (o runId começa com AAAAMMDDTHHMMSS), e só os candidatos mais novos têm o resumo consultado,
// até completar a amostra.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fsReader, type FileReader } from "../aggregates/reader.ts";
import { listWorktrees, realGit, type GitRunner, type RunSummary } from "./runs.ts";
import { applyStepLine, finishSteps, freshStepsState, type RunStep } from "./steps.ts";

/** Runs terminados que entram na amostra de um projeto. */
export const BASELINE_SAMPLE = 50;
/** Por quanto tempo a lista de runs da amostra vale sem varrer as pastas de novo. */
export const BASELINE_TTL_MS = 15_000;
/** Pastas de run com etapas guardadas ao mesmo tempo (todas as amostras somadas). */
const STEPS_MAX = 2_000;
/** Tempo máximo de leitura por volta do laço de eventos. */
const SLICE_MS = 20;

export interface StepBaseline {
  /** Mediana da duração (ms) das ocorrências concluídas da etapa; null sem nenhuma. */
  durationMs: number | null;
  /** Mediana do custo (US$); null sem nenhuma. */
  usd: number | null;
  /** Ocorrências concluídas na amostra (uma fase que volta no laço conta cada vez). */
  n: number;
}

/** Por nome da etapa (fase do workflow ou agente delegado). */
export type Baselines = Record<string, StepBaseline>;

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const hi = s[mid] ?? 0;
  return s.length % 2 === 1 ? hi : ((s[mid - 1] ?? 0) + hi) / 2;
}

/** Medianas por nome sobre as etapas concluídas (status ≠ running, com duração) de cada run. Pura. */
export function computeBaselines(runs: RunStep[][]): Baselines {
  const acc = new Map<string, { durations: number[]; usd: number[] }>();
  for (const steps of runs) {
    for (const s of steps) {
      if (s.status === "running" || s.end === null || s.durationMs === null) continue;
      let a = acc.get(s.name);
      if (a === undefined) {
        a = { durations: [], usd: [] };
        acc.set(s.name, a);
      }
      a.durations.push(s.durationMs);
      a.usd.push(s.usd);
    }
  }
  const out: Baselines = {};
  for (const [name, a] of acc) out[name] = { durationMs: median(a.durations), usd: median(a.usd), n: a.durations.length };
  return out;
}

export interface StepBaselineDeps {
  git?: GitRunner;
  /** Resumo de uma pasta de run (o servidor injeta o do `run-cache`); decide se o run terminou. */
  summary: (runDir: string) => RunSummary;
  reader?: FileReader;
  now?: () => number;
  ttlMs?: number;
  sample?: number;
  /** Agenda a leitura das pastas que faltam (padrão: próxima volta do laço; síncrono nos testes). */
  schedule?: (fn: () => void) => void;
  /** Pastas de run em `<worktree>/.ai/runs` (injetável nos testes). */
  listDirs?: (runsDir: string) => string[];
}

export interface StepBaselineCache {
  /**
   * Medianas das etapas nos runs terminados recentes do projeto, sem o run `runId`. `{}` enquanto
   * alguma pasta da amostra ainda está sendo lida em segundo plano.
   */
  forRun(projectRoot: string, runId: string): Baselines;
}

interface Sampled {
  runId: string;
  runDir: string;
}

function realListDirs(runsDir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(runsDir);
  } catch {
    return [];
  }
  return names.filter((name) => {
    try {
      return statSync(join(runsDir, name)).isDirectory();
    } catch {
      return false;
    }
  });
}

// Duração e custo só dependem dos limites das etapas e do `usd` das chamadas: o grosso dos bytes
// (entrada e saída do modelo, resultado de ferramenta) não precisa passar pelo JSON.parse. O hx grava
// `kind` no começo da linha e os campos curtos do `llm_call` antes dos payloads.
const KIND_RE = /"kind":"([^"]+)"/;
const PAYLOAD_KEYS = [',"toolCallDetails":', ',"inputMessages":', ',"input":', ',"output":'];

/** A linha reduzida ao que a referência usa; null = linha que não muda duração nem custo. */
export function slimLine(line: string): string | null {
  const kind = KIND_RE.exec(line.slice(0, 256))?.[1];
  if (kind === "tool_call") return null;
  if (kind !== "llm_call") return line;
  // Os campos curtos ficam nos primeiros bytes: a busca não varre o payload inteiro.
  const head = line.slice(0, 4096);
  let cut = -1;
  for (const key of PAYLOAD_KEYS) {
    const i = head.indexOf(key);
    if (i >= 0 && (cut < 0 || i < cut)) cut = i;
  }
  if (cut < 0) return line;
  const slim = `${line.slice(0, cut)}}`;
  try {
    JSON.parse(slim);
    return slim;
  } catch {
    return line;
  }
}

const ended = (s: RunSummary): boolean => s.outcome !== "running" && s.outcome !== "empty";

export function createStepBaselineCache(deps: StepBaselineDeps): StepBaselineCache {
  const git = deps.git ?? realGit;
  const reader = deps.reader ?? fsReader;
  const now = deps.now ?? Date.now;
  const ttl = deps.ttlMs ?? BASELINE_TTL_MS;
  const size = Math.max(1, deps.sample ?? BASELINE_SAMPLE);
  const listDirs = deps.listDirs ?? realListDirs;
  const schedule = deps.schedule ?? ((fn: () => void) => void setTimeout(fn, 0));
  const samples = new Map<string, { at: number; runs: Sampled[] }>();
  // Map em ordem de uso (LRU): etapas concluídas de cada pasta, pelo carimbo do events.jsonl.
  const stepsByDir = new Map<string, { stamp: string; steps: RunStep[] }>();

  /** Os `size + 1` runs terminados mais novos (um a mais: o aberto pode estar entre eles). */
  function sampleOf(root: string): Sampled[] {
    const cached = samples.get(root);
    const t = now();
    if (cached !== undefined && t - cached.at < ttl) return cached.runs;
    const all: Sampled[] = [];
    const seen = new Set<string>();
    for (const wt of listWorktrees(root, git)) {
      const runsDir = join(wt.path, ".ai", "runs");
      for (const runId of listDirs(runsDir)) {
        if (seen.has(runId)) continue;
        seen.add(runId);
        all.push({ runId, runDir: join(runsDir, runId) });
      }
    }
    all.sort((a, b) => b.runId.localeCompare(a.runId));
    const runs: Sampled[] = [];
    for (const r of all) {
      if (runs.length > size) break;
      if (ended(deps.summary(r.runDir))) runs.push(r);
    }
    samples.set(root, { at: t, runs });
    return runs;
  }

  const stampOf = (runDir: string): string | null => {
    const st = reader.stat(join(runDir, "events.jsonl"));
    return st === null ? null : `${st.size}:${st.mtimeMs}`;
  };

  /** Etapas guardadas com o carimbo atual; undefined = falta ler (ou o arquivo mudou). */
  function fresh(runDir: string): RunStep[] | undefined {
    const stamp = stampOf(runDir);
    if (stamp === null) return [];
    const hit = stepsByDir.get(runDir);
    if (hit === undefined || hit.stamp !== stamp) return undefined;
    stepsByDir.delete(runDir);
    stepsByDir.set(runDir, hit);
    return hit.steps;
  }

  function parse(runDir: string): void {
    const stamp = stampOf(runDir);
    if (stamp === null) return;
    const state = freshStepsState();
    for (const line of reader.readFrom(join(runDir, "events.jsonl"), 0).split("\n")) {
      const slim = slimLine(line);
      if (slim !== null) applyStepLine(state, slim);
    }
    stepsByDir.delete(runDir);
    stepsByDir.set(runDir, { stamp, steps: finishSteps(state, { running: false }) });
    while (stepsByDir.size > STEPS_MAX) {
      const oldest = stepsByDir.keys().next().value;
      if (oldest === undefined) break;
      stepsByDir.delete(oldest);
    }
  }

  // Leitura fora da requisição: o detalhe responde na hora (sem referência na primeira vez) e as
  // pastas que faltam são lidas em fatias de até SLICE_MS, uma volta do laço de eventos por fatia.
  const pending = new Set<string>();
  let scheduled = false;
  function drain(): void {
    scheduled = false;
    const t0 = now();
    for (const dir of [...pending]) {
      pending.delete(dir);
      if (fresh(dir) === undefined) parse(dir);
      if (now() - t0 >= SLICE_MS) break;
    }
    kick();
  }
  function kick(): void {
    if (pending.size === 0 || scheduled) return;
    scheduled = true;
    schedule(drain);
  }

  /** As etapas de todos os runs, ou null enquanto alguma pasta ainda não foi lida. */
  function collect(runs: Sampled[]): RunStep[][] | null {
    const out: RunStep[][] = [];
    for (const r of runs) {
      const steps = fresh(r.runDir);
      if (steps === undefined) return null;
      out.push(steps);
    }
    return out;
  }

  return {
    forRun(projectRoot, runId) {
      const runs = sampleOf(projectRoot)
        .filter((r) => r.runId !== runId)
        .slice(0, size);
      let all = collect(runs);
      if (all === null) {
        for (const r of runs) if (fresh(r.runDir) === undefined) pending.add(r.runDir);
        kick();
        // Com um agendador síncrono (testes), já leu tudo.
        all = collect(runs);
      }
      return all === null ? {} : computeBaselines(all);
    },
  };
}

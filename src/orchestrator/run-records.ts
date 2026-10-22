// Registros em disco do run: `report.json` (resumos do workflow, do legado e do `--agentic`,
// mais as chaves que o workflow genérico acrescenta: workers, acessos à internet, spec/HEAD) e
// `state.json` (checkpoint por fase, com os workers acompanhados pelos eventos `worker_*`).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Spend } from "../kernel/budget.ts";
import type { ExplorationNudgeMode } from "../kernel/compaction.ts";
import type { EventLog } from "../kernel/events.ts";
import type { ResourceGuard } from "../kernel/resources.ts";
import { type RunName, readNameOverride } from "../observability/run-name.ts";
import type { WebAccessLedger } from "../tools/web.ts";
import type { ValidationReport } from "../validation/gates.ts";
import type { AgenticCheckpoint } from "../workflows/runner.ts";
import {
  type FailureClass,
  type RunState as WorkflowRunState,
  failureClassOf,
} from "../workflows/types.ts";
import type { AgenticIncomplete } from "./agentic-outcome.ts";
import { type ExplorationReport, ExplorationTally } from "./exploration-report.ts";
import type { AgenticSummary, FamilyDegradation, RunState, RunSummary } from "./types.ts";

export class RunRecords {
  /** SPEC-0013 Q24: run de origem quando este é uma retomada. */
  resumedFrom?: string;
  /** SPEC-0016 L1: `--spec` do run e HEAD no início (gravados no report). */
  spec?: string;
  baseCommit?: string;
  /** ADR-0030 `prefer`: juízes que julgaram com a família do implementador (um por agente+modelo). */
  readonly familyDegraded: FamilyDegradation[] = [];
  /** Nome do run (derivado na partida; o do modelo quando chega). */
  name?: RunName;
  /** `[context] exploration_nudge` do run; definido = o report leva `exploration`. */
  explorationMode?: ExplorationNudgeMode;
  readonly #exploration = new ExplorationTally();

  constructor(
    private readonly runId: string,
    private readonly runDir: string,
    private readonly log: EventLog,
    private readonly spend: Spend,
    /** O mesmo array de avisos do orquestrador (cresce durante o run). */
    private readonly warnings: string[],
    private readonly webAccess: WebAccessLedger,
    private readonly resources?: ResourceGuard,
  ) {
    // Vive o run inteiro (um RunRecords por run): sem unsubscribe.
    log.subscribe((rec) => this.#exploration.observe(rec));
  }

  /**
   * ADR-0030 `prefer`/`model`: um `model_family_degraded` do LLMClient. O aviso entra no mesmo array dos
   * avisos do run — todo report (agentic, workflow, legado) e o resumo impresso no fim o mostram.
   */
  noteFamilyDegraded(rec: Record<string, unknown>): void {
    const entry: FamilyDegradation = {
      agent: String(rec.agent ?? ""),
      requested: String(rec.requested ?? ""),
      model: String(rec.model ?? ""),
      reason: String(rec.reason ?? ""),
    };
    if (this.familyDegraded.some((d) => d.agent === entry.agent && d.model === entry.model)) return;
    this.familyDegraded.push(entry);
    // `model` (emenda 2026-10-14): a cadeia escolhida pelo dono pôs o juiz na família do main.
    const motivo =
      entry.reason === "family_guard_model"
        ? 'family_guard = "model"'
        : `${entry.requested} e a outra família sem modelo utilizável`;
    this.warnings.push(
      `julgamento sem independência de família: ${entry.agent} julgou com ${entry.model} (${motivo})`,
    );
  }

  /** Emenda ADR-0007: avisos de exploração do run (ausente sem `explorationMode`). */
  explorationReport(): ExplorationReport | undefined {
    return this.explorationMode ? this.#exploration.report(this.explorationMode) : undefined;
  }

  #familyField(): { familyDegraded?: FamilyDegradation[] } {
    return this.familyDegraded.length ? { familyDegraded: [...this.familyDegraded] } : {};
  }

  /** Nome em vigor: o manual (`hx runs rename`, `name.json`) vence o derivado e o do modelo. */
  currentName(): RunName | undefined {
    return readNameOverride(this.runDir) ?? this.name;
  }

  #nameFields(): { name?: string; nameSource?: string } {
    const n = this.currentName();
    return n ? { name: n.name, nameSource: n.source } : {};
  }

  /** Grava o `report.json` do run (com o nome, que também segue no `*_end` e no resumo). */
  write(summary: RunSummary | AgenticSummary): void {
    Object.assign(summary, this.#nameFields());
    writeFileSync(join(this.runDir, "report.json"), JSON.stringify(summary, null, 2), "utf8");
  }

  /** Fecha o run `--agentic`: monta o `AgenticSummary`, grava o report e emite `agentic_run_end`. */
  finishAgentic(
    end:
      | string
      | {
          outcome: string;
          failureClass?: FailureClass;
          incomplete?: AgenticIncomplete;
          /** Avisos do desfecho (delegação superada, critério não verificável) além dos do run. */
          warnings?: string[];
        },
    managerIterations: number,
    finalMessage?: string,
  ): AgenticSummary {
    const {
      outcome,
      failureClass,
      incomplete,
      warnings: extra,
    } = typeof end === "string" ? { outcome: end } : end;
    const warnings = [...this.warnings, ...(extra ?? [])];
    const web = this.webAccess.summary();
    // Q08: classe sempre que `outcome ≠ completed` (antes só resources/idle tinham).
    const cls = failureClass ?? failureClassOf(outcome);
    const summary: AgenticSummary = {
      runId: this.runId,
      ...(this.resumedFrom ? { resumedFrom: this.resumedFrom } : {}),
      outcome,
      managerIterations,
      spend: this.spend.toJSON(),
      runDir: this.runDir,
      ...(cls ? { failureClass: cls } : {}),
      ...(incomplete ? { incomplete } : {}),
      ...(warnings.length ? { warnings } : {}),
      ...(this.resources ? { resources: { ...this.resources.report } } : {}),
      ...(web ? { webAccess: web } : {}),
      // A resposta do manager ao operador (critérios e evidência): o headless e o `hx_report`
      // a mostram, e o observatório a lê do report. Saída para humano, não prompt.
      ...(finalMessage?.trim() ? { finalMessage } : {}),
      ...this.#familyField(),
    };
    const exploration = this.explorationReport();
    if (exploration) summary.exploration = exploration;
    this.write(summary);
    this.log.emit("agentic_run_end", { ...summary });
    return summary;
  }

  /**
   * `state.json` do `--agentic` (emenda Q48/OOM): gravado no início e a cada commit/delegação,
   * para `hx resume` relançar o gerente na mesma árvore se o processo morrer.
   */
  checkpointAgentic(ck: AgenticCheckpoint): void {
    writeFileSync(
      join(this.runDir, "state.json"),
      JSON.stringify(
        {
          ...ck,
          ...this.#nameFields(),
          ...(this.resumedFrom ? { resumedFrom: this.resumedFrom } : {}),
          spend: this.spend.toJSON(),
        },
        null,
        2,
      ),
      "utf8",
    );
  }

  checkpointWorkflow(st: WorkflowRunState): void {
    writeFileSync(
      join(this.runDir, "state.json"),
      JSON.stringify(
        {
          ...st,
          ...this.#nameFields(),
          ...(this.resumedFrom ? { resumedFrom: this.resumedFrom } : {}),
          ...(this.warnings.length ? { warnings: [...this.warnings] } : {}),
          spend: this.spend.toJSON(),
        },
        null,
        2,
      ),
      "utf8",
    );
  }

  // SPEC-0011 §7: state.json registra workers a partir dos eventos `worker_*` (já
  // redigidos pelo runner — F35). Devolve o unsubscribe para o fim do run.
  trackWorkers(st: WorkflowRunState): () => void {
    return this.log.subscribe((rec) => {
      const kind = String(rec.kind);
      if (!kind.startsWith("worker_") || typeof rec.workerId !== "string") return;
      const workerId = rec.workerId;
      if (kind === "worker_spawned") {
        st.workers[workerId] = {
          workerId,
          name: String(rec.name),
          task: String(rec.task ?? ""),
          profile: String(rec.profile),
          grantSummary: Array.isArray(rec.grantSummary) ? rec.grantSummary.map(String) : [],
          status: "running",
          attempt: 0,
          retries: 0,
          iterations: 0,
          startedAt: Date.now(),
        };
        this.checkpointWorkflow(st);
        return;
      }
      const entry = st.workers[workerId];
      if (!entry) return;
      if (kind === "worker_started") {
        entry.attempt = Number(rec.attempt) || entry.attempt;
        entry.status = "running";
      } else if (kind === "worker_iteration") {
        entry.iterations = Math.max(entry.iterations ?? 0, Number(rec.iteration) || 0);
        return; // frequente; o próximo marco grava o state
      } else if (kind === "worker_retry_scheduled") {
        entry.retries = (entry.retries ?? 0) + 1;
      } else if (kind === "worker_completed") {
        entry.status = "completed";
        entry.outcome = String(rec.outcome);
        if (typeof rec.iterations === "number") entry.iterations = rec.iterations;
        entry.completedAt = Date.now();
      } else if (kind === "worker_failed") {
        entry.status = "failed";
        entry.cause = String(rec.cause ?? "");
        entry.completedAt = Date.now();
      } else return;
      this.checkpointWorkflow(st);
    });
  }

  /** SPEC-0016 L1: o report de um workflow genérico também leva `spec` e `baseCommit`. */
  writeTraceReport(): void {
    const path = join(this.runDir, "report.json");
    const family = this.familyDegraded.length > 0;
    const exploration = this.explorationReport();
    if ((!this.spec && !this.baseCommit && !family && !exploration) || !existsSync(path)) return;
    const report = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    if (exploration) report.exploration = exploration;
    if (this.spec) report.spec = this.spec;
    if (this.baseCommit) report.baseCommit = this.baseCommit;
    // ADR-0030 `prefer`: o report do workflow também marca o juiz sem independência de família.
    if (family) report.familyDegraded = [...this.familyDegraded];
    writeFileSync(path, JSON.stringify(report, null, 2), "utf8");
  }

  /** NET (Q50): o report de um workflow genérico também resume os acessos à internet. */
  writeWebAccessReport(): void {
    const path = join(this.runDir, "report.json");
    const web = this.webAccess.summary();
    if (!web || !existsSync(path)) return;
    const report = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    report.webAccess = web;
    writeFileSync(path, JSON.stringify(report, null, 2), "utf8");
  }

  // SPEC-0011 §7: resumo de workers numa chave própria do report.json (mescla com
  // o que já foi escrito, para não disputar o formato com outras chaves).
  writeWorkersReport(st: WorkflowRunState): void {
    const path = join(this.runDir, "report.json");
    if (!existsSync(path)) return;
    const items = Object.values(st.workers).map((w) => ({
      workerId: w.workerId,
      name: w.name,
      profile: w.profile ?? w.name,
      grantSummary: w.grantSummary ?? [],
      status: w.status,
      outcome: w.outcome ?? null,
      cause: w.cause ?? null,
      attempts: w.attempt,
      retries: w.retries ?? 0,
      iterations: w.iterations ?? 0,
      spend: {},
      events: "events.jsonl",
    }));
    const count = (s: string) => items.filter((i) => i.status === s).length;
    const report = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    report.workers = {
      total: items.length,
      completed: count("completed"),
      failed: count("failed"),
      running: count("running"),
      items,
    };
    writeFileSync(path, JSON.stringify(report, null, 2), "utf8");
  }

  /** `state.json` do caminho legado. */
  checkpointLegacy(st: RunState): void {
    writeFileSync(
      join(this.runDir, "state.json"),
      JSON.stringify({ ...st, ...this.#nameFields(), spend: this.spend.toJSON() }, null, 2),
      "utf8",
    );
  }

  /** Fecha o caminho legado (e o `halted_config` do `run`): report, `run_end` e o resumo. */
  finishLegacy(
    st: RunState,
    outcome: string,
    report?: ValidationReport,
    failureClass?: FailureClass,
  ): RunSummary {
    const summary: RunSummary = {
      runId: this.runId,
      outcome,
      phase: st.phase,
      correctionLoops: st.correctionLoops,
      escalations: st.escalations,
      validation: report ? report.summary() : null,
      spend: this.spend.toJSON(),
      runDir: this.runDir,
    };
    const cls = failureClass ?? failureClassOf(outcome);
    if (cls) summary.failureClass = cls;
    this.decorate(summary);
    this.write(summary);
    this.log.emit("run_end", { ...summary });
    return summary;
  }

  /** SPEC-0013 Q24/Q28: origem da retomada e avisos no report. */
  decorate(summary: RunSummary): void {
    if (this.resumedFrom) summary.resumedFrom = this.resumedFrom;
    if (this.warnings.length) summary.warnings = [...this.warnings];
    if (this.resources) summary.resources = { ...this.resources.report };
    const web = this.webAccess.summary();
    if (web) summary.webAccess = web;
    if (this.spec) summary.spec = this.spec;
    if (this.baseCommit) summary.baseCommit = this.baseCommit;
    if (this.familyDegraded.length) summary.familyDegraded = [...this.familyDegraded];
    const exploration = this.explorationReport();
    if (exploration) summary.exploration = exploration;
  }
}

/** SPEC-0016 L1: HEAD do projeto (sha completo); undefined fora de repositório ou sem commit. */
export function headCommit(root: string): string | undefined {
  try {
    const r = Bun.spawnSync(["git", "rev-parse", "--verify", "-q", "HEAD^{commit}"], {
      cwd: root,
      windowsHide: true,
    });
    const sha = r.stdout.toString().trim();
    return r.exitCode === 0 && sha !== "" ? sha : undefined;
  } catch {
    return undefined;
  }
}

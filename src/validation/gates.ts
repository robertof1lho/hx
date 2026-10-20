// paridade: reference/harness/validation/gates.py
// Portões determinísticos. Custam ~0 e rodam ANTES de qualquer revisão por LLM.
import { type Operations, runShell } from "../operations/local.ts";
import type { SetupOutcome } from "./setup.ts";

const MAX_OUTPUT = 6_000;
const MAX_FAILURE_LINES = 40;
const FAILURE_LINE = /fail|error|✗/i;

const TRUNC_MARK = "\n…[truncado]…\n";
const FAIL_HEADER = "[linhas de falha]\n";
const FAIL_FOOTER = "\n\n";

/** Últimos `n` chars; `n <= 0` → "" (`slice(-0)` devolveria o texto inteiro). */
function lastChars(text: string, n: number): string {
  return n > 0 ? text.slice(text.length - n) : "";
}

/** Bloco de linhas de falha com no máximo `cap` chars; corta do início (mantém as últimas). */
function failureBlock(lines: string[], cap: number): string {
  const kept: string[] = [];
  let size = FAIL_HEADER.length + FAIL_FOOTER.length;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? "";
    const add = line.length + (kept.length ? 1 : 0);
    if (size + add > cap) break;
    kept.unshift(line);
    size += add;
  }
  return kept.length ? `${FAIL_HEADER}${kept.join("\n")}${FAIL_FOOTER}` : "";
}

/**
 * SPEC-0013 Q21: a falha costuma estar no fim da saída. Saída curta passa inteira;
 * longa vira linhas de falha (até N, no máximo metade do orçamento) + cabeça e cauda.
 * Teto rígido: o resultado nunca passa de `max` chars.
 */
export function condenseOutput(raw: string, max = MAX_OUTPUT): string {
  const text = raw.trim();
  const budget = Math.max(0, Math.floor(max));
  if (text.length <= budget) return text;
  const failures = text
    .split("\n")
    .filter((l) => FAILURE_LINE.test(l))
    .slice(-MAX_FAILURE_LINES)
    .map((l) => l.slice(0, 300));
  const failBlock = failureBlock(failures, Math.floor(budget / 2));
  const rest = budget - failBlock.length - TRUNC_MARK.length;
  // Orçamento pequeno demais para bloco + marcador: só a cauda, que é onde a falha costuma estar.
  if (rest <= 0) return lastChars(text, budget);
  const headLen = Math.floor(rest / 3);
  const head = text.slice(0, headLen);
  const tail = lastChars(text, rest - headLen);
  return `${failBlock}${head}${TRUNC_MARK}${tail}`;
}

export interface GateResult {
  name: string;
  passed: boolean;
  exitCode: number;
  output: string;
  skipped: boolean;
  /** Comando que o portão rodou; ausente em portões sintéticos (escopo, wiki). */
  cmd?: string;
}

export interface GateSpec {
  name: string;
  cmd: string;
  enabled?: boolean;
}

/**
 * SPEC-0014 R1: nenhum portão habilitado. `ValidationReport.passed` é `every(...)` e dá
 * verdadeiro para lista vazia — quem entrega (`commit`, report do run) consulta isto para
 * não tratar "nada rodou" como "tudo passou".
 */
export function noGates(gates: readonly GateSpec[]): boolean {
  return !gates.some((g) => g.enabled !== false);
}

export class ValidationReport {
  readonly results: GateResult[];

  constructor(results: GateResult[]) {
    this.results = results;
  }

  get passed(): boolean {
    return this.results.every((r) => r.passed || r.skipped);
  }

  get firstFailure(): GateResult | undefined {
    return this.results.find((r) => !r.passed && !r.skipped);
  }

  /**
   * O que falhou, curto, para o evento `validation` (o card da etapa no observatório): o portão e até
   * 3 linhas com cara de falha da saída (senão as 3 últimas), no máximo `max` chars. A redação
   * central do EventLog vale para ele como para qualquer campo.
   */
  failureExcerpt(max = 300): { gate: string; excerpt: string } | undefined {
    return failureExcerptOf(this.results, max);
  }

  feedback(): string {
    const f = this.firstFailure;
    if (!f) return "all gates passed";
    const cmd = f.cmd ? `Command: ${f.cmd}\n` : "";
    return `Gate '${f.name}' failed (exit=${f.exitCode}).\n${cmd}Fix the root cause, not the symptom (only the first failing gate is shown).\n\nOutput:\n${f.output}`;
  }

  summary(): string {
    return this.results
      .map((r) => `${r.name}=${r.skipped ? "skip" : r.passed ? "ok" : "FALHOU"}`)
      .join(" | ");
  }
}

export async function runGates(
  gates: GateSpec[],
  cwd: string,
  // `ops` (SPEC-0004 §4, ADR-0009): com backend ssh/container os portões rodam
  // onde o código foi editado. Ausente → `runShell` local em `cwd` (comportamento antigo).
  // `setup` (ADR-0038): instalação das dependências pelo harness, antes do primeiro portão;
  // falhou → o relatório é só o portão `setup` reprovado, sem rodar os outros.
  opts: {
    timeout?: number;
    stopOnFirstFailure?: boolean;
    ops?: Pick<Operations, "run">;
    setup?: { ensure(): Promise<SetupOutcome> };
  } = {},
): Promise<ValidationReport> {
  const timeout = opts.timeout ?? 300;
  const stopOnFirstFailure = opts.stopOnFirstFailure ?? true;
  if (opts.setup && gates.some((g) => g.enabled !== false)) {
    const o = await opts.setup.ensure();
    if (o.status === "failed") return new ValidationReport([o.result]);
  }
  const results: GateResult[] = [];
  for (const gate of gates) {
    if (gate.enabled === false) {
      results.push({
        name: gate.name,
        passed: true,
        exitCode: 0,
        output: "",
        skipped: true,
        cmd: gate.cmd,
      });
      continue;
    }
    const r = opts.ops
      ? await opts.ops.run(gate.cmd, timeout)
      : await runShell(gate.cmd, cwd, timeout);
    if (r.timedOut) {
      results.push({
        name: gate.name,
        passed: false,
        exitCode: -1,
        output: `timeout de ${timeout}s`,
        skipped: false,
        cmd: gate.cmd,
      });
    } else {
      const out = condenseOutput(r.stdout + r.stderr);
      results.push({
        name: gate.name,
        passed: r.exitCode === 0,
        exitCode: r.exitCode,
        output: out,
        skipped: false,
        cmd: gate.cmd,
      });
    }
    const last = results[results.length - 1]!;
    if (stopOnFirstFailure && !last.passed) break;
  }
  return new ValidationReport(results);
}

/**
 * O trecho da primeira falha (o `failureExcerpt` do relatório), só a partir dos resultados: serve a
 * qualquer relatório com `results`, inclusive os falsos dos testes.
 */
export function failureExcerptOf(
  results: readonly GateResult[] | undefined,
  max = 300,
): { gate: string; excerpt: string } | undefined {
  const f = (results ?? []).find((r) => !r.passed && !r.skipped);
  if (!f) return undefined;
  const lines = String(f.output ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && l !== FAIL_HEADER.trim() && !l.startsWith("…[truncado]"));
  const failing = lines.filter((l) => FAILURE_LINE.test(l));
  const picked = (failing.length ? failing : lines).slice(-3).join("\n");
  const excerpt = picked.length > max ? `${picked.slice(0, max - 1)}…` : picked;
  return { gate: f.name, excerpt };
}

/** Campos extras do evento `validation`: a primeira falha, quando houve (ver `failureExcerptOf`). */
export function validationFailureFields(report: Pick<ValidationReport, "results">): {
  firstFailure?: { gate: string; excerpt: string };
} {
  const f = failureExcerptOf(report.results);
  return f ? { firstFailure: f } : {};
}

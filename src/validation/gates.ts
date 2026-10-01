// paridade: reference/harness/validation/gates.py
// Portões determinísticos. Custam ~0 e rodam ANTES de qualquer revisão por LLM.
import { type Operations, runShell } from "../operations/local.ts";

const MAX_OUTPUT = 6_000;

export interface GateResult {
  name: string;
  passed: boolean;
  exitCode: number;
  output: string;
  skipped: boolean;
}

export interface GateSpec {
  name: string;
  cmd: string;
  enabled?: boolean;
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

  feedback(): string {
    const f = this.firstFailure;
    if (!f) return "todas as validações passaram";
    return `O portão '${f.name}' falhou (exit=${f.exitCode}).\nComando: corrija a causa raiz, não o sintoma.\n\n${f.output}`;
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
  opts: { timeout?: number; stopOnFirstFailure?: boolean; ops?: Pick<Operations, "run"> } = {},
): Promise<ValidationReport> {
  const timeout = opts.timeout ?? 300;
  const stopOnFirstFailure = opts.stopOnFirstFailure ?? true;
  const results: GateResult[] = [];
  for (const gate of gates) {
    if (gate.enabled === false) {
      results.push({ name: gate.name, passed: true, exitCode: 0, output: "", skipped: true });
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
      });
    } else {
      const out = (r.stdout + r.stderr).slice(0, MAX_OUTPUT).trim();
      results.push({
        name: gate.name,
        passed: r.exitCode === 0,
        exitCode: r.exitCode,
        output: out,
        skipped: false,
      });
    }
    const last = results[results.length - 1]!;
    if (stopOnFirstFailure && !last.passed) break;
  }
  return new ValidationReport(results);
}

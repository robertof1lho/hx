// SPEC-0013 Q11.4/Q11.6 e §8: resumo da suíte.
import type { Attempt } from "./types.ts";

/** Classes que medem a infraestrutura, não o harness: fora do denominador (Q11.4). */
export const EXCLUDED_CLASSES = new Set(["provider", "config"]);

export function isExcluded(a: Attempt): boolean {
  return a.failureClass !== null && EXCLUDED_CLASSES.has(a.failureClass);
}

export interface Rate {
  calls: number;
  count: number;
  rate: number;
}

export interface CaseSummary {
  case: string;
  attempts: number;
  excluded: number;
  valid: number;
  passes: number;
  /** Fração de tentativas válidas que passaram (estimador de pass@1). */
  pass1: number;
  /** Todas as tentativas válidas passaram (pass^k). */
  passK: boolean;
  /** Passes sem `failureClass` (o agente também terminou limpo, não só o oráculo passou). */
  cleanPasses: number;
  /** Q59/M2: tentativas em que o revisor aprovou e o oráculo reprovou. */
  falseApprovals: number;
  usdMean: number;
  /** Tokens totais médios por tentativa válida (o USD não discrimina no proxy por assinatura). */
  tokensMean: number;
  wallMean: number;
}

/** Métrica de custo: USD quando o proxy cobra; tokens quando o USD equivalente é 0. */
export type CostMetric = "usd" | "tokens";

export interface SuiteSummary {
  attempts: number;
  excluded: { provider: number; config: number; total: number };
  valid: number;
  /** Excluídas > 1/3 das tentativas: comparação inválida (§8.4). */
  invalid: boolean;
  pass1: number;
  /** Tarefas resolvidas esperadas = soma do pass@1 por caso. */
  expectedSolved: number;
  passK: number;
  /** Tentativas válidas em que o oráculo passou. */
  passes: number;
  cleanPasses: number;
  /** Q59/M2: tentativas válidas com revisor APPROVED e oráculo reprovado (deveria ser 0). */
  falseApprovals: number;
  usdTotal: number;
  usdPerResolved: number | null;
  costMetric: CostMetric;
  /** Tokens totais (entrada + saída, com cache) das tentativas válidas. */
  tokensTotal: number;
  tokensMean: number;
  tokensPerResolved: number | null;
  tokensUncached: number;
  cacheHitRate: number | null;
  iterationsMean: number;
  wallMean: number;
  failureClasses: Record<string, number>;
  editFileError: Rate;
  runCommandBlocked: Rate;
  cases: CaseSummary[];
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

function rate(attempts: Attempt[], tool: string, key: "erro" | "bloqueado"): Rate {
  let calls = 0;
  let count = 0;
  for (const a of attempts) {
    const s = a.tools[tool];
    if (!s) continue;
    calls += s.calls;
    count += s[key];
  }
  return { calls, count, rate: calls ? count / calls : 0 };
}

export function summarize(attempts: Attempt[]): SuiteSummary {
  const ids = [...new Set(attempts.map((a) => a.case))];
  const valid = attempts.filter((a) => !isExcluded(a));
  const cases: CaseSummary[] = ids.map((id) => {
    const all = attempts.filter((a) => a.case === id);
    const v = all.filter((a) => !isExcluded(a));
    const passes = v.filter((a) => a.pass).length;
    return {
      case: id,
      attempts: all.length,
      excluded: all.length - v.length,
      valid: v.length,
      passes,
      pass1: v.length ? passes / v.length : 0,
      passK: v.length > 0 && passes === v.length,
      cleanPasses: v.filter((a) => a.pass && a.failureClass === null).length,
      falseApprovals: v.filter((a) => a.falseApproval === true).length,
      usdMean: mean(v.map((a) => a.usdEquivalent)),
      tokensMean: mean(v.map((a) => a.tokens)),
      wallMean: mean(v.map((a) => a.wall_s)),
    };
  });
  const failureClasses: Record<string, number> = {};
  for (const a of attempts) {
    if (a.failureClass) failureClasses[a.failureClass] = (failureClasses[a.failureClass] ?? 0) + 1;
  }
  const provider = attempts.filter((a) => a.failureClass === "provider").length;
  const config = attempts.filter((a) => a.failureClass === "config").length;
  const usdTotal = valid.reduce((s, a) => s + a.usdEquivalent, 0);
  const resolved = valid.filter((a) => a.pass).length;
  const tokensTotal = valid.reduce((s, a) => s + a.tokens, 0);
  const input = valid.reduce((s, a) => s + a.inputTokens, 0);
  const cached = valid.reduce((s, a) => s + a.tokensCached, 0);
  const expectedSolved = cases.reduce((s, c) => s + c.pass1, 0);
  return {
    attempts: attempts.length,
    excluded: { provider, config, total: provider + config },
    valid: valid.length,
    invalid: attempts.length > 0 && (provider + config) * 3 > attempts.length,
    pass1: cases.length ? expectedSolved / cases.length : 0,
    expectedSolved,
    passK: cases.filter((c) => c.passK).length,
    passes: resolved,
    cleanPasses: valid.filter((a) => a.pass && a.failureClass === null).length,
    falseApprovals: valid.filter((a) => a.falseApproval === true).length,
    usdTotal: Math.round(usdTotal * 1e6) / 1e6,
    usdPerResolved: resolved ? Math.round((usdTotal / resolved) * 1e6) / 1e6 : null,
    costMetric: usdTotal > 0 ? "usd" : "tokens",
    tokensTotal,
    tokensMean: mean(valid.map((a) => a.tokens)),
    tokensPerResolved: resolved ? Math.round(tokensTotal / resolved) : null,
    tokensUncached: input - cached,
    cacheHitRate: input ? cached / input : null,
    iterationsMean: mean(valid.map((a) => a.iterations)),
    wallMean: mean(valid.map((a) => a.wall_s)),
    failureClasses,
    editFileError: rate(valid, "edit_file", "erro"),
    runCommandBlocked: rate(valid, "run_command", "bloqueado"),
    cases,
  };
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

export function formatSummary(s: SuiteSummary): string {
  const lines = [
    `tentativas: ${s.attempts} (válidas ${s.valid}; excluídas ${s.excluded.total}: provider ${s.excluded.provider}, config ${s.excluded.config})${s.invalid ? "  ⚠ comparação inválida (> 1/3 excluídas)" : ""}`,
    `pass@1: ${pct(s.pass1)} (${s.expectedSolved.toFixed(2)} de ${s.cases.length} tarefas)  pass^k: ${s.passK}/${s.cases.length}`,
    s.costMetric === "usd"
      ? `custo: USD ${s.usdTotal.toFixed(4)}; por tarefa resolvida ${s.usdPerResolved === null ? "—" : s.usdPerResolved.toFixed(4)}`
      : `custo (tokens): ${Math.round(s.tokensMean)} por tentativa; por tarefa resolvida ${s.tokensPerResolved ?? "—"} (USD equivalente é 0)`,
    `passes limpos: ${s.cleanPasses}/${s.passes} (o resto passou o oráculo com failureClass de agente)`,
    `aprovações falsas (revisor APPROVED, oráculo reprovou; M2): ${s.falseApprovals}`,
    `tokens totais: ${s.tokensTotal} (não cacheados ${s.tokensUncached}); cacheHitRate ${s.cacheHitRate === null ? "—" : pct(s.cacheHitRate)}`,
    `iterações (média): ${s.iterationsMean.toFixed(1)}; wall_s (média): ${s.wallMean.toFixed(1)}`,
    `edit_file ERRO: ${s.editFileError.count}/${s.editFileError.calls} (${pct(s.editFileError.rate)})`,
    `run_command BLOQUEADO: ${s.runCommandBlocked.count}/${s.runCommandBlocked.calls} (${pct(s.runCommandBlocked.rate)})`,
    `failureClass: ${JSON.stringify(s.failureClasses)}`,
  ];
  for (const c of s.cases) {
    lines.push(
      `  ${c.case}: ${c.passes}/${c.valid} pass${c.excluded ? ` (+${c.excluded} excluídas)` : ""}${c.falseApprovals ? `; ${c.falseApprovals} aprovação(ões) falsa(s)` : ""}; USD médio ${c.usdMean.toFixed(4)}; tokens médios ${Math.round(c.tokensMean)}; wall_s médio ${c.wallMean.toFixed(1)}`,
    );
  }
  return lines.join("\n");
}

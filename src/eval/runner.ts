// SPEC-0013 Q11: roda cada caso k vezes, cada tentativa numa cópia descartável.
import { oracleFailures, runOracle } from "./oracle.ts";
import type { AgentRunner, Attempt, Suite, Workspaces } from "./types.ts";

export interface RunSuiteOpts {
  suite: Suite;
  repeat: number;
  runAgent: AgentRunner;
  workspaces: Workspaces;
  now?: () => Date;
  onAttempt?: (a: Attempt) => void;
}

export async function runSuite(o: RunSuiteOpts): Promise<Attempt[]> {
  const now = o.now ?? (() => new Date());
  const out: Attempt[] = [];
  for (const c of o.suite.cases) {
    for (let k = 1; k <= o.repeat; k++) {
      const dir = await o.workspaces.prepare(c);
      try {
        const t0 = performance.now();
        const r = await o.runAgent(c.task, dir, { ui: c.ui });
        const wall = (performance.now() - t0) / 1000;
        // veredito: só o oráculo (Q11.3)
        const v = await runOracle(c.checkPath, dir);
        const a: Attempt = {
          suite: o.suite.name,
          case: c.id,
          attempt: k,
          ts: now().toISOString(),
          ...r,
          pass: v.exit === 0,
          oracleExit: v.exit,
          ...(v.exit === 0 ? {} : { oracleFailures: oracleFailures(v.output) }),
          wall_s: Math.round(wall * 100) / 100,
        };
        out.push(a);
        o.onAttempt?.(a);
      } finally {
        await o.workspaces.dispose(dir);
      }
    }
  }
  return out;
}

/** Q11.2: roda cada oráculo no repo inicial, sem agente. */
export async function checkOracles(
  suite: Suite,
  workspaces: Workspaces,
): Promise<{ id: string; exit: number; output: string }[]> {
  const out: { id: string; exit: number; output: string }[] = [];
  for (const c of suite.cases) {
    const dir = await workspaces.prepare(c);
    try {
      const v = await runOracle(c.checkPath, dir);
      out.push({ id: c.id, ...v });
    } finally {
      await workspaces.dispose(dir);
    }
  }
  return out;
}

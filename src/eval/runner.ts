// SPEC-0013 Q11: roda cada caso k vezes, cada tentativa numa cópia descartável.
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../config/index.ts";
import { oracleFailures, runOracle } from "./oracle.ts";
import type { AgentRunner, Attempt, EvalCase, Suite, Workspaces } from "./types.ts";
import { applyReferenceDir } from "./workspace.ts";

export interface RunSuiteOpts {
  suite: Suite;
  repeat: number;
  runAgent: AgentRunner;
  workspaces: Workspaces;
  now?: () => Date;
  onAttempt?: (a: Attempt) => void;
  /**
   * Q59: antes de descartar a sala, guarda `<archiveDir>/<runId>/` com o diretório do run
   * (events.jsonl com a revisão), o diff final contra o sha do caso e a saída do oráculo.
   * Sem isso a sala sumia com o run e não dava para ler o que o revisor viu.
   */
  archiveDir?: string;
  /** Campos somados a cada tentativa (o eval por skill marca skill, braço e modelo). */
  extra?: Partial<Attempt>;
}

async function diffFrom(dir: string, sha: string): Promise<string> {
  // `add -N`: arquivo novo do agente entra no diff sem mudar o índice de verdade
  await Bun.spawn(["git", "add", "-N", "."], {
    cwd: dir,
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  }).exited;
  const p = Bun.spawn(["git", "diff", sha, "--", ".", ":!node_modules"], {
    cwd: dir,
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const [out] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  return out;
}

async function archiveAttempt(
  archiveDir: string,
  c: EvalCase,
  dir: string,
  a: Attempt,
  oracleOutput: string,
): Promise<void> {
  const dest = join(archiveDir, a.runId ?? `${c.id}-${a.attempt}`);
  mkdirSync(dest, { recursive: true });
  const runDir = a.runId ? join(dir, ".ai", "runs", a.runId) : "";
  if (runDir && existsSync(runDir)) cpSync(runDir, join(dest, "run"), { recursive: true });
  writeFileSync(join(dest, "diff.patch"), await diffFrom(dir, c.sha), "utf8");
  writeFileSync(join(dest, "oracle.txt"), `${oracleOutput}\n`, "utf8");
  if (a.stderrTail) writeFileSync(join(dest, "hx-stderr.txt"), `${a.stderrTail}\n`, "utf8");
}

/**
 * Q61: `reference/` e os testes ocultos ficam em `evals/`, fora da sala; só o jail (que não monta
 * `evals/`) impede o agente de lê-los por caminho absoluto. Caso com solução escondida não roda
 * numa sala cujo backend efetivo é `local`. O jail já falha fechado sem o ai-jail (Q31).
 */
async function assertHiddenSafe(c: EvalCase, dir: string): Promise<void> {
  if (!c.referenceDir) return;
  const cfg = await loadConfig(dir);
  if (cfg.operations.backend === "local")
    throw new Error(
      `caso ${c.id}: a solução de referência e os testes ocultos ficam legíveis com backend = "local" (sem jail); rode com o jail`,
    );
}

export async function runSuite(o: RunSuiteOpts): Promise<Attempt[]> {
  const now = o.now ?? (() => new Date());
  const out: Attempt[] = [];
  for (const c of o.suite.cases) {
    for (let k = 1; k <= o.repeat; k++) {
      const dir = await o.workspaces.prepare(c);
      try {
        await assertHiddenSafe(c, dir);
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
          falseApproval: r.reviewApproved === true && v.exit !== 0,
          wall_s: Math.round(wall * 100) / 100,
          ...(o.extra ?? {}),
        };
        if (o.archiveDir) await archiveAttempt(o.archiveDir, c, dir, a, v.output);
        out.push(a);
        o.onAttempt?.(a);
      } finally {
        await o.workspaces.dispose(dir);
      }
    }
  }
  return out;
}

export interface OracleCheck {
  id: string;
  exit: number;
  output: string;
  /** Q59: exit do oráculo com `reference/` aplicada (só em caso que a tem). */
  reference?: { exit: number; output: string };
}

/**
 * Q11.2: roda cada oráculo no repo inicial, sem agente. Q59: caso com `reference/` roda de novo
 * com a solução de referência por cima, que precisa passar.
 */
export async function checkOracles(
  suite: Suite,
  workspaces: Workspaces,
  applyReference: (c: EvalCase, dir: string) => void | Promise<void> = applyReferenceDir,
): Promise<OracleCheck[]> {
  const out: OracleCheck[] = [];
  for (const c of suite.cases) {
    const dir = await workspaces.prepare(c);
    let r: OracleCheck;
    try {
      r = { id: c.id, ...(await runOracle(c.checkPath, dir)) };
    } finally {
      await workspaces.dispose(dir);
    }
    if (c.referenceDir) {
      const ref = await workspaces.prepare(c);
      try {
        await applyReference(c, ref);
        r.reference = await runOracle(c.checkPath, ref);
      } finally {
        await workspaces.dispose(ref);
      }
    }
    out.push(r);
  }
  return out;
}

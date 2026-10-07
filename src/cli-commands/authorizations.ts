// SPEC-0013 Q55: auditoria só-leitura das autorizações do modo auto.
//   hx authorizations [--run <id>] [--json]  — da mais nova à mais antiga, todos os runs
// Com o hx numa VM: `ssh <vm> hx authorizations --json --root <projeto>` (ADR-0024).
import type { Config } from "../config/index.ts";
import { listAuthorizations } from "../permissions/auto.ts";
import { assertRunId } from "../workflows/runner.ts";

export function authorizationsCommand(args: string[], cfg: Config): number {
  const i = args.indexOf("--run");
  const run = i >= 0 ? args[i + 1] : undefined;
  if (i >= 0) {
    try {
      assertRunId(run ?? "");
    } catch (e) {
      console.error((e as Error).message);
      return 2;
    }
  }
  const grants = listAuthorizations(cfg.runsDir, run);
  if (args.includes("--json")) {
    console.log(JSON.stringify(grants));
    return 0;
  }
  if (grants.length === 0) {
    console.log("nenhuma autorização registrada");
    return 0;
  }
  for (const g of grants) {
    console.log(`${g.at}  ${g.runId} ${g.id}  ${g.by} → ${g.agent}: ${g.pattern}`);
    console.log(`  motivo: ${g.reason}`);
  }
  return 0;
}

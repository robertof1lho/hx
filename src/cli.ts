// CLI: os mesmos dados do observatório no terminal.
// `bun src/cli.ts runs <raizDoProjeto>`
import { listRuns } from "./sources/runs.ts";

function formatUsd(n: number): string {
  return n.toFixed(4);
}

function runRunsCommand(projectRoot: string): void {
  const runs = listRuns(projectRoot);
  for (const run of runs) {
    console.log(`${run.runId}\t${run.outcome}\t$${formatUsd(run.usdEquivalent)}\t${run.tokens}tok\t${run.task}`);
  }
}

function main(argv: string[]): void {
  const [command, root] = argv;
  if (command === "runs" && typeof root === "string") {
    runRunsCommand(root);
    return;
  }
  console.error("uso: bun src/cli.ts runs <raizDoProjeto>");
  process.exitCode = 1;
}

main(process.argv.slice(2));

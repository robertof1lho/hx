// CLI: os mesmos dados do observatório no terminal.
// `bun src/cli.ts runs <raizDoProjeto>` · `bun src/cli.ts tui [observatorio.toml]`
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

async function main(argv: string[]): Promise<void> {
  const [command, arg] = argv;
  if (command === "runs" && typeof arg === "string") {
    runRunsCommand(arg);
    return;
  }
  if (command === "tui") {
    // A TUI agora é o binário Go em tui/ (Bubble Tea); a versão em Ink saiu.
    console.error("a TUI é o binário Go: rode `bun run tui` (compila tui/ e abre a TUI)");
    process.exitCode = 2;
    return;
  }
  console.error("uso: bun src/cli.ts runs <raizDoProjeto> | bun src/cli.ts tui [observatorio.toml]");
  process.exitCode = 1;
}

await main(process.argv.slice(2));

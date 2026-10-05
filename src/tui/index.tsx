// Ponto de entrada da TUI: `bun src/cli.ts tui [observatorio.toml]`.
import { render } from "ink";
import { App } from "./App.tsx";

export const DEFAULT_CONFIG_PATH = "observatorio.toml";

export async function runTui(configPath: string = DEFAULT_CONFIG_PATH): Promise<void> {
  const interactive = process.stdin.isTTY === true;
  const instance = render(<App configPath={configPath} />, { exitOnCtrlC: interactive });
  if (!interactive) {
    // Sem terminal (pipe): o Ink não tem modo cru; só `q` encerra.
    process.stdin.on("data", (chunk: Buffer) => {
      if (chunk.toString("utf8").includes("q")) instance.unmount();
    });
  }
  await instance.waitUntilExit();
  process.stdin.pause();
}

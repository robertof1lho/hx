// Ponto de montagem da TUI interativa: renderiza o ControlCenter em tela cheia.
// O REPL simples da Fase 4 (`App`, paridade reference/harness/tui/app.py) foi
// removido no débito #9 — não era montado desde o ControlCenter; o código fica no
// histórico do git. Steering com a sessão ocupada existia só nele (ver ROADMAP).
import { render } from "ink";
import type { Orchestrator } from "../orchestrator/machine.ts";
import { ControlCenter } from "./control-center.tsx";
import type { MountApp } from "./run.ts";
import { installTerminalRestore } from "./terminal.ts";

export const mountApp: MountApp = async (orch: Orchestrator, seed: string | undefined) => {
  const fullscreen = process.stdout.isTTY === true;
  if (fullscreen) process.stdout.write("\u001B[?1049h\u001B[2J\u001B[H");
  // Morte anormal (sinal, exceção não tratada) não deixa o terminal em SGR/alt-screen (#8).
  const uninstallRestore = fullscreen
    ? installTerminalRestore((s) => process.stdout.write(s), process)
    : () => {};
  try {
    const { waitUntilExit } = render(
      <ControlCenter cfg={orch.cfg} orch={orch} seed={seed} onExit={() => {}} />,
      { exitOnCtrlC: false },
    );
    await waitUntilExit();
    return 0;
  } finally {
    uninstallRestore();
    if (fullscreen) process.stdout.write("\u001B[?1049l");
  }
};

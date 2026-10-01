// Operations falso que captura os comandos — prova que um caminho de execução
// passa pelo backend configurado (ADR-0009), não por subprocess local.
import type { Operations, RunResult } from "../src/operations/local.ts";

export type FakeOps = Operations & { cmds: string[] };

export function fakeOps(reply: (cmd: string) => Partial<RunResult> = () => ({})): FakeOps {
  const cmds: string[] = [];
  return {
    cmds,
    root: "/remoto",
    readText: () => "",
    writeText: () => {},
    exists: () => false,
    isDir: () => false,
    listEntries: () => [],
    run: async (cmd: string) => {
      cmds.push(cmd);
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, ...reply(cmd) };
    },
  };
}

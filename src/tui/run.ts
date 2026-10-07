// paridade: reference/harness/tui/app.py::run_tui
import type { Config } from "../config/index.ts";
import { Orchestrator } from "../orchestrator/machine.ts";

export type MountApp = (orch: Orchestrator, seed: string | undefined) => Promise<number>;

const MISSING_MODULE = /Cannot find (module|package)|ERR_MODULE_NOT_FOUND|Could not resolve/i;

export async function runTui(
  cfg: Config,
  seed?: string,
  load: () => Promise<{ mountApp: MountApp }> = () => import("./app.tsx"),
): Promise<number> {
  const orch = await Orchestrator.create(cfg, { echo: false });
  let mod: { mountApp: MountApp };
  try {
    mod = await load();
  } catch (e) {
    if (e instanceof Error && MISSING_MODULE.test(e.message)) {
      process.stderr.write("hx interativo precisa de react + ink — rode: bun add react ink\n");
      return 1;
    }
    throw e;
  }
  return mod.mountApp(orch, seed);
}

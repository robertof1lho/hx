// Imita um servidor MCP que lança o run e morre logo depois (sessão reiniciada): imprime o
// resultado do start e sai. Uso: bun start-and-exit.ts <project_dir>
import { join } from "node:path";
import { RunControl } from "../../../src/mcp/control.ts";

const FAKE = join(import.meta.dir, "fake-run.ts");
const ctl = new RunControl({
  command: (s) => ["setsid", process.execPath, FAKE, "--run-id", s.runId, s.task],
});
const r = await ctl.start({ project_dir: process.argv[2] ?? "", task: "sobrevive" });
console.log(JSON.stringify(r));
process.exit(0);

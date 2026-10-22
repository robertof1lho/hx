// SPEC-0013 Q48.3/Q48.4: processo descartável que entra num scope real do systemd --user
// (o processo do `bun test` não pode: o teto valeria para a suíte inteira) e roda uma
// ferramenta pelo `LocalOperations`, como o hx faz. Imprime o resultado em JSON na última linha.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { govern, ownCgroup, resourcesFromToml } from "../../../src/kernel/resources.ts";
import { LocalOperations } from "../../../src/operations/local.ts";

const mode = process.argv[2];
const cfg = resourcesFromToml({
  max_memory_mb: mode === "oom" ? 160 : 512,
  cpu_quota_pct: 100,
  max_tasks: 256,
  allow_parallel: true,
});
const governed = govern(cfg, "fixture", process.cwd(), { env: {} });
if (!governed.ok) throw new Error(governed.message);
const { guard } = governed;
const ops = new LocalOperations(process.cwd());

if (mode === "caps") {
  const r = await ops.run("cat /proc/self/cgroup", 10);
  const toolCgroup = r.stdout.trim().replace(/^0::/, "");
  const dir = join("/sys/fs/cgroup", ownCgroup() ?? "");
  const f = (name: string) => readFileSync(join(dir, name), "utf8").trim();
  console.log(
    JSON.stringify({
      cgroup: guard.report.cgroup,
      toolCgroup,
      memoryMax: f("memory.max"),
      memoryHigh: f("memory.high"),
      swapMax: f("memory.swap.max"),
      cpuMax: f("cpu.max"),
      pidsMax: f("pids.max"),
    }),
  );
} else {
  // Filho que aloca até 1 GB num teto de 160 MB: o OOM do cgroup mata o filho, não o hx.
  const alloc = `${JSON.stringify(process.execPath)} -e 'const a=[]; for (let i=0;i<128;i++) a.push(Buffer.alloc(8*1024*1024,1))'`;
  const r = await ops.run(alloc, 20);
  const childAdj = Number((await ops.run("cat /proc/self/oom_score_adj", 10)).stdout.trim());
  console.log(
    JSON.stringify({
      cgroup: guard.report.cgroup,
      exitCode: r.exitCode,
      oomKilled: guard.oomKilled(),
      childAdj,
      hxAdj: Number(readFileSync("/proc/self/oom_score_adj", "utf8").trim()),
    }),
  );
}

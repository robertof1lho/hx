// hx memory sessions [--json] · hx memory prune [--yes] — SPEC-0013 Q49.8/Q49.9.
// hx memory status · hx memory manutencao [--instalar] [--keep N] — ADR-0022 (src/memory/maintenance.ts).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Config, memoryActive } from "../config/index.ts";
import { type MemoryClient, MemoryHttpClient } from "../memory/client.ts";
import { SESSION_RECORDS_FILE, readSessionRecords } from "../memory/exporter.ts";
import {
  type Runner,
  checkConfig,
  memoryBin,
  memoryDataDir,
  postToolHooks,
  readUsage,
  runMaintenance,
  statusLines,
  timerUnits,
} from "../memory/maintenance.ts";

type Out = (line: string) => void;

const USAGE =
  "uso: hx memory sessions [--json] | hx memory prune [--yes] | hx memory status | hx memory manutencao [--instalar] [--keep N]";

/** O que `status` e `manutencao` precisam da máquina (injetado nos testes). */
export interface MemorySystem {
  env: Record<string, string | undefined>;
  homeDir: string;
  /** `$HX_HOME`. */
  hxHome: string;
  which: (bin: string) => string | null;
  run: Runner;
  /** Como chamar este hx, para a unit do timer. */
  hx: readonly string[];
  now?: Date;
}

function statusCommand(sys: MemorySystem, out: Out): number {
  const dataDir = memoryDataDir(sys.env, sys.homeDir);
  const configPath = join(dataDir, "config.toml");
  const lines = statusLines({
    dataDir,
    usage: readUsage(dataDir, (sys.now ?? new Date()).getTime()),
    checks: checkConfig(existsSync(configPath) ? readFileSync(configPath, "utf8") : null),
    postToolHooks: postToolHooks([
      join(sys.homeDir, ".claude", "settings.json"),
      join(sys.homeDir, ".claude-anthropic", "settings.json"),
    ]),
  });
  for (const l of lines) out(l);
  return 0;
}

async function maintenanceCommand(
  args: string[],
  sys: MemorySystem,
  out: Out,
  err: Out,
): Promise<number> {
  if (args.includes("--instalar")) {
    const dir = join(sys.homeDir, ".config", "systemd", "user");
    mkdirSync(dir, { recursive: true });
    const units = timerUnits(sys.hx);
    writeFileSync(join(dir, "hx-memoria.service"), units.service);
    writeFileSync(join(dir, "hx-memoria.timer"), units.timer);
    out(`✓ units escritas em ${dir} (hx-memoria.service, hx-memoria.timer)`);
    out(
      "  para ligar o timer diário: systemctl --user daemon-reload && systemctl --user enable --now hx-memoria.timer",
    );
    return 0;
  }
  const bin = memoryBin(sys.env, sys.which, sys.homeDir);
  if (bin === null) {
    err(
      "hx memory manutencao: ai-memory não encontrado (PATH, $AI_MEMORY_BIN ou ~/.local/bin/ai-memory/ai-memory)",
    );
    return 1;
  }
  const i = args.indexOf("--keep");
  const keep = i >= 0 ? Number(args[i + 1]) : undefined;
  if (keep !== undefined && (!Number.isInteger(keep) || keep < 1)) {
    err("hx memory manutencao: --keep espera um inteiro ≥ 1");
    return 2;
  }
  const r = await runMaintenance({
    bin,
    dataDir: memoryDataDir(sys.env, sys.homeDir),
    hxHome: sys.hxHome,
    run: sys.run,
    ...(sys.now ? { now: sys.now } : {}),
    ...(keep !== undefined ? { keep } : {}),
  });
  for (const l of r.lines) (r.ok ? out : err)(l);
  return r.ok ? 0 : 1;
}

/** A máquina de verdade. */
export function realMemorySystem(hxHome: string, hx: readonly string[]): MemorySystem {
  return {
    env: process.env,
    homeDir: homedir(),
    hxHome,
    which: (bin) => Bun.which(bin),
    hx,
    run: async (cmd) => {
      try {
        const p = Bun.spawn(cmd, {
          stdout: "pipe",
          stderr: "pipe",
          stdin: "ignore",
          windowsHide: true,
        });
        const [stdout, stderr, code] = await Promise.all([
          new Response(p.stdout).text(),
          new Response(p.stderr).text(),
          p.exited,
        ]);
        return { code, stdout, stderr };
      } catch (e) {
        return { code: 127, stdout: "", stderr: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}

/** Listas do `memory_forget_sweep` que nomeiam o que sairia (ou saiu). */
const SWEEP_LISTS = ["expired", "evicted", "compacted", "merged"] as const;

function count(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

function describeSweep(result: Record<string, unknown>, out: Out): number {
  let total = 0;
  for (const key of SWEEP_LISTS) {
    const items = Array.isArray(result[key]) ? (result[key] as unknown[]) : [];
    total += items.length;
    for (const item of items)
      out(`  ${key}: ${typeof item === "string" ? item : JSON.stringify(item)}`);
  }
  const hard = count(result.hard_deleted);
  const observations = count(result.observations_prunable) || count(result.observations_pruned);
  if (hard) out(`  hard_deleted: ${hard}`);
  if (observations) out(`  observações brutas: ${observations}`);
  return total + hard + observations;
}

/**
 * `prune` é o ÚNICO caminho do hx que apaga memória, e só com consentimento explícito: sempre
 * mostra antes o que sairia (`dry_run`), e só apaga com `--yes` e algo a apagar. Sem `--yes`,
 * nada é apagado (requisito do operador de 2026-10-05).
 */
async function prune(rest: string[], cfg: Config, client: MemoryClient, out: Out): Promise<number> {
  const project = cfg.memory.project;
  const preview = await client.forgetSweep({ project, dryRun: true });
  out(`ai-memory (projeto ${project}): o que a varredura de retenção removeria:`);
  const total = describeSweep(preview, out);
  if (total === 0) {
    out("nada a remover.");
    return 0;
  }
  if (!rest.includes("--yes")) {
    out("nada foi apagado. Para confirmar a remoção acima: hx memory prune --yes");
    return 0;
  }
  const done = await client.forgetSweep({ project, dryRun: false });
  out("removido:");
  describeSweep(done, out);
  return 0;
}

function sessions(rest: string[], cfg: Config, out: Out): number {
  const records = readSessionRecords(join(cfg.runsDir, SESSION_RECORDS_FILE));
  if (rest.includes("--json")) {
    out(JSON.stringify(records, null, 2));
    return 0;
  }
  if (records.length === 0) {
    out("nenhuma sessão registrada (o registro nasce no fim de cada run com [memory] ativa).");
    return 0;
  }
  for (const r of records) {
    const cost = r.costUsd === null ? "?" : `$${r.costUsd}`;
    const handoff = r.handoff ? "handoff aceito" : "handoff aberto";
    out(`${r.endedAt ?? "?"}  ${r.runId}  ${r.outcome}  ${cost}  ${handoff}  ${r.title}`);
  }
  return 0;
}

export async function memoryCommand(
  rest: string[],
  cfg: Config,
  deps: { client?: MemoryClient; out?: Out; err?: Out; system?: MemorySystem } = {},
): Promise<number> {
  const out = deps.out ?? ((line) => console.log(line));
  const err = deps.err ?? ((line) => console.error(line));
  const [sub, ...args] = rest;
  if (sub === "sessions") return sessions(args, cfg, out);
  // status e manutencao não dependem de [memory] ligada: olham o ai-memory da máquina.
  if ((sub === "status" || sub === "manutencao") && !deps.system) {
    err(`hx memory ${sub}: sem acesso à máquina`);
    return 1;
  }
  if (sub === "status" && deps.system) return statusCommand(deps.system, out);
  if (sub === "manutencao" && deps.system) return maintenanceCommand(args, deps.system, out, err);
  if (sub !== "prune") {
    err(USAGE);
    return 2;
  }
  if (!memoryActive(cfg.memory)) {
    err("hx memory prune: exige [memory].enabled = true e [memory].project explícito");
    return 2;
  }
  const client =
    deps.client ??
    new MemoryHttpClient(cfg.memory.url, process.env[cfg.memory.tokenEnv] ?? "", fetch, {
      projectExplicit: true,
    });
  try {
    return await prune(args, cfg, client, out);
  } catch (e) {
    err(`hx memory prune: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

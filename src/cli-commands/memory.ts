// hx memory sessions [--json] · hx memory prune [--yes] — SPEC-0013 Q49.8/Q49.9.
import { join } from "node:path";
import { type Config, memoryActive } from "../config/index.ts";
import { type MemoryClient, MemoryHttpClient } from "../memory/client.ts";
import { SESSION_RECORDS_FILE, readSessionRecords } from "../memory/exporter.ts";

type Out = (line: string) => void;

const USAGE = "uso: hx memory sessions [--json] | hx memory prune [--yes]";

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
  deps: { client?: MemoryClient; out?: Out; err?: Out } = {},
): Promise<number> {
  const out = deps.out ?? ((line) => console.log(line));
  const err = deps.err ?? ((line) => console.error(line));
  const [sub, ...args] = rest;
  if (sub === "sessions") return sessions(args, cfg, out);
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

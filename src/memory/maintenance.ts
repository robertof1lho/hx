// decisão: ADR-0022 (ciclo de vida da memória do ai-memory)
// `hx memory status` e `hx memory manutencao`: o que o ADR-0022 decidiu, em qualquer máquina.
//   - status (só leitura): tamanho do banco e do WAL, observações por tipo, idade e projeto, e a
//     config conferida com o ADR (nada esfria nem some sozinho; sessão não se divide por worktree;
//     o hook PostToolUse do ai-memory no Claude Code, que grava a saída inteira de cada ferramenta).
//     O banco é aberto em modo somente leitura; o hx nunca escreve nele por fora (FTS e triggers).
//   - manutencao (não apaga nada): backup com rotação, relatório do que um sweep removeria
//     (`forget-sweep --dry-run`) e `compact --confirm` só com espaço recuperável acima do limite —
//     tudo pela CLI do ai-memory. Apagar histórico continua sendo só o `hx memory prune --yes`.
import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Pasta de dados do ai-memory: `$AI_MEMORY_DATA_DIR`, senão a padrão no Linux. */
export function memoryDataDir(env: Record<string, string | undefined>, home = homedir()): string {
  return env.AI_MEMORY_DATA_DIR || join(home, ".local", "share", "ai-memory");
}

/** O executável do ai-memory: `$AI_MEMORY_BIN`, o do PATH, senão o da instalação local. */
export function memoryBin(
  env: Record<string, string | undefined>,
  which: (bin: string) => string | null,
  home = homedir(),
): string | null {
  if (env.AI_MEMORY_BIN) return env.AI_MEMORY_BIN;
  const onPath = which("ai-memory");
  if (onPath) return onPath;
  const local = join(home, ".local", "bin", "ai-memory", "ai-memory");
  return existsSync(local) ? local : null;
}

export interface KindVolume {
  kind: string;
  count: number;
  bytes: number;
}

export interface MemoryUsage {
  dbBytes: number;
  walBytes: number;
  observations: number;
  observationBytes: number;
  byKind: KindVolume[];
  /** Observações por idade: < 7 dias, 7–30, > 30. */
  byAge: { recent: number; month: number; older: number };
  byProject: { name: string; count: number; bytes: number }[];
  pagesLatest: number;
  pagesAll: number;
  sessions: number;
  openHandoffs: number;
}

const fileSize = (path: string): number => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

/** Lê o banco do ai-memory em modo somente leitura. null = banco ausente. */
export function readUsage(dataDir: string, nowMs: number = Date.now()): MemoryUsage | null {
  const path = join(dataDir, "db", "memory.sqlite");
  if (!existsSync(path)) return null;
  const db = new Database(path, { readonly: true });
  try {
    const one = <T>(sql: string, ...params: number[]): T | null =>
      db.query(sql).get(...params) as T | null;
    const byKind = db
      .query(
        "select coalesce(kind, '?') as kind, count(*) as count, coalesce(sum(length(body)), 0) as bytes from observations group by kind order by bytes desc, count desc",
      )
      .all() as KindVolume[];
    // `created_at` em microssegundos desde 1970.
    const us = nowMs * 1000;
    const day = 86_400_000_000;
    const age = one<{ recent: number; month: number; older: number }>(
      "select sum(case when created_at >= ? then 1 else 0 end) as recent, sum(case when created_at < ? and created_at >= ? then 1 else 0 end) as month, sum(case when created_at < ? then 1 else 0 end) as older from observations",
      us - 7 * day,
      us - 7 * day,
      us - 30 * day,
      us - 30 * day,
    );
    const byProject = db
      .query(
        "select coalesce(p.name, '?') as name, count(*) as count, coalesce(sum(length(o.body)), 0) as bytes from observations o left join projects p on p.id = o.project_id group by o.project_id order by count desc limit 5",
      )
      .all() as { name: string; count: number; bytes: number }[];
    const count = (sql: string): number => one<{ n: number }>(sql)?.n ?? 0;
    return {
      dbBytes: fileSize(path),
      walBytes: fileSize(`${path}-wal`),
      observations: byKind.reduce((s, k) => s + k.count, 0),
      observationBytes: byKind.reduce((s, k) => s + k.bytes, 0),
      byKind,
      byAge: { recent: age?.recent ?? 0, month: age?.month ?? 0, older: age?.older ?? 0 },
      byProject,
      pagesLatest: count("select count(*) as n from pages where is_latest = 1"),
      pagesAll: count("select count(*) as n from pages"),
      sessions: count("select count(*) as n from sessions"),
      openHandoffs: count("select count(*) as n from handoffs where state = 'open'"),
    };
  } finally {
    db.close();
  }
}

export interface ConfigCheck {
  ok: boolean;
  text: string;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

/** A config do ai-memory contra o ADR-0022 (só as chaves de retenção e roteamento). */
export function checkConfig(configText: string | null): ConfigCheck[] {
  if (configText === null) return [{ ok: false, text: "config.toml do ai-memory não encontrado" }];
  let raw: Rec;
  try {
    raw = Bun.TOML.parse(configText) as Rec;
  } catch {
    return [{ ok: false, text: "config.toml do ai-memory não é TOML válido" }];
  }
  const decay = isRec(raw.decay) ? raw.decay : {};
  const routing = isRec(raw.routing) ? raw.routing : {};
  const num = (v: unknown): number | null => (typeof v === "number" ? v : null);
  const out: ConfigCheck[] = [];
  const retention = num(decay.observation_retention_days) ?? 0;
  out.push(
    retention === 0
      ? {
          ok: true,
          text: "observation_retention_days = 0: observação bruta só sai com hx memory prune --yes",
        }
      : {
          ok: false,
          text: `observation_retention_days = ${retention}: o servidor apaga observações sozinho (ADR-0022 pede 0)`,
        },
  );
  const cold = num(decay.cold_threshold) ?? 0.2;
  out.push(
    cold <= 0
      ? { ok: true, text: "cold_threshold = 0.0: nenhuma página esfria sozinha" }
      : {
          ok: false,
          text: `cold_threshold = ${cold}: o sweep agendado pode despejar páginas sem você pedir (ADR-0022 pede 0.0)`,
        },
  );
  const hard = num(decay.hard_delete_after_days) ?? 180;
  out.push(
    hard >= 36500
      ? { ok: true, text: "hard_delete_after_days ≥ 36500: tombstone não some sozinho" }
      : {
          ok: false,
          text: `hard_delete_after_days = ${hard}: o que esfriou some de vez nesse prazo (ADR-0022 pede 36500)`,
        },
  );
  const mid = typeof routing.mid_session === "string" ? routing.mid_session : "follow-cwd";
  out.push(
    mid === "sticky"
      ? {
          ok: true,
          text: 'routing.mid_session = "sticky": a sessão não se divide ao trocar de worktree',
        }
      : {
          ok: false,
          text: `routing.mid_session = "${mid}": a sessão se espalha pelos worktrees (ADR-0022 pede "sticky")`,
        },
  );
  return out;
}

/** Perfis do Claude Code com o hook PostToolUse do ai-memory (grava a saída de cada ferramenta). */
export function postToolHooks(settingsPaths: readonly string[]): string[] {
  const found: string[] = [];
  for (const path of settingsPaths) {
    let doc: unknown;
    try {
      doc = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      continue;
    }
    const groups =
      isRec(doc) && isRec(doc.hooks) && Array.isArray(doc.hooks.PostToolUse)
        ? doc.hooks.PostToolUse
        : [];
    const has = groups.some(
      (g) =>
        isRec(g) &&
        Array.isArray(g.hooks) &&
        g.hooks.some(
          (h) => isRec(h) && typeof h.command === "string" && h.command.includes("ai-memory"),
        ),
    );
    if (has) found.push(path);
  }
  return found;
}

const MB = 1024 * 1024;
const mb = (b: number): string => `${(b / MB).toFixed(1).replace(".", ",")} MB`;
const n = (v: number): string => v.toLocaleString("pt-BR");

/** As linhas do `hx memory status`. */
export function statusLines(input: {
  dataDir: string;
  usage: MemoryUsage | null;
  checks: ConfigCheck[];
  postToolHooks: string[];
}): string[] {
  const { usage: u } = input;
  const lines = [`ai-memory: ${input.dataDir}`];
  if (u === null) {
    lines.push("  banco não encontrado (db/memory.sqlite)");
  } else {
    lines.push(`  banco: ${mb(u.dbBytes)} + WAL ${mb(u.walBytes)}`);
    lines.push(
      `  observações: ${n(u.observations)} (${mb(u.observationBytes)}) · páginas: ${n(u.pagesLatest)} (${n(u.pagesAll)} versões) · sessões: ${n(u.sessions)} · handoffs abertos: ${n(u.openHandoffs)}`,
    );
    const total = Math.max(u.observationBytes, 1);
    const kinds = u.byKind
      .slice(0, 4)
      .map(
        (k) => `${k.kind} ${n(k.count)} (${mb(k.bytes)}, ${Math.round((k.bytes / total) * 100)}%)`,
      );
    lines.push(`  por tipo: ${kinds.join(" · ")}`);
    lines.push(
      `  por idade: < 7 dias ${n(u.byAge.recent)} · 7–30 dias ${n(u.byAge.month)} · > 30 dias ${n(u.byAge.older)}`,
    );
    lines.push(
      `  por projeto: ${u.byProject.map((p) => `${p.name} ${n(p.count)} (${mb(p.bytes)})`).join(" · ")}`,
    );
  }
  lines.push("config (ADR-0022):");
  for (const c of input.checks) lines.push(`  ${c.ok ? "✓" : "✗"} ${c.text}`);
  if (input.postToolHooks.length === 0) {
    lines.push("  ✓ sem hook PostToolUse do ai-memory no Claude Code");
  } else {
    for (const p of input.postToolHooks)
      lines.push(
        `  ✗ hook PostToolUse do ai-memory em ${p}: grava a saída inteira de cada ferramenta (o grosso do volume); tire o grupo PostToolUse que chama ai-memory (o PreToolUse fica)`,
      );
  }
  return lines;
}

// ---------- manutenção ----------

export type Runner = (cmd: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

export interface MaintenanceOpts {
  bin: string;
  dataDir: string;
  /** `$HX_HOME`: backups em `memory/backups/`, relatórios em `memory/relatorios/`. */
  hxHome: string;
  run: Runner;
  now?: Date;
  /** Backups mantidos (os mais novos). */
  keep?: number;
  /** `compact` só com mais espaço recuperável que isto (MB). */
  compactMinMb?: number;
}

export interface MaintenanceResult {
  ok: boolean;
  lines: string[];
}

const stamp = (d: Date): string =>
  d.toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");

/** `X.Y MiB reclaimable` da saída do `ai-memory status`; null sem a linha. */
export function reclaimableMb(statusOut: string): number | null {
  const m = /([\d.]+)\s*(KiB|MiB|GiB|B)\s+reclaimable/.exec(statusOut);
  if (!m?.[1]) return null;
  const v = Number(m[1]);
  const unit = m[2];
  return unit === "GiB" ? v * 1024 : unit === "MiB" ? v : unit === "KiB" ? v / 1024 : v / MB;
}

/** Backup (com rotação), relatório do sweep em dry-run e compact condicional. Nada é apagado. */
export async function runMaintenance(o: MaintenanceOpts): Promise<MaintenanceResult> {
  const now = o.now ?? new Date();
  const keep = Math.max(1, o.keep ?? 7);
  const base = ["--data-dir", o.dataDir];
  const lines: string[] = [];
  const backups = join(o.hxHome, "memory", "backups");
  const reports = join(o.hxHome, "memory", "relatorios");
  mkdirSync(backups, { recursive: true });
  mkdirSync(reports, { recursive: true });

  const target = join(backups, `ai-memory-${stamp(now)}.tar.gz`);
  const b = await o.run([o.bin, "backup", ...base, "--to", target]);
  if (b.code !== 0) {
    return {
      ok: false,
      lines: [`✗ backup falhou (nada mais foi feito): ${b.stderr.trim().slice(0, 300)}`],
    };
  }
  lines.push(`✓ backup em ${target}`);
  const old = readdirSync(backups)
    .filter((f) => /^ai-memory-\d{8}-\d{4}\.tar\.gz$/.test(f))
    .sort()
    .reverse()
    .slice(keep);
  for (const f of old) rmSync(join(backups, f), { force: true });
  if (old.length)
    lines.push(`  ${old.length} backup(s) antigo(s) removido(s) (ficam os ${keep} mais novos)`);

  const sweep = await o.run([o.bin, "forget-sweep", ...base, "--dry-run"]);
  const report = join(reports, `sweep-${stamp(now)}.txt`);
  writeFileSync(report, `${sweep.stdout}${sweep.stderr ? `\n[stderr]\n${sweep.stderr}` : ""}`);
  lines.push(
    sweep.code === 0
      ? `✓ relatório do que uma limpeza removeria (nada foi apagado): ${report}`
      : `⚠ forget-sweep --dry-run saiu com código ${sweep.code}: ${report}`,
  );

  const st = await o.run([o.bin, "status", ...base]);
  const free = reclaimableMb(`${st.stdout}\n${st.stderr}`);
  const limit = o.compactMinMb ?? 200;
  if (free === null)
    lines.push("⚠ não consegui ler o espaço recuperável no ai-memory status; compact pulado");
  else if (free < limit)
    lines.push(`✓ compact pulado: ${free.toFixed(1)} MB recuperáveis (< ${limit} MB)`);
  else {
    const c = await o.run([o.bin, "compact", ...base, "--confirm"]);
    lines.push(
      c.code === 0
        ? `✓ compact: ${free.toFixed(1)} MB devolvidos ao disco (não apaga nada)`
        : `⚠ compact saiu com código ${c.code}: ${c.stderr.trim().slice(0, 200)}`,
    );
  }
  return { ok: true, lines };
}

/** As units do timer diário (`hx memory manutencao --instalar`). */
export function timerUnits(hx: readonly string[]): { service: string; timer: string } {
  const quote = (s: string) =>
    /^[A-Za-z0-9_./:@%+=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
  return {
    service: [
      "# Manutenção diária da memória (ADR-0022): backup, relatório e compact; não apaga nada.",
      "[Unit]",
      "Description=hx: manutenção do ai-memory (backup, relatório, compact)",
      "",
      "[Service]",
      "Type=oneshot",
      `ExecStart=${[...hx, "memory", "manutencao"].map(quote).join(" ")}`,
      "Nice=10",
      "IOSchedulingClass=idle",
      "",
    ].join("\n"),
    timer: [
      "[Unit]",
      "Description=hx: manutenção diária do ai-memory",
      "",
      "[Timer]",
      "OnCalendar=daily",
      "RandomizedDelaySec=30m",
      "Persistent=true",
      "",
      "[Install]",
      "WantedBy=timers.target",
      "",
    ].join("\n"),
  };
}

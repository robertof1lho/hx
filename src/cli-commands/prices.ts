// hx prices update [--instalar] · hx prices status [--json] — ADR-0048: preços e janelas de
// contexto do catálogo público (LiteLLM) em `$HX_HOME/pricing.json`, atualizado por timer semanal.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Config, remapProfileModels } from "../config/index.ts";
import { DEFAULT_MAIN_MODEL, PRICE_CATALOG_DATE } from "../kernel/models.ts";
import {
  type FetchLike,
  PRICING_STALE_DAYS,
  type PricingCache,
  cacheAgeDays,
  pricingPath,
  readPricingCache,
  updatePricing,
} from "../pricing/cache.ts";
import { matchModel } from "../pricing/catalog.ts";
import { configuredModels, resolvePrice } from "../pricing/resolve.ts";
import { loadProfiles } from "../subagents/profiles.ts";

type Out = (line: string) => void;

const USAGE = "uso: hx prices update [--instalar] | hx prices status [--json]";

/** O que o comando precisa da máquina (injetado nos testes). */
export interface PricesSystem {
  /** `$HX_HOME`, onde fica `pricing.json`. */
  hxHome: string;
  homeDir: string;
  fetch: FetchLike;
  /** Como chamar este hx, para a unit do timer. */
  hx: readonly string[];
  now?: Date;
}

export function realPricesSystem(hxHome: string, hx: readonly string[]): PricesSystem {
  return { hxHome, homeDir: homedir(), fetch: (url, init) => fetch(url, init), hx };
}

/** Units do timer semanal (mesmo molde do timer da memória, ADR-0022). */
export function pricesTimerUnits(hx: readonly string[]): { service: string; timer: string } {
  const quote = (s: string) =>
    /^[A-Za-z0-9_./:@%+=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
  return {
    service: [
      "# Atualização semanal dos preços de modelo (ADR-0048): baixa o catálogo do LiteLLM.",
      "[Unit]",
      "Description=hx: atualiza os preços e janelas de contexto dos modelos",
      "Wants=network-online.target",
      "After=network-online.target",
      "",
      "[Service]",
      "Type=oneshot",
      `ExecStart=${[...hx, "prices", "update"].map(quote).join(" ")}`,
      "Nice=10",
      "",
    ].join("\n"),
    timer: [
      "[Unit]",
      "Description=hx: atualização semanal dos preços de modelo",
      "",
      "[Timer]",
      "OnCalendar=weekly",
      "RandomizedDelaySec=1h",
      "Persistent=true",
      "",
      "[Install]",
      "WantedBy=timers.target",
      "",
    ].join("\n"),
  };
}

/** Aviso do `hx doctor` sobre o cache; `null` = em dia. */
export function pricingCacheWarning(cache: PricingCache | null, now: Date): string | null {
  if (!cache)
    return "pricing.json ausente: custos só do [prices] e do catálogo embutido — rode hx prices update";
  const age = cacheAgeDays(cache, now);
  if (age > PRICING_STALE_DAYS) {
    return `pricing.json com ${Math.floor(age)} dias (> ${PRICING_STALE_DAYS}): rode hx prices update (ou hx prices update --instalar)`;
  }
  return null;
}

/** Idade a partir da qual o `hx run` renova o cache sozinho (a cadência do timer semanal). */
export const PRICING_REFRESH_DAYS = 7;
/** Intervalo mínimo entre tentativas automáticas: rede fora não vira um download por run. */
export const PRICING_REFRESH_RETRY_MS = 6 * 3_600_000;
/** O download automático não precisa do teto do manual: é em segundo plano e opcional. */
export const PRICING_REFRESH_TIMEOUT_MS = 30_000;
/** Marca da última tentativa automática (também trava duas renovações simultâneas). */
export const PRICING_REFRESH_MARKER = "pricing.refresh";

export interface PricesRefreshDeps {
  hxHome: string;
  fetch: FetchLike;
  now?: Date;
  /** `--offline` do comando: sem rede. */
  offline?: boolean;
  /** Padrão `process.env`; `HX_NO_PRICES_REFRESH=1` desliga a renovação. */
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
}

export type PricesRefreshOutcome =
  | "desligado"
  | "em-dia"
  | "tentativa-recente"
  | "atualizado"
  | "falhou";

function lastAttempt(hxHome: string): number | null {
  try {
    const t = Date.parse(readFileSync(join(hxHome, PRICING_REFRESH_MARKER), "utf8").trim());
    return Number.isNaN(t) ? null : t;
  } catch {
    return null;
  }
}

/** Decide sem efeito colateral se cabe renovar agora (ausente/velho, sem tentativa recente). */
export function pricesRefreshDecision(
  deps: PricesRefreshDeps,
): "desligado" | "em-dia" | "tentativa-recente" | "renovar" {
  const env = deps.env ?? process.env;
  if (deps.offline || env.HX_NO_PRICES_REFRESH === "1") return "desligado";
  const now = deps.now ?? new Date();
  const cache = readPricingCache(pricingPath(deps.hxHome));
  if (cache && cacheAgeDays(cache, now) <= PRICING_REFRESH_DAYS) return "em-dia";
  const last = lastAttempt(deps.hxHome);
  if (last !== null && now.getTime() - last >= 0 && now.getTime() - last < PRICING_REFRESH_RETRY_MS)
    return "tentativa-recente";
  return "renovar";
}

/**
 * ADR-0048 sem timer (Windows, máquina sem systemd): o `hx run` renova um `pricing.json` ausente
 * ou com mais de uma semana. O chamador não espera (`void`); nunca lança, e a falha só fica na
 * marca de tentativa, que segura a próxima por 6 h. Grava atômico pelo mesmo `updatePricing`.
 */
export async function refreshPricesIfStale(deps: PricesRefreshDeps): Promise<PricesRefreshOutcome> {
  try {
    const decision = pricesRefreshDecision(deps);
    if (decision !== "renovar") return decision;
    const now = deps.now ?? new Date();
    mkdirSync(deps.hxHome, { recursive: true });
    writeFileSync(join(deps.hxHome, PRICING_REFRESH_MARKER), `${now.toISOString()}\n`);
    const r = await updatePricing({
      path: pricingPath(deps.hxHome),
      fetch: deps.fetch,
      now,
      timeoutMs: deps.timeoutMs ?? PRICING_REFRESH_TIMEOUT_MS,
    });
    return r.ok ? "atualizado" : "falhou";
  } catch {
    return "falhou";
  }
}

export interface ModelPriceRow {
  model: string;
  /** `config` ([prices]), `cache` (pricing.json), `builtin` (embutido) ou `null` (sem preço). */
  source: "config" | "cache" | "builtin" | null;
  key: string | null;
  input: number | null;
  output: number | null;
  contextWindow: number | null;
}

export function priceRows(cfg: Config, models: readonly string[]): ModelPriceRow[] {
  return models.map((model) => {
    const r = resolvePrice(model, cfg);
    const key = cfg.pricingCache
      ? matchModel(model, cfg.pricingCache.models, cfg.priceAliases)
      : null;
    const win =
      cfg.modelCatalog[model]?.contextWindow ??
      (key ? cfg.pricingCache?.models[key]?.contextWindow : undefined);
    return {
      model,
      source: r?.source ?? null,
      key: r?.source === "cache" ? (r.key ?? null) : key,
      input: r?.price.input ?? null,
      output: r?.price.output ?? null,
      contextWindow: win ?? null,
    };
  });
}

const usd = (n: number) => `$${Number(n.toFixed(4))}`;

/** Papéis, perfis (já remapeados), pools, cadeias, catálogo e o padrão do `main`. */
export function statusModels(cfg: Config): string[] {
  const profiles = remapProfileModels(loadProfiles(cfg.agentsDirs), cfg.modelProfiles);
  return configuredModels(cfg, [
    ...(cfg.models.main ? [] : [DEFAULT_MAIN_MODEL]),
    ...Object.values(profiles).map((p) => p.model ?? ""),
  ]);
}

function statusCommand(args: string[], cfg: Config, sys: PricesSystem, out: Out): number {
  const cache = cfg.pricingCache;
  const now = sys.now ?? new Date();
  const rows = priceRows(cfg, statusModels(cfg));
  if (args.includes("--json")) {
    out(
      JSON.stringify({
        cache: cache
          ? {
              path: pricingPath(sys.hxHome),
              source: cache.source,
              fetchedAt: cache.fetchedAt,
              ageDays: Number(cacheAgeDays(cache, now).toFixed(1)),
              models: Object.keys(cache.models).length,
            }
          : null,
        builtinDate: PRICE_CATALOG_DATE,
        models: rows,
      }),
    );
    return 0;
  }
  if (cache) {
    out(
      `cache:    ${pricingPath(sys.hxHome)} — ${Object.keys(cache.models).length} modelos, baixado em ${cache.fetchedAt} (${Math.floor(cacheAgeDays(cache, now))} dias)`,
    );
    out(`fonte:    ${cache.source}`);
  } else {
    out(`cache:    ${pricingPath(sys.hxHome)} ausente — rode hx prices update`);
  }
  const warning = pricingCacheWarning(cache, now);
  if (warning && cache) out(`aviso:    ${warning}`);
  out(`embutido: catálogo de ${PRICE_CATALOG_DATE}`);
  out("modelos (preço por 1M tokens, entrada/saída):");
  const width = Math.max(...rows.map((r) => r.model.length), 6);
  for (const r of rows) {
    const name = r.model.padEnd(width);
    if (r.source === null || r.input === null || r.output === null) {
      out(`  ${name}  sem preço${r.key ? ` (catálogo: ${r.key})` : ""}`);
      continue;
    }
    const origin =
      r.source === "config"
        ? "[prices]"
        : r.source === "cache"
          ? `cache ${r.key}`
          : `embutido ${PRICE_CATALOG_DATE}`;
    const win = r.contextWindow ? `  janela ${r.contextWindow}` : "";
    out(`  ${name}  ${usd(r.input)}/${usd(r.output)}  ${origin}${win}`);
  }
  return 0;
}

async function updateCommand(
  args: string[],
  sys: PricesSystem,
  out: Out,
  err: Out,
): Promise<number> {
  if (args.includes("--instalar")) {
    const dir = join(sys.homeDir, ".config", "systemd", "user");
    mkdirSync(dir, { recursive: true });
    const units = pricesTimerUnits(sys.hx);
    writeFileSync(join(dir, "hx-precos.service"), units.service);
    writeFileSync(join(dir, "hx-precos.timer"), units.timer);
    out(`✓ units escritas em ${dir} (hx-precos.service, hx-precos.timer)`);
    out(
      "  para ligar o timer semanal: systemctl --user daemon-reload && systemctl --user enable --now hx-precos.timer",
    );
    return 0;
  }
  const path = pricingPath(sys.hxHome);
  const r = await updatePricing({ path, fetch: sys.fetch, ...(sys.now ? { now: sys.now } : {}) });
  if (!r.ok) {
    err(`hx prices update: ${r.error}; ${path} ficou como estava`);
    return 1;
  }
  out(`✓ ${r.models} modelos com preço em ${r.path} (${r.fetchedAt})`);
  return 0;
}

/** `cfg` é preguiçoso: o `update` (o timer) não depende de o projeto ter config válido. */
export async function pricesCommand(
  args: string[],
  cfg: () => Promise<Config>,
  opts: {
    system: PricesSystem;
    out?: Out;
    err?: Out;
  },
): Promise<number> {
  const out = opts.out ?? ((l: string) => console.log(l));
  const err = opts.err ?? ((l: string) => console.error(l));
  const [sub, ...rest] = args;
  if (sub === "update") return updateCommand(rest, opts.system, out, err);
  if (sub === "status") {
    return statusCommand(rest, await cfg(), opts.system, out);
  }
  err(USAGE);
  return 2;
}

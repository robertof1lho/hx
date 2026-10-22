// ADR-0048 sem timer: o `hx run` renova o pricing.json ausente ou velho em segundo plano.
// Sempre com fetch falso: nenhum teste toca a rede.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PRICING_REFRESH_MARKER,
  type PricesRefreshDeps,
  refreshPricesIfStale,
} from "../../src/cli-commands/prices.ts";
import { writePricingCache } from "../../src/pricing/cache.ts";
import { normalizeLitellm } from "../../src/pricing/catalog.ts";

const FIXTURE = readFileSync(
  join(import.meta.dir, "..", "pricing", "litellm-fixture.json"),
  "utf8",
);
const NOW = new Date("2026-10-21T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

function deps(over: Partial<PricesRefreshDeps> = {}): PricesRefreshDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    hxHome: join(mkdtempSync(join(tmpdir(), "hx-prices-refresh-")), ".hx"),
    fetch: async (url) => {
      calls.push(url);
      return new Response(FIXTURE);
    },
    now: NOW,
    env: {},
    ...over,
  };
}

function cacheWith(d: PricesRefreshDeps, fetchedAt: string) {
  writePricingCache(join(d.hxHome, "pricing.json"), {
    version: 1,
    source: "fixture",
    fetchedAt,
    models: normalizeLitellm(JSON.parse(FIXTURE)),
  });
}

function marker(d: PricesRefreshDeps, at: string) {
  mkdirSync(d.hxHome, { recursive: true });
  writeFileSync(join(d.hxHome, PRICING_REFRESH_MARKER), `${at}\n`);
}

test("ausente → baixa e grava", async () => {
  const d = deps();
  expect(await refreshPricesIfStale(d)).toBe("atualizado");
  expect(d.calls).toHaveLength(1);
  const saved = JSON.parse(readFileSync(join(d.hxHome, "pricing.json"), "utf8"));
  expect(saved.fetchedAt).toBe(NOW.toISOString());
});

test("em dia → não baixa", async () => {
  const d = deps();
  cacheWith(d, daysAgo(2));
  expect(await refreshPricesIfStale(d)).toBe("em-dia");
  expect(d.calls).toEqual([]);
});

test("com mais de uma semana → baixa", async () => {
  const d = deps();
  cacheWith(d, daysAgo(8));
  expect(await refreshPricesIfStale(d)).toBe("atualizado");
  expect(d.calls).toHaveLength(1);
});

test("falha recente (< 6 h) → não tenta de novo; depois de 6 h tenta", async () => {
  const d = deps({ fetch: async () => new Response("fora", { status: 503 }) });
  expect(await refreshPricesIfStale(d)).toBe("falhou");
  expect(await refreshPricesIfStale(d)).toBe("tentativa-recente");
  const recente = deps();
  marker(recente, hoursAgo(1));
  expect(await refreshPricesIfStale(recente)).toBe("tentativa-recente");
  expect(recente.calls).toEqual([]);
  const antiga = deps();
  marker(antiga, hoursAgo(7));
  expect(await refreshPricesIfStale(antiga)).toBe("atualizado");
});

test("falha de rede (exceção) nunca escapa", async () => {
  const d = deps({
    fetch: async () => {
      throw new Error("sem rede");
    },
  });
  expect(await refreshPricesIfStale(d)).toBe("falhou");
});

test("--offline e HX_NO_PRICES_REFRESH=1 desligam", async () => {
  const off = deps({ offline: true });
  expect(await refreshPricesIfStale(off)).toBe("desligado");
  const env = deps({ env: { HX_NO_PRICES_REFRESH: "1" } });
  expect(await refreshPricesIfStale(env)).toBe("desligado");
  expect([...off.calls, ...env.calls]).toEqual([]);
});

test("a suíte roda com a renovação desligada (preload)", () => {
  expect(process.env.HX_NO_PRICES_REFRESH).toBe("1");
});

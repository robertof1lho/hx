// ADR-0048: `pricing.json` gravado de forma atômica; falha mantém o anterior (P2).
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type FetchLike,
  parsePricingCache,
  pricingPath,
  readPricingCache,
  updatePricing,
} from "../../src/pricing/cache.ts";

const FIXTURE = readFileSync(join(import.meta.dir, "litellm-fixture.json"), "utf8");
const NOW = new Date("2026-10-21T12:00:00Z");

function home(): string {
  return mkdtempSync(join(tmpdir(), "hx-precos-"));
}

const ok =
  (body: string, status = 200): FetchLike =>
  async () =>
    new Response(body, { status });

describe("updatePricing (P2)", () => {
  test("sucesso: grava pricing.json normalizado com fetchedAt e source", async () => {
    const path = pricingPath(home());
    const r = await updatePricing({ path, fetch: ok(FIXTURE), now: NOW, url: "https://x/p.json" });
    expect(r).toMatchObject({ ok: true, path, fetchedAt: NOW.toISOString() });
    const cache = readPricingCache(path);
    expect(cache?.source).toBe("https://x/p.json");
    expect(cache?.fetchedAt).toBe(NOW.toISOString());
    expect(cache?.models["claude-haiku-4-5-20251001"]).toMatchObject({
      input: 1,
      output: 5,
      cachedInput: 0.1,
      cacheCreationInput: 1.25,
      contextWindow: 200_000,
    });
    expect(cache?.models.sample_spec).toBeUndefined();
    // sem temporários largados ao lado
    expect(readdirSync(join(path, "..")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  const failures: [string, FetchLike, RegExp][] = [
    ["HTTP 503", ok("fora", 503), /HTTP 503/],
    ["JSON inválido", ok("<html>"), /não é JSON/],
    ["catálogo vazio", ok("{}"), /sem nenhum modelo/],
    [
      "rede",
      async () => {
        throw new Error("ECONNREFUSED");
      },
      /ECONNREFUSED/,
    ],
  ];
  test.each(failures)("falha (%s) mantém o arquivo anterior", async (_n, fetch, msg) => {
    const path = pricingPath(home());
    writeFileSync(path, "anterior");
    const r = await updatePricing({ path, fetch, now: NOW });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(msg);
    expect(readFileSync(path, "utf8")).toBe("anterior");
  });

  test("timeout aborta o fetch e não cria o arquivo", async () => {
    const path = pricingPath(home());
    const hang: FetchLike = (_url, init) =>
      new Promise((_res, rej) =>
        init.signal.addEventListener("abort", () => rej(new Error("abort"))),
      );
    const r = await updatePricing({ path, fetch: hang, timeoutMs: 20 });
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/tempo esgotado/) });
    expect(existsSync(path)).toBe(false);
  });
});

describe("readPricingCache", () => {
  test("ausente, corrompido ou de outra versão → null, sem lançar", () => {
    const dir = home();
    expect(readPricingCache(join(dir, "nada.json"))).toBeNull();
    writeFileSync(join(dir, "ruim.json"), "{nao json");
    expect(readPricingCache(join(dir, "ruim.json"))).toBeNull();
    expect(
      parsePricingCache('{"version":2,"source":"s","fetchedAt":"2026-01-01","models":{}}'),
    ).toBeNull();
    expect(
      parsePricingCache('{"version":1,"source":"s","fetchedAt":"ontem","models":{}}'),
    ).toBeNull();
    // diretório no lugar do arquivo: a leitura falha e vira null
    expect(readPricingCache(dir)).toBeNull();
  });

  test("entradas malformadas são ignoradas, as válidas ficam", () => {
    const c = parsePricingCache(
      JSON.stringify({
        version: 1,
        source: "s",
        fetchedAt: NOW.toISOString(),
        models: { a: { input: 1, output: 2 }, b: { input: "1" }, c: null },
      }),
    );
    expect(Object.keys(c?.models ?? {})).toEqual(["a"]);
  });
});

// ADR-0048: hx prices status / update / update --instalar e o aviso do doctor (P2, P5, P6).
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type PricesSystem,
  pricesCommand,
  pricesTimerUnits,
  pricingCacheWarning,
} from "../../src/cli-commands/prices.ts";
import { loadConfig } from "../../src/config/index.ts";
import type { PricingCache } from "../../src/pricing/cache.ts";
import { normalizeLitellm } from "../../src/pricing/catalog.ts";

const FIXTURE = readFileSync(
  join(import.meta.dir, "..", "pricing", "litellm-fixture.json"),
  "utf8",
);
const NOW = new Date("2026-10-21T12:00:00Z");

function cache(fetchedAt: string): PricingCache {
  return {
    version: 1,
    source: "fixture",
    fetchedAt,
    models: normalizeLitellm(JSON.parse(FIXTURE)),
  };
}

function sistema(over: Partial<PricesSystem> = {}): PricesSystem & { home: string } {
  const home = mkdtempSync(join(tmpdir(), "hx-prices-cli-"));
  return {
    home,
    hxHome: join(home, ".hx"),
    homeDir: home,
    fetch: async () => new Response(FIXTURE),
    hx: ["/opt/hx/bin/hx"],
    now: NOW,
    ...over,
  };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, o: (l: string) => out.push(l), e: (l: string) => err.push(l) };
}

const noCfg = () => Promise.reject(new Error("update não carrega config"));

describe("hx prices update", () => {
  test("P2: grava $HX_HOME/pricing.json sem carregar o config do projeto", async () => {
    const sys = sistema();
    const c = capture();
    expect(await pricesCommand(["update"], noCfg, { system: sys, out: c.o, err: c.e })).toBe(0);
    expect(c.out.join("\n")).toMatch(/✓ \d+ modelos com preço em .*pricing\.json/);
    const saved = JSON.parse(readFileSync(join(sys.hxHome, "pricing.json"), "utf8"));
    expect(saved.fetchedAt).toBe(NOW.toISOString());
  });

  test("P2: HTTP de erro sai ≠ 0 e mantém o arquivo anterior", async () => {
    const sys = sistema({ fetch: async () => new Response("x", { status: 500 }) });
    mkdirSync(sys.hxHome, { recursive: true });
    writeFileSync(join(sys.hxHome, "pricing.json"), "antigo");
    const c = capture();
    expect(await pricesCommand(["update"], noCfg, { system: sys, out: c.o, err: c.e })).toBe(1);
    expect(c.err.join("\n")).toMatch(/HTTP 500.*ficou como estava/);
    expect(readFileSync(join(sys.hxHome, "pricing.json"), "utf8")).toBe("antigo");
  });

  test("P6: --instalar escreve hx-precos.service e hx-precos.timer (semanal), sem baixar", async () => {
    let fetched = false;
    const sys = sistema({
      fetch: async () => {
        fetched = true;
        return new Response(FIXTURE);
      },
    });
    const c = capture();
    expect(
      await pricesCommand(["update", "--instalar"], noCfg, { system: sys, out: c.o, err: c.e }),
    ).toBe(0);
    const dir = join(sys.home, ".config", "systemd", "user");
    const service = readFileSync(join(dir, "hx-precos.service"), "utf8");
    const timer = readFileSync(join(dir, "hx-precos.timer"), "utf8");
    expect(service).toContain("ExecStart=/opt/hx/bin/hx prices update");
    expect(service).toContain("Type=oneshot");
    expect(timer).toContain("OnCalendar=weekly");
    expect(timer).toContain("Persistent=true");
    expect(timer).toContain("WantedBy=timers.target");
    expect(fetched).toBe(false);
    expect(existsSync(join(sys.hxHome, "pricing.json"))).toBe(false);
    expect(c.out.join("\n")).toContain("systemctl --user enable --now hx-precos.timer");
  });

  test("P6: caminho com espaço vai entre aspas na ExecStart", () => {
    expect(pricesTimerUnits(["/home/a b/hx"]).service).toContain(
      "ExecStart='/home/a b/hx' prices update",
    );
  });

  test("subcomando desconhecido: uso e saída 2", async () => {
    const c = capture();
    expect(await pricesCommand(["x"], noCfg, { system: sistema(), out: c.o, err: c.e })).toBe(2);
    expect(c.err[0]).toMatch(/^uso: hx prices/);
  });
});

describe("hx prices status (P5)", () => {
  async function projeto(sys: PricesSystem, pricing: PricingCache | null) {
    const dir = mkdtempSync(join(tmpdir(), "hx-prices-proj-"));
    mkdirSync(join(dir, ".ai", "agents"), { recursive: true });
    writeFileSync(
      join(dir, ".ai", "agents", "reader.md"),
      "---\nname: reader\ndescription: d\nmodel: gpt-oss-120b-medium\n---\np\n",
    );
    writeFileSync(
      join(dir, "config.toml"),
      [
        "[models]",
        'main = "claude-sonnet-5-5"',
        "[fallback_models]",
        'claude-sonnet-5-5 = ["gemini-3-flash", "gemini-pro-agent"]',
        "[prices]",
        '"gpt-5.5" = { input = 1.0, output = 2.0 }',
        "",
      ].join("\n"),
    );
    if (pricing) {
      mkdirSync(sys.hxHome, { recursive: true });
      writeFileSync(join(sys.hxHome, "pricing.json"), JSON.stringify(pricing));
    }
    const prev = process.env.HX_HOME;
    process.env.HX_HOME = sys.hxHome;
    try {
      return await loadConfig(dir);
    } finally {
      process.env.HX_HOME = prev;
    }
  }

  test("lista cada modelo do config com a chave casada ou 'sem preço'", async () => {
    const sys = sistema();
    const cfg = await projeto(sys, cache("2026-10-20T00:00:00Z"));
    const c = capture();
    expect(
      await pricesCommand(["status"], async () => cfg, { system: sys, out: c.o, err: c.e }),
    ).toBe(0);
    const text = c.out.join("\n");
    expect(text).toContain("fonte:    fixture");
    expect(text).toMatch(
      /claude-sonnet-5-5\s+\$2\/\$10\s+cache claude-sonnet-5-5\s+janela 1000000/,
    );
    expect(text).toMatch(/gemini-3-flash\s+\$0\.5\/\$3\s+cache gemini\/gemini-3-flash-preview/);
    expect(text).toMatch(/gemini-pro-agent\s+sem preço/);
    // modelo do perfil entra; [prices] mostra a origem
    expect(text).toMatch(/gpt-oss-120b-medium\s+\$0\.15\/\$0\.6\s+cache azure_ai\/gpt-oss-120b/);
    expect(text).not.toContain("aviso:");

    const j = capture();
    await pricesCommand(["status", "--json"], async () => cfg, { system: sys, out: j.o, err: j.e });
    const json = JSON.parse(j.out[0] ?? "{}");
    expect(json.cache.source).toBe("fixture");
    const rows = Object.fromEntries(
      (json.models as { model: string; source: string | null; key: string | null }[]).map((r) => [
        r.model,
        r,
      ]),
    );
    expect(rows["gemini-pro-agent"]).toMatchObject({ source: null, key: null });
    expect(rows["claude-sonnet-5-5"]).toMatchObject({ source: "cache", key: "claude-sonnet-5-5" });
  });

  test("sem cache: diz que está ausente e cai no embutido/[prices]", async () => {
    const sys = sistema();
    const cfg = await projeto(sys, null);
    const c = capture();
    await pricesCommand(["status"], async () => cfg, { system: sys, out: c.o, err: c.e });
    const text = c.out.join("\n");
    expect(text).toMatch(/ausente — rode hx prices update/);
    expect(text).toMatch(/claude-sonnet-5-5\s+\$2\/\$10\s+embutido/);
    expect(text).toMatch(/gpt-oss-120b-medium\s+sem preço/);
  });
});

describe("aviso do doctor (P5)", () => {
  test("ausente ou com mais de 14 dias avisa; em dia, nada", () => {
    expect(pricingCacheWarning(null, NOW)).toMatch(/ausente.*rode hx prices update/);
    expect(pricingCacheWarning(cache("2026-10-01T00:00:00Z"), NOW)).toMatch(
      /20 dias \(> 14\).*rode hx prices update/,
    );
    expect(pricingCacheWarning(cache("2026-10-10T00:00:00Z"), NOW)).toBeNull();
  });
});

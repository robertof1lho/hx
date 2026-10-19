import { expect, test } from "bun:test";
import { ModelAvailability, classifyModelFailure } from "../../src/shim/model-availability.ts";
import type { ResolvedProvider } from "../../src/shim/provider.ts";

const target: ResolvedProvider = {
  name: "upstream",
  baseUrl: "https://provider.test/v1",
  key: "key",
  model: "gpt-test",
  headers: { authorization: "Bearer key", "content-type": "application/json" },
};

function response(status: number, body = ""): Response {
  return new Response(body, { status });
}

test("probe marks a model available and does not probe it twice", async () => {
  const health = new ModelAvailability({ cooldownMs: 1000, probeTimeoutMs: 1000 });
  let calls = 0;
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls++;
    expect(url).toBe("https://provider.test/v1/chat/completions");
    expect(init?.method).toBe("POST");
    return response(200, '{"choices":[]}');
  };
  expect((await health.probe(target, fetchImpl)).status).toBe("available");
  expect((await health.probe(target, fetchImpl)).status).toBe("available");
  expect(calls).toBe(1);
});

test("only HTTP 429 is a cooldown; every other failure removes the model", () => {
  expect(classifyModelFailure(429, "quota exceeded").status).toBe("cooldown");
  expect(classifyModelFailure(400, "invalid JSON payload").status).toBe("permanent_unavailable");
  expect(classifyModelFailure(403, "account restriction").status).toBe("permanent_unavailable");
  expect(classifyModelFailure(404, "model not found").status).toBe("permanent_unavailable");
  expect(classifyModelFailure(503, "temporarily unavailable").status).toBe("permanent_unavailable");
  expect(classifyModelFailure(undefined, "network down").status).toBe("permanent_unavailable");
});

test("cooldown stays listed and expires before a fresh probe", async () => {
  let now = 1000;
  const health = new ModelAvailability({ cooldownMs: 100, now: () => now });
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return calls === 1 ? response(429, "rate limit") : response(200);
  };
  expect((await health.probe(target, fetchImpl)).status).toBe("cooldown");
  expect(health.canUse(target)).toBe(false);
  expect(health.canList(target)).toBe(true);
  now += 101;
  expect(health.canUse(target)).toBe(true);
  expect((await health.probe(target, fetchImpl)).status).toBe("available");
  expect(calls).toBe(2);
});

test("permanently unavailable models are omitted from the catalog", () => {
  const health = new ModelAvailability();
  health.markFailure(target, 404, "model not found");
  expect(health.canUse(target)).toBe(false);
  expect(health.canList(target)).toBe(false);
});

test("network errors remove the model from the catalog", async () => {
  const health = new ModelAvailability({ cooldownMs: 1000 });
  const result = await health.probe(target, async () => {
    throw new Error("network down");
  });
  expect(result.status).toBe("permanent_unavailable");
  expect(health.snapshot()["upstream:gpt-test"]?.status).toBe("permanent_unavailable");
  expect(health.canList(target)).toBe(false);
});

test("persists permanent failures and skips them after restart", async () => {
  const path = `.ai/model-health-test-${Date.now()}-${Math.random()}.json`;
  try {
    const first = new ModelAvailability({ permanentUnavailablePath: path });
    first.markFailure(target, 404, "model not found");
    const second = new ModelAvailability({ permanentUnavailablePath: path });
    let calls = 0;
    const result = await second.probe(target, async () => {
      calls++;
      return response(200);
    });
    expect(result.status).toBe("permanent_unavailable");
    expect(calls).toBe(0);
  } finally {
    if (await Bun.file(path).exists()) await Bun.$`rm -f ${path}`;
  }
});

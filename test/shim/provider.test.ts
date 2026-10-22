import { expect, test } from "bun:test";
import {
  OPENROUTER_FREE_MODELS,
  type ProviderConfig,
  type ProviderKeys,
  isOpenRouterFreeModel,
  isOpenRouterModel,
  resolveProvider,
} from "../../src/shim/provider.ts";

const config = {
  upstream: { baseUrl: "http://upstream/v1" },
  nvidia: { enabled: true, baseUrl: "https://nvidia/v1" },
  openrouter: {
    enabled: true,
    baseUrl: "https://openrouter.ai/api/v1",
    siteUrl: "https://example.test",
    appName: "anthropic-shim",
  },
} satisfies ProviderConfig;

const keys = {
  upstream: "up-key",
  nvidia: "nv-key",
  openrouter: "or-key",
} satisfies ProviderKeys;

test("resolve OpenRouter prefix and strips it before forwarding", () => {
  const target = resolveProvider("openrouter-meta-llama/llama-3.3-8b-instruct:free", config, keys);
  expect(target).toEqual({
    name: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    key: "or-key",
    model: "meta-llama/llama-3.3-8b-instruct:free",
    headers: {
      authorization: "Bearer or-key",
      "content-type": "application/json",
      "http-referer": "https://example.test",
      "x-title": "anthropic-shim",
    },
  });
});

test("supports the documented openrouter/free router alias", () => {
  expect(resolveProvider("openrouter/free", config, keys).model).toBe("openrouter/free");
});

test("routes every requested OpenRouter free model to its raw ID", () => {
  expect(OPENROUTER_FREE_MODELS).toHaveLength(10);
  for (const model of OPENROUTER_FREE_MODELS) {
    const target = resolveProvider(`openrouter-${model}`, config, keys);
    expect(target.name).toBe("openrouter");
    expect(target.model).toBe(model);
  }
});

test("identifies only :free OpenRouter model IDs as free", () => {
  expect(isOpenRouterModel("openrouter-anthropic/claude-sonnet-4")).toBe(true);
  expect(isOpenRouterFreeModel("openrouter-anthropic/claude-sonnet-4")).toBe(false);
  expect(isOpenRouterFreeModel("openrouter-meta-llama/llama-3.3-8b-instruct:free")).toBe(true);
  expect(isOpenRouterFreeModel("openrouter/free")).toBe(true);
});

test("does not route paid OpenRouter IDs to OpenRouter", () => {
  const target = resolveProvider("openrouter-anthropic/claude-sonnet-4", config, keys);
  expect(target.name).toBe("upstream");
  expect(target.model).toBe("openrouter-anthropic/claude-sonnet-4");
});

test("keeps the existing routes unchanged", () => {
  expect(resolveProvider("nvidia-meta/llama", config, keys).model).toBe("meta/llama");
  expect(resolveProvider("gpt-5", config, keys).name).toBe("upstream");
});

test("disabled or unconfigured OpenRouter falls back to upstream", () => {
  const target = resolveProvider(
    "openrouter-meta/llama",
    { ...config, openrouter: { ...config.openrouter, enabled: false } },
    keys,
  );
  expect(target.name).toBe("upstream");
  expect(target.model).toBe("openrouter-meta/llama");
});

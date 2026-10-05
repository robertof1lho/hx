import { expect, test } from "bun:test";
import type { MemoryClient } from "../../src/memory/client.ts";
import { memoryTools } from "../../src/memory/tools.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";

const client: MemoryClient = {
  async observe() {},
  async search() {
    return [{ title: "a", excerpt: "b", path: "c", score: 1 }];
  },
  async handoffCreate() {
    return { id: "h1" };
  },
  async handoffClaim() {
    return null;
  },
  async handoffList() {
    return [];
  },
  async writePage() {},
  async forgetSweep() {
    return {};
  },
};

test("tools de memória são read-only e chamam o cliente", async () => {
  const registry = new ToolRegistry(memoryTools(client, "hx"));
  expect(registry.names()).toEqual([
    "memory_handoff_claim",
    "memory_handoff_create",
    "memory_search",
  ]);
  for (const name of registry.names()) expect(registry.get(name)?.mutates).toBe(false);
  await expect(registry.call("memory_search", { query: "estado" })).resolves.toBe(
    '[{"title":"a","excerpt":"b","path":"c","score":1}]',
  );
  await expect(registry.call("memory_handoff_create", { title: "t", body: "b" })).resolves.toBe(
    '{"id":"h1"}',
  );
  await expect(registry.call("memory_handoff_claim", {})).resolves.toBe("null");
});

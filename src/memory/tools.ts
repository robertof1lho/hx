import type { Tool } from "../tools/registry.ts";
import type { MemoryClient } from "./client.ts";

export function memoryTools(client: MemoryClient, project: string): Tool[] {
  return [
    {
      name: "memory_search",
      description: "Busca memórias duráveis do projeto.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" }, limit: { type: "number" } },
        required: ["query"],
        additionalProperties: false,
      },
      async fn(args) {
        const limit = typeof args.limit === "number" ? args.limit : undefined;
        const hits = await client.search({ project, query: String(args.query), limit });
        return JSON.stringify(hits);
      },
      mutates: false,
    },
    {
      name: "memory_handoff_create",
      description: "Cria um handoff de memória para o próximo agente.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          body: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
        },
        required: ["title", "body"],
        additionalProperties: false,
      },
      async fn(args) {
        return JSON.stringify(
          await client.handoffCreate({
            project,
            title: String(args.title),
            body: String(args.body),
            tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
          }),
        );
      },
      mutates: false,
    },
    {
      name: "memory_handoff_claim",
      description: "Reivindica o handoff pendente do projeto.",
      parameters: {
        type: "object",
        properties: { id: { type: "string" } },
        additionalProperties: false,
      },
      async fn(args) {
        const id = typeof args.id === "string" ? args.id : undefined;
        return JSON.stringify(await client.handoffClaim({ project, id }));
      },
      mutates: false,
    },
  ];
}

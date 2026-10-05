import type { Tool } from "../tools/registry.ts";
import type { MemoryClient } from "./client.ts";

export function memoryTools(client: MemoryClient, project: string): Tool[] {
  return [
    {
      name: "memory_search",
      description:
        "Search this project's durable memory (decisions, facts and notes from earlier runs); " +
        "returns the hits as JSON. Use it before re-deriving something a past run may have " +
        "settled; for files in the repository, use grep.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Natural-language search query." },
          limit: { type: "number", description: "Maximum number of hits." },
        },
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
      description:
        "Leave a handoff for the next agent on this project: what was done and the next " +
        "step. Returns the handoff id as JSON.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "One-line summary of the state handed over." },
          body: { type: "string", description: "Next step and anything the next agent needs." },
          tags: {
            type: "array",
            items: { type: "string" },
            description: "Optional labels.",
          },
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
      description:
        "Claim the pending handoff for this project and return it as JSON (`null` if none). " +
        "Use it at the start of work that continues an earlier session.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "Handoff id; omit to claim the latest pending one." },
        },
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

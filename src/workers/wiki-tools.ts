// Ferramentas do worker executadas no processo do orquestrador (host-side), para o que o worker
// não consegue fazer por si: sem rede e sem `hx` no PATH, `hx wiki ingest` é impossível lá dentro.
import { statSync } from "node:fs";
import type { EventLog } from "../kernel/events.ts";
import { redactForEvent } from "../kernel/redact.ts";
import type { Sandbox } from "../tools/fs.ts";
import type { Tool } from "../tools/registry.ts";
import { ingestRaw, slugify } from "../wiki/scaffold.ts";

const MAX_SOURCE_BYTES = 512 * 1024;
const MAX_NAME = 80;
const URL_LABEL = /^https?:\/\/[\x21-\x7e]{1,480}$/;

/**
 * `wiki_ingest`: ingere um arquivo de texto do projeto como fonte bruta imutável em
 * `docs/raw/` (com origem e sha256), pela mesma função do `hx wiki ingest`. Restrições, todas em
 * código e antes de qualquer escrita:
 * - a FONTE precisa estar nos `read_paths` do worker e não pode ser segredo (`Sandbox.resolve`);
 * - o DESTINO (`docs/raw/<nome>.md`) precisa estar nos `write_paths` do worker;
 * - só arquivo comum de texto, até 512 KiB; sem rede — `url` é só o rótulo de origem (http/https,
 *   uma linha), nada é baixado.
 * Só entra no registro do worker se a capacidade efetiva concede `wiki_ingest`.
 */
export function wikiIngestTool(
  sandbox: Sandbox,
  log: EventLog,
  who: { workerId: string; profile: string },
): Tool {
  return {
    name: "wiki_ingest",
    description:
      "Ingest a project text file as an immutable raw source at docs/raw/<name>.md, recording its origin and sha256 (same as `hx wiki ingest`). The source must be in your read_paths and docs/raw/ in your write_paths; regular text files up to 512 KiB only. Nothing is downloaded: `url` is only the origin label.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Source file path relative to the project root." },
        name: {
          type: "string",
          description:
            "Slug base for the raw page (letters/digits, up to 80 chars). Default: the file name.",
        },
        url: {
          type: "string",
          description: "Origin label: one http(s) URL, up to 500 chars. Not fetched.",
        },
      },
      required: ["path"],
    },
    mutates: true,
    fn(args): string {
      const path = String(args.path ?? "");
      const rawName = typeof args.name === "string" ? args.name : undefined;
      const url = typeof args.url === "string" ? args.url : undefined;
      if (url !== undefined && !URL_LABEL.test(url)) {
        return "ERROR: url must be a single-line http(s) URL of up to 500 chars (it is only the origin label).";
      }
      if (rawName !== undefined && (slugify(rawName) === "" || rawName.length > MAX_NAME)) {
        return `ERROR: invalid name (expected text with letters/digits, up to ${MAX_NAME} chars).`;
      }
      try {
        const source = sandbox.resolve(path, "read");
        if (!sandbox.ops.exists(source) || sandbox.ops.isDir(source)) {
          return `ERROR: source not found or not a file: ${path}`;
        }
        if (statSync(source).size > MAX_SOURCE_BYTES) {
          return `ERROR: source larger than ${MAX_SOURCE_BYTES / 1024} KiB: ${path}`;
        }
        const base =
          rawName ??
          source
            .split("/")
            .pop()
            ?.replace(/\.[^.]+$/, "") ??
          "";
        const target = `docs/raw/${slugify(base)}.md`;
        sandbox.resolve(target, "write"); // o destino também precisa estar nos write_paths
        const rel = ingestRaw(sandbox.root, source, {
          ...(rawName !== undefined ? { name: rawName } : {}),
          ...(url !== undefined ? { url } : {}),
        });
        log.emit("worker_wiki_ingest", {
          workerId: who.workerId,
          profile: who.profile,
          phase: "worker",
          source: redactForEvent(path),
          target: rel,
        });
        return `ok: ${rel} ingested`;
      } catch (e) {
        return `ERROR: ${e instanceof Error ? e.message : String(e)}`;
      }
    },
  };
}

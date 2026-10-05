// paridade: reference/harness/tools/notes.py
// Scratchpad fora da janela de contexto: memória de trabalho da execução.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Tool } from "./registry.ts";

export function noteTools(runDir: string): Tool[] {
  const notes = join(runDir, "NOTES.md");

  const noteAppend = (args: Record<string, unknown>): string => {
    const text = String(args.text ?? "");
    mkdirSync(dirname(notes), { recursive: true });
    appendFileSync(notes, `${text.replace(/\s+$/, "")}\n`, "utf8");
    return `ok: note saved (${text.length} chars)`;
  };

  const noteRead = (): string => {
    return existsSync(notes) && statSync(notes).isFile()
      ? readFileSync(notes, "utf8")
      : "(no notes)";
  };

  return [
    {
      name: "note_append",
      description:
        "Append a decision, finding or open item to this run's scratchpad, which survives " +
        "context compaction. Use it for anything you will need later in the run.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "Note to append, ideally one self-contained line." },
        },
        required: ["text"],
      },
      fn: noteAppend,
    },
    {
      name: "note_read",
      description: "Read this run's whole scratchpad (everything note_append saved).",
      parameters: { type: "object", properties: {} },
      fn: noteRead,
    },
  ];
}

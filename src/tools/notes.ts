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
    return `ok: nota registrada (${text.length} chars)`;
  };

  const noteRead = (): string => {
    return existsSync(notes) && statSync(notes).isFile()
      ? readFileSync(notes, "utf8")
      : "(sem notas)";
  };

  return [
    {
      name: "note_append",
      description:
        "Registra uma decisão, descoberta ou pendência no scratchpad da execução. " +
        "Use para não depender da janela de contexto.",
      parameters: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
      fn: noteAppend,
    },
    {
      name: "note_read",
      description: "Relê o scratchpad da execução.",
      parameters: { type: "object", properties: {} },
      fn: noteRead,
    },
  ];
}

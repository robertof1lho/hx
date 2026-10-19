import { providerFamily } from "./tokenizer.ts";

const MARKER = "<hx-provider-guidance";

const OPENAI_GUIDANCE = `<hx-provider-guidance provider="openai">
You are being called through meu-harness from Claude Code. Follow the available tool schemas exactly.
- Use real tool calls with valid JSON arguments; never simulate a tool call in prose or emit JSON pretending to be a call.
- After every tool result, inspect its status and output before deciding the next action. If a tool fails, correct the arguments or change strategy instead of repeating the identical call.
- For agents/subagents, delegate only a self-contained task with the relevant paths, constraints, and expected result. Use parallel delegation only for independent tasks and incorporate each report before proceeding.
- Work only inside the provided repository/worktree. Inspect the current branch and files before editing, and do not claim a change was made until a tool confirms it.
- Keep tool arguments compact and preserve the user's requested scope. Run the appropriate validation tools after edits and report concrete failures.
</hx-provider-guidance>`;

const GEMINI_GUIDANCE = `<hx-provider-guidance provider="gemini">
You are being called through meu-harness from Claude Code. Treat function calling as a strict typed interface.
- Invoke functions only by their exact declared name and schema, with a complete JSON object matching required fields. Do not write a fake function call in ordinary text.
- Wait for and read each function result before issuing a dependent call. On an error, diagnose the returned message and make one corrected call; do not loop on unchanged arguments.
- For agents/subagents, provide a complete, independent assignment including repository paths, acceptance criteria, and validation commands. Parallelize only tasks that do not modify the same files.
- Respect the active repository/worktree and branch. Read relevant files first, make edits through tools, then run focused tests/lint/typecheck before claiming completion.
- Prefer concise tool calls and preserve the full user intent when summarizing intermediate results.
</hx-provider-guidance>`;

/** Adiciona orientação específica ao provider sem tocar no prompt de Claude. */
export function augmentProviderSystemPrompt(model: string, system: unknown): unknown {
  const family = providerFamily(model);
  const guidance =
    family === "openai" ? OPENAI_GUIDANCE : family === "gemini" ? GEMINI_GUIDANCE : "";
  if (!guidance) return system;

  if (typeof system === "string") {
    return system.includes(MARKER) ? system : `${system}\n\n${guidance}`;
  }
  if (Array.isArray(system)) {
    if (
      system.some(
        (part) =>
          typeof part === "object" && part !== null && JSON.stringify(part).includes(MARKER),
      )
    ) {
      return system;
    }
    return [...system, { type: "text", text: guidance }];
  }
  return guidance;
}

export function providerGuidanceFor(model: string): "openai" | "gemini" | null {
  const family = providerFamily(model);
  return family === "openai" || family === "gemini" ? family : null;
}

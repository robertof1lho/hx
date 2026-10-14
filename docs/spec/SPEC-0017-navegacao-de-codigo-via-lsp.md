# SPEC-0017 — Code navigation via LSP (go-to-definition, references, hover, diagnostics)

- **Status:** implemented (2026-10-07, branch `feat/spec-lsp`, commit `5999d06`): C1–C7 in `test/lsp/tools.test.ts` (fake LSP server), C8 in `test/config/lsp-servers.test.ts`, C9 in `test/cli/doctor.test.ts`, C10 in `test/workers/capabilities.test.ts` and `test/workers/runner.test.ts`; D9 in `test/cli-commands/init-lsp.test.ts`; measured against the real `typescript-language-server` on 2026-10-07 (§9) and the four defects found fixed in commit `0c3e1a3`; `lsp_*` in the default profiles since then
- **Date:** 2026-10-07
- **Depends on:** ADR-0016 (amended by ADR-0028), ADR-0019, SPEC-0013 §11 (trigger
  G2), SPEC-0014 (stack detection by `hx init`), SPEC-0015 M1 (MCP client, D12)
- **Sources:** `docs/concepts/lacunas-e-gatilhos.md:48`, `docs/concepts/fila-de-trabalho.md:46`,
  `docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md:1402`, `src/mcp/client.ts`,
  `src/tools/mcp.ts`, `src/orchestrator/machine.ts:146,302-303`, `src/workers/capabilities.ts`

## 1. Problem

Today hx only navigates code with `grep` (`src/tools/search.ts`) and gate commands (`tsc`,
tests). That covers textual search and type errors at the end of the chain, but it does not answer three
questions an agent asks all the time while editing: "where is this symbol defined", "who
calls this function" and "what is the type/doc of this identifier without running the program". The gap has been
recorded since the RESEARCH-0003 research (comparison with the Decode course, lessons 4/5) and has a
formal trigger — G2 — not yet fired by measurement (`docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md:1402`:
"first real task that requires a third-party tool, or a navigation error that `grep`+`tsc`
do not solve"; `docs/concepts/fila-de-trabalho.md:46` lists the item as "only with a trigger").

The operator decided on 2026-10-07 to build the tool before the trigger fired by measurement,
moving the item up the queue. The design was already partially decided in
`docs/concepts/lacunas-e-gatilhos.md:48`: a **read-only** tool (hover, definition,
references, symbols), JSON-RPC/stdio client, process via `argv`, opt-in per project, sandbox
preserved; the first delivery excludes rename, code actions and `workspace/executeCommand`. This
spec details that design at the contract level.

hx already has a generic client for third-party tools — `[[mcp.servers]]`, process outside
the jail, NDJSON stdio or HTTP (`src/mcp/client.ts:1-20`), tools that enter the registry as
`mcp__<servidor>__<tool>` (`src/tools/mcp.ts:7,13-15,28-66`) — but the LSP protocol uses a framing
(`Content-Length: N\r\n\r\n<json>`) and handshake semantics (`initialize`/`initialized` and
fixed methods) that are incompatible with the current `StdioConnection`, which only reads one JSON-RPC message per
line (`src/mcp/client.ts:194-211`). Decision D1 below handles that point: a native tool, not
`[[mcp.servers]]` — a decision that is expensive to reverse (it changes the module that executes it and the
transport framing), which should become an ADR of its own; the formal registration of that ADR was blocked in this
session (see §8) and is not cited here by number so as not to point at a page that does not yet
exist.

## 2. Domain

- **Context:** —

  (The hx project has a single bounded context; the context map does not yet
  exist, and only comes into existence when a second context appears.)
- **Terms:** tool, worker, profile, gate

  New term introduced by this spec: **LSP server** — a language server process declared
  in `[[lsp.servers]]`, kept by the `Orchestrator` during the run, analogous to `McpHub`
  (`src/orchestrator/machine.ts:146`). The formal glossary entry (`.ai/CONTEXT.md`) is work
  outside the scope of this wiki curation (the `wiki-curator` worker only writes in `docs/`); it is
  recorded as a pending item in §8.

1. The project operator declares one LSP server per stack in `[[lsp.servers]]`.
2. The agent, inside an implementation phase, calls an `lsp_*` tool pointing at a
   file and a position.
3. The `Orchestrator` starts (or reuses) the LSP server process for that stack and translates the
   call into an LSP method.
4. The result comes back as text, marked as third-party output, following the MCP pattern.

## 3. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Native tool (`lsp_definition`, `lsp_references`, `lsp_hover`, `lsp_diagnostics`), not via `[[mcp.servers]]` | LSP framing and semantics are incompatible with the current `StdioConnection` (`src/mcp/client.ts:194-211` reads one JSON-RPC message per line; LSP uses `Content-Length: N\r\n\r\n<json>` and negotiates with `initialize`/fixed methods, not `tools/list`/`tools/call`). Recorded in ADR-0029 |
| D2 | New `[[lsp.servers]]` section in the project's `config.toml`: `name`, `command`, `args`, `env`, `root_uri` (default: project root), `languages` (list of extensions or `languageId`, e.g. `[".ts", ".tsx"]`). Absent = feature off. §9 adds `initialization_options` (literal table for `initialize`) and `ready_timeout_s` (cap on the wait for loading, default 30 s) | Explicit opt-in, same shape as `[[mcp.servers]]` (`src/config/sections.ts:35-43`); without the section, no process starts and the `lsp_*` tools do not enter the registry |
| D3 | One process per `[[lsp.servers]]` entry, started on demand at the run's first call and kept in the `Orchestrator` (field `lspHub`, mirroring `mcpHub`); shut down at the end of the run or on hx `exit`, reusing `trackChild`/`killGroup` (`src/mcp/client.ts:118-136`) | Avoids reopening the process on every call (a language server's startup cost is high) without introducing global module state — the handle lives in the run instance, like `mcpHub` |
| D4 | The process runs outside the jail; the execution of the tool itself (reading the response and returning text) runs in the hx process, not inside a worker's jail | Same trust model as MCP and `ai-memory` (`src/mcp/client.ts:1-2`): the versioned declaration in `.hx/config.toml` is the authorization. A worker lists the `lsp_*` tool in its profile (intersection vanilla ∩ project ∩ grant, ADR-0016/ADR-0028) but does not need it mounted inside the jail — it does not touch the worker's filesystem, it only queries an already-live process |
| D5 | Fixed surface of 4 read-only operations; excludes `rename`, code actions and `workspace/executeCommand` | Decision already recorded in `docs/concepts/lacunas-e-gatilhos.md:48`; any operation that mutates code goes through `edit_file`, already reviewed by gates and reviewer, not through a third-party protocol |
| D6 | Every `lsp_*` tool is `mutates: false` (read-only) and has the returned text wrapped in `<untrusted_tool_output source="lsp:<servidor>">`, the same mark as MCP (`src/tools/mcp.ts:18-25`) | The content (hover of a third-party dependency, for example) is not generated by hx; it gets the same caution as any third-party tool output, even though it is a read |
| D7 | Without a `[[lsp.servers]]` that covers the requested file's extension, the tool returns `ERROR: lsp_<op>: nenhum servidor LSP configurado para '<extensão>'`, never silence nor an automatic fallback to another stack | An error is an observation for the model (project convention: a tool never throws, it returns prefixed text); it keeps an agent from thinking that "no results" means "the symbol does not exist" |
| D8 | `hx doctor` gains a warning (not an error) when `[[lsp.servers]].command` is not found on the `PATH` | Same pattern as the existing `doctor` warnings (bun, models, empty key — SPEC-0014 §2); the binary is provided by the project, like `ai-jail`, so its absence is not an hx configuration error |
| D9 | `hx init` neither installs nor pins any language server; at most it writes a commented-out `[[lsp.servers]]` as an example per detected stack (TS/Node → `typescript-language-server`, Python → `pyright`/`pylsp`, Go → `gopls`, Rust → `rust-analyzer`) | Zero runtime dependencies in the core (project convention); the binary is the operator's choice and installation, as `ai-jail` already is today |

## 5. Acceptance criteria

| # | Criterion | How to verify |
|---|---|---|
| C1 | WHEN the agent calls `lsp_definition(file, line, col)` with `[[lsp.servers]]` covering the file's extension, THE SYSTEM SHALL return the symbol's location(s) (`arquivo:linha:coluna`) | test in `test/lsp/tools.test.ts` with a fake LSP server (stdio, `Content-Length` framing) returning a fixed `Location[]`; asserts the formatted response |
| C2 | WHEN the agent calls `lsp_references(file, line, col)`, THE SYSTEM SHALL return all the symbol's usage locations, including the definition when the server includes it | test equivalent to C1 with a fake `textDocument/references` |
| C3 | WHEN the agent calls `lsp_hover(file, line, col)` on a typed symbol, THE SYSTEM SHALL return the server's hover text (type/signature/doc) | test equivalent to C1 with a fake `textDocument/hover` |
| C4 | WHEN the agent calls `lsp_diagnostics(file)`, THE SYSTEM SHALL return that file's current diagnostics (severity, line, message) collected via `textDocument/publishDiagnostics` | test that opens the file (`textDocument/didOpen`), waits for the fake's notification and checks the list |
| C5 | WHEN no `[[lsp.servers]]` covers the requested file's extension, THE SYSTEM SHALL return `ERROR: lsp_<op>: nenhum servidor LSP configurado para '<extensão>'`, without starting any process | test with a config without `[[lsp.servers]]` or with an uncovered extension |
| C6 | Every `lsp_*` call is `mutates: false` and the returned text comes wrapped in `<untrusted_tool_output source="lsp:<servidor>">` | unit test of the `Tool` (`mutates` on the object) and snapshot of the output text |
| C7 | The LSP server process starts at most once per `[[lsp.servers]]` entry per run (reuse across calls) and is shut down at the end of the run (no zombie process) | test that counts `spawn` called once after two calls to different tools; test that checks `killGroup`/process exit after the simulated end of the run |
| C8 | A malformed `[[lsp.servers]]` (no `command`, duplicate `name`, empty `languages`) fails closed when loading the config, with a message citing the field | test in `test/config/` mirroring `test/mcp/client.test.ts:229` for `[[mcp.servers]]` |
| C9 | `hx doctor` emits a warning (not an error, exit code unchanged) when a declared `[[lsp.servers]].command` does not exist on the `PATH` | `hx doctor` test with a fake config and a `PATH` without the binary |
| C10 | A worker only receives an `lsp_*` tool when it is in the intersection vanilla profile ∩ project policy ∩ grant (ADR-0016/ADR-0028), like any other tool | test in `test/workers/capabilities.test.ts` with `lsp_definition` listed/absent in the three layers |

## 7. Out of scope

- `rename`, `codeAction`, `workspace/executeCommand` and any operation that edits code via
  LSP: editing remains only through `edit_file`/`write_file`, under gates and reviewer
  (`docs/concepts/lacunas-e-gatilhos.md:48`).
- Multiple LSP servers for the same extension (disambiguation by workspace, polyglot monorepo
  with overlapping extensions): the first delivery accepts one server per declared
  extension; trigger to revisit: a real project needing two.
- hx's own symbol indexing (cache across runs, fuzzy symbol search by name without
  a position): left for after measuring whether the 4 direct methods already solve G2 in practice.
- Windows support: the language server process follows the same `detached`/
  `windowsHide` convention as the MCP client (`src/mcp/client.ts:160-163`), but it is not tested in this spec beyond
  what the suite already covers for MCP.

## 9. Measurement with a real server (2026-10-07)

`typescript-language-server` 6.0.1 with TypeScript 5.9.3, over the hx repository itself.

- **Warm correctness:** the four tools get it right — `lsp_references` of `LLMClient` 78/78
  (grep finds 79; the extra one is a string in a test name), `parseVerdict` 14/14; hover, definition and
  diagnostics equal to `tsc`. Input errors (extension without a server, path outside the root, line 0,
  missing file) return a one-line `ERROR:`.
- **Latency:** startup 1.3–3.6 s; warm 2–30 ms (`definition`/`hover`/`references`); diagnostics
  for a freshly opened file 230–410 ms.
- **Processes:** no orphan server on normal shutdown, `exit`, SIGTERM, SIGINT or SIGKILL of the parent;
  a missing binary becomes `ERROR:` in ~3 ms and an `lsp_server_failed` event.
- **Defects found:**
  1. **Wrong answers in the first ~2–4 s:** the server answers in syntax-only mode while
     it loads the project (hover `any`, references 1/78) and the result looks normal. Also seen in a
     real `hx run`. The client does not wait for loading and `[[lsp.servers]]` does not accept
     `initialization_options` (`src/lsp/client.ts:436-456`, `src/config/sections.ts:83-139`).
     Possible fixes: `initialization_options` with `tsserver.useSyntaxServer = "never"` in the template,
     or waiting for the loading `$/progress` before the first answer.
  2. **Stale copy of an already-queried file:** after the first `lsp_*` on a file, hx does not
     resend the content when it changes; the server and the diagnostics cache keep the old version
     (`src/lsp/client.ts:506`, `:531`, `:547`).
  3. Minor: a line past the end of the file returns ~2 KB of the server's stack (`src/tools/lsp.ts:166-169`).
  4. Installation: `typescript@7` does not ship `tsserver.js`; the `hx init` example
     (`src/cli-commands/init.ts:224`) should ask for `typescript@5`.
- **Use by the model:** with the tools available and no instruction, the model preferred `grep`
  (0 `lsp_*` calls); when instructed, it used 6 and was misled by defect 1 on the first call.

**Decision:** `lsp_*` stays out of the default profiles until defects 1 and 2 are fixed. After that:
`lsp_definition`/`lsp_references`/`lsp_hover` in `reader` and `reviewer`; `lsp_diagnostics` also in
`main` and `implementer`, with a line in the prompt saying when to prefer LSP over `grep`.

**Fix (2026-10-07, commit `0c3e1a3`):** the four defects were fixed and the decision above was
applied.

| # | Fix | Where | Verification |
|---|---|---|---|
| 1 | Two layers. (a) `[[lsp.servers]]` accepts `initialization_options`, sent literally in `initialize`; the `hx init` TS example uses `{ tsserver = { useSyntaxServer = "never" } }`. (b) The client declares `window.workDoneProgress` and tracks `$/progress` begin/end: it does not ask while loading is active and, at startup, only considers the server ready after 1 s with no active progress after the 1st `didOpen` (the begin arrives ~0.4 s later). Without confirmation within `ready_timeout_s` (default 30 s), it returns `ERROR: lsp_<op>: server still indexing, retry in a few seconds` and emits `lsp_server_not_ready` | `src/lsp/client.ts` (`awaitReady`), `src/config/sections.ts`, `src/cli-commands/init.ts` | `test/lsp/tools.test.ts` D1/D4 (fake server that answers wrong from `didOpen` to end); real server with (b) only: 1st definition `src/prompts/review.ts:16:17`, hover `boolean \| null`, references 78/14 already on the 1st call (~4.5 s, versus `any` and 1/78 before); with (a)+(b), the same |
| 2 | Before each call, every open document is compared with the disk (`mtime`+size, then the text) and resent via `didChange` (or `didClose` if it disappeared); any change drops the entire diagnostics cache | `src/lsp/client.ts` (`syncAll`) | `test/lsp/tools.test.ts` D2; real server: `b.ts` shows TS2322 right after `a.ts` changes on disk, and the hover of `f` in `b.ts` becomes `f(): string` |
| 3 | A line past the end of the file or a column past the end of the line become a one-line `ERROR:`, without querying the server | `src/tools/lsp.ts` | `test/lsp/tools.test.ts` D3 |
| 4 | The `hx init` example asks for `npm i -D typescript-language-server typescript@5`; a startup failure that mentions `tsserver` adds what to install | `src/cli-commands/init.ts`, `src/lsp/client.ts` (`explainStartFailure`) | `test/cli-commands/init-lsp.test.ts`, `test/lsp/tools.test.ts` D4; real server with `typescript@7` |

Profiles: `reader` and `reviewer` with `lsp_definition`/`lsp_references`/`lsp_hover`; `main` and `implementer`
also with `lsp_diagnostics` (`test/lsp/profiles.test.ts`). Without `[[lsp.servers]]` the tools quietly leave
the registry and the profiles keep running with the rest. Cost: startup becomes ~1 s slower (the
quiet window) and a server without `$/progress` pays that window once per run.

## 8. Risks and open questions

- **ADR recorded.** D1 became [ADR-0029](../adr/ADR-0029-lsp-como-ferramenta-nativa-fora-do-cliente-mcp-generico.md) (accepted on 2026-10-07), with the comparison of the alternatives (MCP→LSP adapter; `StdioConnection` with two framings; LSP server inside the worker's jail).
- **Startup cost risk.** Some language servers (e.g. `rust-analyzer` in a
  large workspace) take seconds to index before the first useful answer; this spec does not
  set a specific timeout — it inherits the MCP client's default (`timeoutS` per request,
  `src/mcp/client.ts:19`) and leaves the default value for the implementation task to decide with
  measurement.
- **Decided (2026-10-07):** "LSP server" and `[[lsp.servers]]` enter the glossary (`.ai/CONTEXT.md`) in the same wave as the implementation.
- **Decided (2026-10-07):** `hx init` writes a commented-out `[[lsp.servers]]` per detected stack (D9), without installing anything; it goes in the same wave.
- This spec does not yet measure whether the 4 operations are enough to actually close G2 (reduce
  navigation errors that `grep`+`tsc` did not solve); the measurement is left for after the implementation, like
  any item of SPEC-0013 §11.

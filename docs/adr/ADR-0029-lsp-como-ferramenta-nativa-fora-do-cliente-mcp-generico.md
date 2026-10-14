# ADR-0029: LSP as a native tool, outside the generic MCP client

- **Status:** accepted
- **Date:** 2026-10-07
- **Related:** [SPEC-0017](../spec/SPEC-0017-navegacao-de-codigo-via-lsp.md), SPEC-0015 (MCP client), ADR-0016, ADR-0028, SPEC-0013 §11 (trigger G2)

## Context
hx's agents navigate code with `grep`, `find_files` and `tsc`. To go to a definition, find
usages or read a symbol's type, a language server (LSP) answers directly. The operator decided
on 2026-10-07 to build this before trigger G2 fired; SPEC-0017 was written by a real run
of the `spec` workflow (`20261007T105559-261b5e`, M3 of SPEC-0013).

hx already has a generic MCP client (SPEC-0015 F6). It reads one JSON-RPC message per line and
speaks the MCP vocabulary (`tools/list`, `tools/call`). LSP frames each message with
`Content-Length: N\r\n\r\n` and negotiates with `initialize` and fixed methods (`textDocument/definition`,
`textDocument/references`, `textDocument/hover`, `textDocument/publishDiagnostics`).

## Decision
LSP comes in as a **native tool** (`lsp_definition`, `lsp_references`, `lsp_hover`,
`lsp_diagnostics`), with its own LSP client and an opt-in declaration in `[[lsp.servers]]`, not
as a server inside `[[mcp.servers]]`. Rules that follow:

- Read-only: the four operations are `mutates: false`; `rename`, code actions and
  `workspace/executeCommand` stay out — editing only through `edit_file`/`write_file`, under gates and the reviewer.
- Same trust model as MCP: the server process runs outside the jail, authorized by the
  versioned declaration in the project's config; the output comes back as `<untrusted_tool_output>`.
- Zero runtime dependencies: hx neither installs nor pins a language server; the binary belongs to the project.

## Alternatives considered
| Alternative | Why not |
|---|---|
| LSP server behind an MCP adapter (e.g. a third-party `mcp-language-server` in `[[mcp.servers]]`) | One more process and a third-party dependency in the path; the tool schema is up to the adapter, and hx loses the deterministic error for an extension without a server (D7 of SPEC-0017) |
| Extend MCP's `StdioConnection` to two framings | Mixes two protocols in a single client; MCP is request/response through `tools/call`, LSP needs `didOpen` and notifications (`publishDiagnostics`) — the client would become shallow and full of branches |
| Run the LSP server inside each worker's jail | Expensive startup per worker (indexing) and a long-lived process inside a sandbox designed for short commands; the tool does not need the worker's filesystem, it only queries a live process |

## Consequences
- Easier: semantic navigation with an exact answer and an explicit error when there is no server
  for the extension; the same per-run hub as MCP (`spawn` once, `killGroup` at the end).
- Harder: a minimal LSP client to maintain (framing, `initialize`, `didOpen`,
  notifications), tested against a fake server.
- Revisit when: a real project needs two servers for the same extension, or a mature
  MCP→LSP adapter covers the four operations with a deterministic error.

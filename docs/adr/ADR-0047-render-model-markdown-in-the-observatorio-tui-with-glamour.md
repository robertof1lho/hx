# ADR-0047: Render model markdown in the observatorio TUI with glamour

- **Status:** accepted
- **Date:** 2026-10-20
- **Related:** ADR-0039 (the observatório lives in the hx repository)

## Context
The observatório TUI (`observatorio/tui/`, Go on bubbletea and lipgloss) shows what the models
wrote: the payload screen prints each `llm_call` output and the assistant turns of its input
(`payload_view.go`), and the new "conversa" tab tells a whole run as a dialogue per agent from the
recorded payloads (`observatorio/src/sources/conversation.ts`). That text is markdown almost
always: reports, reviews and plans come with headings, lists, emphasis, code blocks and tables.
Printed raw, `##`, `- `, `**` and fences crowd the line and the operator reads markup instead of
content. The TUI builds offline from `vendor/` (`observatorio/scripts/go.sh`, `GOPROXY=off`), uses only the
16 ANSI colours so the terminal's own palette decides light or dark, and its tests run without a
TTY; any renderer has to fit those three constraints.

## Decision
We will render model text with `github.com/charmbracelet/glamour` (v1.0.0, vendored), the
markdown renderer of the same Charm family as bubbletea and lipgloss.

- Only model text goes through it: assistant replies and the task in the "conversa" tab, the
  output and assistant messages in the payload screen. Tool arguments, results and system prompts
  stay raw text.
- The style is our own (`markdownStyle` in `observatorio/tui/markdown.go`): ANSI colours 0–15,
  no document foreground or background, no `#` prefixes on headings, `•` for bullets. We never
  use `WithAutoStyle`, which queries the terminal background and would block tests; the colour
  profile is lipgloss's (`NO_COLOR` and non-TTY output drop the colours).
- Text is sanitised (`sanitizePayloadText`) before rendering, so only glamour emits escape
  sequences; output wraps at the frame's inner width and is cached by profile, width and text.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Keep raw text | The reason for this change: long reviews and reports stay hard to scan, with markup taking the place of structure. |
| Hand-written renderer for headings, lists and emphasis | Markdown has many edge cases (nested lists, tables, fences, inline code inside emphasis); writing and testing a parser is weeks of work for a worse result, and it would be another module to keep in sync with what models produce. |
| Another Go markdown-to-ANSI library | None is maintained alongside lipgloss; glamour shares its terminal and width handling (`x/ansi`, `termenv`), so widths measured by the TUI match the rendered lines. |

## Consequences
- Model reports and reviews read as formatted text in both the payload screen and the
  "conversa" tab; one function (`renderMarkdownLines`) serves both.
- Cost: the vendored tree grows (glamour, goldmark, chroma, bluemonday and their dependencies,
  about 8 MB more in `vendor/`), and lipgloss moves to the pseudo-version glamour requires. Rendering
  is slower than raw wrapping, hence the cache.
- Search in the payload screen matches rendered lines (markup removed), not the raw markdown;
  copying (`y`) still copies the original text.
- Reversal is cheap: drop the import, make `renderMarkdownLines` wrap raw text and run
  `go mod tidy && go mod vendor`. Revisit if glamour stops being maintained, if the vendored size
  becomes a problem, or if model output stops being markdown.

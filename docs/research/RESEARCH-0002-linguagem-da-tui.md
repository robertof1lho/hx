# RESEARCH-0002 — Is it worth building the SPEC-0003 TUI in C/C++ (or another low-level language)?

- **Status:** done
- **Date:** 2026-09-01
- **Question:** to make the interactive `hx` as light as possible, does it pay off to write the
  TUI in C/C++/Rust/Go instead of Python (`prompt_toolkit` + `rich`, as SPEC-0003
  proposes)? What libraries exist?
- **Method:** web research (2026-09-01) + reading SPEC-0003 and `config.toml`/`pyproject.toml`.

---

## 1. Direct answer

**It does not pay off, for this harness.** Writing the TUI in a compiled language optimizes an
axis — startup in ms, RAM in MB, binary size — that the LLM's latency (seconds
per turn) makes invisible, and charges a high price: a process boundary (IPC) that
breaks the architecture already decided in SPEC-0003.

It only makes sense if the decision is to rewrite **the whole kernel** in a compiled language
(the path the OpenAI Codex CLI took — "codex-rs"). Then the TUI comes along and the language
is already chosen (Rust + `ratatui`, or Go + Bubble Tea). That is another project: it throws
away the Python kernel, the ADRs, the 112 tests, SPEC-0001/0002.

---

## 2. Repository context that weighs on the decision

- `pyproject.toml`: `dependencies = []`. **Pure stdlib** core. `prompt_toolkit`/`rich`
  go into the optional `[interactive]` extra (SPEC-0003 D6) — headless/CI keeps zero
  dependencies.
- SPEC-0003 **D1**: the workload is **99% I/O-bound** (waiting on the LLM and subprocesses). That was the
  reason for choosing threads, not asyncio.
- SPEC-0003 **D2/D3**: the TUI is a **presentation layer** that consumes *live Python
  objects* — `AgentSession.send()`, the `Channel` (`queue.Queue`), the `EventLog` subscription,
  the `on_chunk` streaming callback, the cancel `threading.Event`, the steering
  `queue.Queue`. All in the same process, sharing threads and mutable state with the kernel.
- SPEC-0003 section 4: the TUI is Claude Code-style scrollback — **no** full-screen, mouse
  or panels (Textual is explicitly out of scope).

The TUI's real work: read a prompt line, start a worker thread that calls
`AgentSession.send()`, drain a queue of events/chunks, print with `rich` under
`patch_stdout()`. It is a thin shell on top of in-process Python objects.

---

## 3. Why C/C++ does not pay off here

### 3.1 The IPC tax

A TUI in C/C++/Rust does **not** call `AgentSession.send()` or subscribe to the `EventLog`
directly — they are Python objects. It would have to split into two processes (Python engine +
native frontend) speaking a JSON protocol over stdio/socket, LSP-style. That is a
new boundary, "expensive to reverse" (the kind the ADR process exists to stop),
and it makes SPEC-0003's wiring diagram (section 3) evaporate.

### 3.2 It optimizes the wrong axis

| Metric | Python + `prompt_toolkit`/`rich` | Native TUI |
|---|---|---|
| Cold start | ~30–120 ms (interpreter 8–100 ms + imports) | <5 ms |
| RAM (process) | ~40–70 MB RSS | ~3–8 MB |
| Binary | ~15–30 MB (with deps) | ~1–5 MB |
| **Latency per turn** | **seconds (LLM round-trip)** | **seconds (LLM round-trip)** |

It is a long-session REPL: startup is paid **once per session**, then it stays there for
minutes. 100 ms and 50 MB are noise next to a call to `gpt-5.5`. It is the same reasoning
as SPEC-0003 D1.

### 3.3 It loses the "zero-dependency core" property for nothing

Today: `pip install` + optional extra. Native means per-platform binaries
(win/mac/linux × arch), a build toolchain, cross-compiling, code signing on
macOS/Windows. It goes against the repo's "hand-built, stdlib, one `pip install`" aesthetic.

### 3.4 `prompt_toolkit` + `rich` is already the tested choice for this format

- **Aider** (Python; `prompt_toolkit` + `patch_stdout()` + threads) is the reference that
  SPEC-0003 itself cites for the concurrency pattern (section 12).
- **Claude Code** and **Gemini CLI** use **Ink** (React/TS) — also non-native.
- The only one that went native was **Codex CLI** (Rust + `ratatui`), and it was a **rewrite of the
  whole agent** ("codex-rs"), aiming at a zero-dependency install of a product for
  millions — a different problem from a personal harness.

---

## 4. When it would make sense

| Scenario | Indicated stack |
|---|---|
| Rewrite **the whole harness** in a compiled language (like codex-rs) | Rust + `ratatui` + `crossterm` + `reedline`; or Go + Bubble Tea |
| Only want **a single binary with no runtime** to distribute | Solve it in packaging: **PyInstaller / Nuitka** (one-file ~10–20 MB) — do not rewrite the TUI |
| The TUI becomes truly graphical (sixel, video, complex layout) | **notcurses** (C) — but SPEC-0003 explicitly rejects this |

---

## 5. Library landscape

### C
| Lib | Profile |
|---|---|
| **ncurses** | Standard, portable via terminfo. 20k+ LOC, dated API, weak Unicode. |
| **termbox2** | Minimalist, no deps beyond libc, lean API, 32-bit color, grapheme clusters. Good for cell-based UI from scratch. |
| **notcurses** | Maximalist: multimedia, threads, vivid color, best possible Unicode. Overkill for scrollback; heavier dep. "Not a drop-in curses replacement." |

Line editing only (what SPEC-0003 really needs on the input side):
| Lib | Profile |
|---|---|
| **linenoise** | ~800 LOC, 2 files, BSD. Used in Redis/MongoDB/Android. Basic history + completion. |
| **replxx** | C++ core, C API compatible with linenoise. UTF-8, syntax highlight, hints, **Windows**. |
| **isocline** | Pure C (no C++ runtime), Linux/mac/Windows, multi-line + completion. From the Koka compiler. |

### C++
| Lib | Profile |
|---|---|
| **FTXUI** | Functional style à la React, UTF-8, mouse, WASM target. The main modern C++ one. |
| **ImTui** | Dear ImGui rendered in the terminal; immediate mode. |
| **cpp-terminal** | Light, no ncurses dep. |

### Rust (if it ever goes native)
| Lib | Profile |
|---|---|
| **ratatui** | De facto standard (fork of tui-rs). Immediate-mode, sub-ms redraw, huge ecosystem (`awesome-ratatui`), v0.30 with `no_std`. It is what **Codex CLI** uses. |
| **crossterm** | Cross-platform terminal backend (ratatui's usual partner). |
| **reedline** | Nushell's line editor — the "prompt_toolkit of Rust". |

### Go (native, simpler than Rust)
| Lib | Profile |
|---|---|
| **Bubble Tea** (Charm) + Lip Gloss + Bubbles | Elm architecture; fastest path to a polished result. v2 close to release. |
| **tview** / **tcell** | More traditional widget toolkit. |

### Zig
| Lib | Profile |
|---|---|
| **libvaxis** | Modern, good Unicode, active. Young ecosystem. |

---

## 6. Recommendation

**Keep SPEC-0003: `prompt_toolkit` + `rich`, Python, in-process.** It is the right choice
for a Python harness whose bottleneck is the network. "Light" here is a non-goal chasing
milliseconds and megabytes that the LLM round-trip makes invisible, at the cost of an
IPC boundary that breaks the spec's whole architecture.

If "light" means "a single binary without installing Python", tackle it in packaging
(PyInstaller/Nuitka), not in the TUI's language.

Only reopen the question together with a decision to rewrite the kernel in Rust/Go — and then the
TUI comes as a bonus (`ratatui` / Bubble Tea). That would deserve its own ADR.

---

## 7. Sources

- glukhov.org/developer-tools/comparisons/tui-frameworks-bubbletea-go-vs-ratatui-rust/
- blog.tng.sh/2026/03/go-vs-rust-for-tui-development-deep.html — "Go vs Rust for TUI Development", Mar/2026
- codex.danielvaughan.com/2026/03/28/codex-rs-rust-rewrite-architecture/ — "How OpenAI Rewrote Codex CLI in Rust"
- github.com/openai/codex/discussions/1174 — "Codex CLI is Going Native"
- github.com/ratatui/awesome-ratatui · github.com/rothgar/awesome-tuis
- github.com/dankamongmen/notcurses · github.com/termbox/termbox2
- github.com/antirez/linenoise · github.com/daanx/isocline · github.com/AmokHuginnsson/replxx
- alternativeto.net/software/ftxui · alternativeto.net/software/ratatui
- news.ycombinator.com/item?id=16978932 — "Python startup time: milliseconds matter"
- gregoryszorc.com/blog/2019/01/10/what-i've-learned-about-optimizing-python/
- youngju.dev/blog/culture/2026-05-14-...-terminal-ui-renaissance-deep-dive-2026.en
- jakegoldsborough.com/blog/2026/rewriting-claude-code-in-rust-part-3/

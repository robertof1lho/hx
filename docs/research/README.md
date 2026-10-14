# docs/research — deliberations and research

Investigation notes that **inform** decisions, but are not the decision itself.

- A research note answers a question ("can we use X?", "is Y worth it?") with
  traceable sources. It commits to nothing.
- When a research note leads to a choice that is expensive to reverse, the choice becomes an
  **ADR** (`docs/adr/`), which may cite the research. When it leads to building something,
  it becomes a **SPEC** (`docs/spec/`).

## Convention

`RESEARCH-NNNN-slug.md`, sequential numbering. Header in the house style:
`Status`, `Data`, `Pergunta`, `Método`. Density over coverage; every
claim with a source; fact separated from inference; a final `Fontes` section.

## Index

| # | Topic | Status | One-line conclusion |
|---|---|---|---|
| [0001](RESEARCH-0001-gemini-student-como-backend.md) | Student Gemini quota as a model backend (CLIProxyAPI / Antigravity) | done | Only helps if the offer is AI Pro (US); AI Plus unlocks almost nothing; every OAuth path through a proxy carries a high risk of the Google account being banned. |
| [0002](RESEARCH-0002-linguagem-da-tui.md) | Build the SPEC-0003 TUI in C/C++/low level? | done | No — it optimizes ms/MB that LLM latency hides and forces an IPC boundary. Keep `prompt_toolkit` + `rich`. |

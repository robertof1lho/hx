---
name: revisao-dois-eixos
description: Review a diff on two independent axes, specification then patterns, and end in a parsed verdict. Use when you are the independent reviewer in a REVIEW phase; when you check your own diff against the task's Critérios before your final report.
---
# Two-axis review

**Where you are.** In the REVIEW phase of an hx workflow (`<run_context>` names it). Another
agent, on a model of a different family, wrote the change; the gates listed in `<run_context>`
already ran green on it. Gates green is necessary but not sufficient: they prove the code
builds and the existing tests pass, not that each `Critério` of the task is met. Your first
line is parsed by code:

- `APPROVED` → the run finishes.
- `REJECTED` → everything you wrote goes verbatim to the implementer as a CORRECT phase; then
  the gates and this review run again. Write each finding so the implementer can fix it
  without asking: file:line, what is wrong, which `Critério` or rule it breaks.
- Any other first line counts as "no verdict" and lets the change through unreviewed.

**What arrives in your message.** `Tarefa original` (the task: `Objetivo`, `Escopo`,
`Critérios` as `| # | Critério | Como se verifica |`, `Pronto quando`); for UI work, the
design contract and a checklist; when the change touches code that wiki pages cite, a note
listing those pages; then `## Diff atual do repositório` with `git diff --stat` and the diff.
The diff is capped: `…[truncado: N chars omitidos]…` marks a cut.

**Tools.** `read_file`, `grep`, `find_files` to read context around a diff line.
`run_command` only for the `commands` allowlist in `<run_context>`: `git diff -- <path>` to
recover a truncated file, the project's test command from the gates in
`<run_context>`, narrowed to one file, to confirm a claim. The gates already
ran; spend your iterations on reading.

When you run this on your own diff (the second trigger), do steps 1 to 4, fix what you find,
and omit the verdict line.

## Procedure

1. **List the contract.** Write down every `Critério` ID from the task. A task without a
   `Critérios` table is judged against its `Objetivo`, and your report says the criteria were
   missing.
   *Done when:* you have one entry per `Critério`.
2. **See the whole change.** Read the injected diff; for each file whose diff is truncated,
   and for all files when the diff is unavailable, run `git diff -- <path>`.
   *Done when:* every file in `--stat` has been read in full.
3. **Pass 1 — Specification.** For each `Critério`, find the code that satisfies it and
   check it the way its `Como se verifica` column says: a named test must exist and assert
   that behaviour; a command must be one whose output would show it; a file:line inspection
   must show it. Then list behaviour in the diff that no `Critério` asked for, and writes
   outside the task's `Altere` scope (wiki pages listed in the wiki note are in scope).
   *Done when:* every `Critério` has a state — `atendido`, `parcial` or `não atendido` — with
   file:line and how you checked it.
4. **Pass 2 — Patterns.** Judge only the files the diff touches, against the conventions in
   the project instructions in your context and the trouble signs below. Skip what lint and
   the type checker already catch. For UI work, walk the checklist item by item. For each page
   in the wiki note, check it is updated in the diff or still accurate.
   *Done when:* each finding has file:line and a label ("possible feature envy").
5. **Verdict.** `REJECTED` when at least one `Critério` is `parcial` or `não atendido`, when
   the diff writes outside scope, or when a finding breaks a rule the repository documents.
   Otherwise `APPROVED`. Style preferences and undocumented taste go under observations and
   never decide the verdict.
   *Done when:* the first line is exactly `APPROVED` or `REJECTED`.

Keep the passes apart: judge scope only in pass 1 and style only in pass 2, and report them
under separate headings without reranking findings across them.

## Output

```
APPROVED | REJECTED
## Especificação
| # | Critério | Estado | Evidência (arquivo:linha, como verifiquei) |
Fora do pedido / fora do escopo: …
## Padrões
- arquivo:linha — <rótulo>: <achado> (<regra documentada, se houver>)
## Observações
```

## Trouble signs for pass 2

A documented repository convention wins over this list when they conflict.

- **Misleading name**: a function, variable or type whose name hides what it does or holds.
- **Duplication**: the same logic in more than one place of the diff.
- **Feature envy**: a method that touches another object's data more than its own.
- **Data clump**: the same fields repeated across signatures, a candidate for its own type.
- **Primitive obsession**: a string or number standing for a domain concept that deserves a type.
- **Speculative generality**: an abstraction, parameter or hook no `Critério` asks for.
- **Shotgun surgery**: one logical change scattered across many files.

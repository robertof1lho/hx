# Implementation task template

Single source of the format of a task given to an agent: subagent prompt, `hx run
"<task>"` and `hx run --ui`. A task is text for a model, so it is written fully in English,
headings included (`.ai/PROMPTING.md`). It mirrors the specs' acceptance criteria: the agent
receives the same verifiable contract the spec defines, with the rows of the spec's
`| # | Criterion | How to verify |` table copied under the same header.

The profiles in `.ai/agents/` treat the **Criteria** section as the definition of done and the
**Scope** section as the write perimeter. That is why both are required.

## Format

```markdown
## Goal
One sentence: the observable result the task delivers.

## Context
- Starting files (exact path): where the relevant code lives.
- Source spec/ADR, if any (path only — the agent reads it).
- What is already known: observed deviations, with file:line.

## Scope
- Change: <files or directories>.
- Read: <what serves as reference>.
- Keep: <what another work stream or decision owns>.

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| C1 | <behavior or property> | <named test, command, or file:line inspection> |

Inherit the spec's IDs when the task implements one (F28, D11…); create local IDs only
for criteria the spec does not have.

A task that implements a spec: pass `hx run --spec SPEC-NNNN` and include the criterion
`| W1 | SPEC-NNNN leaves 'proposed' with evidence | wiki-regressao gate green |`; the harness
requires the spec to close, and the pages that cite the changed code go to the reviewer.

## Done when
- Every criterion has a state: **done** (file:line + how it was verified) or **already
  met** (file:line that shows it).
- Gates green: <commands, e.g. `bun run check`>.

## Report
Table criterion → state → evidence; files changed; assumptions.
```

## Writing rules

- **Verifiable criterion:** each row says how to prove it — a named test, a command with its
  expected output, or file:line. "Improve accessibility" is not a criterion; "the progress bar
  exposes `role=progressbar` with `aria-valuenow`" is.
- **Scope in the positive:** say what to change (**Change**) and what stays (**Keep**); the
  agent writes inside the **Change** perimeter.
- **Context points, it does not copy:** the path of the spec, of the design contract or of the
  code. hx already injects `AGENTS.md`, `CONTEXT.md` and, with `--ui`, `.ai/design.md`;
  repeating that content in the task creates two sources for the same rule.
- **Known deviations with file:line:** they shorten exploration. Without them, the agent
  spends its budget searching.

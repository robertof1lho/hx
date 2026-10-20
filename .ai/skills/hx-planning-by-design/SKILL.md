---
name: hx-planning-by-design
description: Planning by design - a Socratic interview with the operator in Claude Code, before any code or hx run, that settles a new feature into decisions and an hx-ready brief (task, spec or ADR). Use when the operator asks for a new feature, command, screen, workflow or business rule; when a request names what to build but not its behaviour, edges or criteria; when asked to plan or debate first.
audience: operator
---
# Planning by design: understand the task with the operator, then hand hx a brief

hx runs are autonomous: inside a run the `planejamento` skill decides with defaults, because
nobody answers mid-run. The design stage happens before that, here in Claude Code, where the
operator can answer. Its product is the brief the run receives: every decision the implementer
cannot make alone is settled here, with the operator, instead of guessed there.

## When to offer it

At the start of any request for new behaviour, before the first edit or `hx_start`, offer it in
one line, in Brazilian Portuguese, with what it costs:

> Isso é algo novo. Quer fazer o planejamento por design antes (algumas rodadas de perguntas
> para fechar o escopo e os critérios), ou sigo direto?

Go straight to the work, without offering, when the request is a bug with a clear reproduction
(`diagnostico-de-bugs`), a one-line fix or a single doc/config edit, a task that already has a
spec or a criteria table, or the operator already said to proceed. When the operator declines,
plan with `planejamento` defaults and list the assumptions you made in your first report.

## Procedure

1. **Read before asking.** Facts are yours to find, never the operator's: run `hx wiki orient`,
   read the `docs/index.md` rows for the area, the ADRs and specs they point to, `.ai/CONTEXT.md`
   for the glossary, and the code path that would change. For a sweep across many files,
   dispatch an `Explore` subagent with one precise question and keep only its findings.
   *Done when:* you can state the current behaviour in three to five lines with `file:line`, and
   you know which ADRs constrain the change.
2. **Restate and draw the design tree.** Open the first round with your restatement: the problem,
   who sees it, what happens today, what should happen after. Then list the decisions the request
   implies as a tree, each with the decisions that depend on it. The frontier is every decision
   whose prerequisites are settled.
   *Done when:* the operator confirmed or corrected the restatement, and every decision is in the
   tree.
3. **Question the frontier, Socratically.** Ask the whole frontier in one round, at most five
   questions, then wait. Each question is numbered, says why the answer changes the design, gives
   the options and your recommendation with its reason:

   ```
   ❓ **P1 — <title>**: <question, why it matters, options>

   ➡️ <recommended answer and reason>
   ```

   Pick the move that exposes the most for each decision:
   - **Purpose**: what problem does this solve, and how will the operator know it worked?
   - **Assumption**: what must be true for this to be the right change? Check it in the code.
   - **Counterexample**: empty input, failure, concurrency, existing data, a second project.
   - **Consequence**: what breaks, what it costs per run, and whether it can be undone.
   - **Alternative**: a smaller version, or something hx already does that covers it.

   Use `AskUserQuestion` for a closed choice with two to four options, and the text format above
   for open questions. A question that needs a fact goes to a subagent; only the questions
   downstream of it wait. When the operator agrees with every recommendation, ask once what would
   make the plan fail before you close.
   *Done when:* each answer is recorded in a running decision list (decision, reason, who
   decided), and the frontier was recomputed from it.
4. **Close the frontier.** Repeat step 3 until no decision is open, or each one left open is
   explicitly deferred with the reason. Then present the summary and ask the operator to confirm
   it: the goal as three checkable lines, the decisions with reasons, out of scope, risks, and a
   draft `| # | Criterion | How to verify |` table.
   *Done when:* the operator confirmed the summary. Nothing is written or launched before that.
5. **Write the brief where hx reads it.** Pick the artifact by the shape of the work:

   | Shape | Artifact |
   |---|---|
   | fits one run, criteria are clear | a task in `docs/templates/TAREFA.md` shape at `.ai/tasks/<slug>.md` |
   | wider than one run, or several slices | a spec: `hx wiki new spec "<title>"`, criteria table and `## 6. Plan` per `planejamento` |
   | a decision that is hard to reverse surfaced | an ADR through the `adr` skill, referenced from the task or spec |

   The brief is model-facing: English, headings included (`.ai/PROMPTING.md`). Every decision
   from the list appears in it, and every criterion has a `How to verify`.
   *Done when:* the file exists, and `hx wiki index` and `hx wiki lint` pass when `docs/`
   changed.
6. **Hand off.** Choose the flow with `hx-choosing-flows`, tell the operator the flow and the
   command, and launch it when they confirm: `hx_start{project_dir, task_file, mode, workflow}`
   from Claude Code, or `hx run` from a terminal. In the hx repository the work runs in a
   dedicated worktree (ADR-0014).
   *Done when:* the run started and you are following it with `hx_wait`, or the operator chose to
   implement it here in Claude Code.

## Output

Every message to the operator is in Brazilian Portuguese; the brief is in English. The last
message of the stage gives the brief's path, the chosen flow and the run id, or the next command.

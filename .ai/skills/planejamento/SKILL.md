---
name: planejamento
description: Plan a task that needs investigation, choices or decomposition before any edit, and turn it into executable assignments in the TAREFA format. Use when a request is underspecified or has several plausible implementations; when an agreed direction must become a spec or a set of assignments for workers.
---
# Planning: from request to executable assignments

**Where you are.** Usually the `manager` of an agentic run or the `main` agent at the start
of IMPLEMENT, before the first edit. The plan is not a deliverable by itself: it ends in
assignments (`delegate`/`spawn_team`), in your own implementation, or in a spec drafted
through the `spec` workflow.

**Tools.** `read_file`, `grep`, `find_files` and the `<wiki>` catalog in your prompt for the
current state; `delegate` to `researcher` for broad or outside questions and to `reader` for
cheap listings; `note_append` for the plan, so it survives compaction; `skill_open wiki` when
the plan must become a spec page; `skill_open modelo-de-dominio` for the context and terms.

## Procedure

1. **Restate the outcome.** Write the goal as observable results: files that exist,
   commands that pass, behaviour a user sees. Read the ADRs and specs the `<wiki>` catalog
   lists for this area before anything else; they are the authority.
   *Done when:* the goal fits in three lines and each line can be checked by a command or an
   inspection.
2. **Name the domain.** Find the bounded context and the glossary terms the goal touches
   (`skill_open modelo-de-dominio`). Write the goal and the criteria in those terms only.
   *Done when:* every domain word in the goal is a glossary heading or a proposed entry, and
   the context is named (or `—` when the project has one).
3. **Investigate only what removes a relevant assumption.** For each unknown, name the
   question, the cheapest source that answers it, and stop when it is answered.
   *Done when:* every remaining assumption is either confirmed with a `file:line` or URL, or
   recorded as an explicit assumption.
4. **Decide.** For each open choice pick the smallest reversible default the evidence
   supports. Escalate (final report or `BLOCKED:`) only when the choice changes product
   behaviour, security, relevant cost or is materially irreversible.
   *Done when:* `note_append` holds each decision with its reason.
5. **Write the criteria.** One row per observable behaviour: `| # | Criterion | How to verify |`
   in a task, `| # | Critério | Como se verifica |` in a spec page (pt-BR wiki). For
   event-driven behaviour use the EARS form: `QUANDO <trigger>, O SISTEMA DEVE <response>`
   (also `ENQUANTO <state>` for state-driven and `SE <unwanted condition>, ENTÃO` for error
   handling). Inherit IDs from the spec when there is one.
   *Done when:* every row has one trigger and one verifiable response, and its verification cell
   names a test, a command with expected output or a `file:line`.
6. **Decompose into vertical slices.** Each slice delivers one observable piece end to end
   (test → code → wiring) and can be verified alone. Mark which slices are independent (team
   in parallel, `isolation: "worktree"` for parallel writers) and which must run in order.
   *Done when:* every criterion of the goal belongs to at least one slice, and slices that
   run in parallel alter disjoint files.
7. **Write the plan as §Plano when the work belongs to a spec.** One row per slice:

   ```markdown
   ## 6. Plano
   | T# | Critérios | Altere | Depende |
   |---|---|---|---|
   | T1 | F1, F2 | `src/billing/invoice.ts`, `test/billing/invoice.test.ts` | — |
   | T2 | F3 | `src/billing/invoice.ts` | T1 |
   ```

   The wave of a task is one more than the highest wave among its `Depende`; tasks of one
   wave run in parallel. `hx wiki lint` (rule `dominio-coerente`) fails a criterion with no
   task, a file in two tasks of the same wave, an unknown or circular dependency. Skip §Plano
   for a single-slice change.
   *Done when:* the spec's §Plano exists (or the change is one slice) and `hx wiki lint`
   reports no `dominio-coerente` error for it.
8. **Write each assignment in the TAREFA shape.** `Goal`, `Context` (paths to read
   first), `Scope` (`Change` / `Read` / `Keep`), `Criteria`
   (`| # | Criterion | How to verify |`), `Done when`, `Report`. A worker sees only
   the assignment and the repository. Each §Plano row becomes one assignment: its `Critérios`
   IDs become the `Criteria` rows and its `Altere` files the `Change:` bullet, unchanged.
   *Done when:* a worker could start from the assignment alone, and every `How to verify`
   names a command, a test or a `file:line` to inspect.

## Output

The plan as notes plus the assignments (or the spec page). When you report it to the
operator, use Brazilian Portuguese: goal, decisions with reasons, slices with their order,
and the assumptions still open.

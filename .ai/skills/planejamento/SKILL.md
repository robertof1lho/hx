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
the plan must become a spec page.

## Procedure

1. **Restate the outcome.** Write the goal as observable results: files that exist,
   commands that pass, behaviour a user sees. Read the ADRs and specs the `<wiki>` catalog
   lists for this area before anything else; they are the authority.
   *Done when:* the goal fits in three lines and each line can be checked by a command or an
   inspection.
2. **Investigate only what removes a relevant assumption.** For each unknown, name the
   question, the cheapest source that answers it, and stop when it is answered.
   *Done when:* every remaining assumption is either confirmed with a `file:line` or URL, or
   recorded as an explicit assumption.
3. **Decide.** For each open choice pick the smallest reversible default the evidence
   supports. Escalate (final report or `BLOCKED:`) only when the choice changes product
   behaviour, security, relevant cost or is materially irreversible.
   *Done when:* `note_append` holds each decision with its reason.
4. **Decompose into vertical slices.** Each slice delivers one observable piece end to end
   (test → code → wiring) and can be verified alone. Mark which slices are independent (team
   in parallel, `isolation: "worktree"` for parallel writers) and which must run in order.
   *Done when:* every `Critério` of the goal belongs to exactly one slice.
5. **Write each assignment in the TAREFA shape.** `Objetivo`, `Contexto` (paths to read
   first), `Escopo` (`Altere` / `Leia` / `Permanece`), `Critérios`
   (`| # | Critério | Como se verifica |`), `Pronto quando`, `Relatório`. A worker sees only
   the assignment and the repository.
   *Done when:* a worker could start from the assignment alone, and every `Como se verifica`
   names a command, a test or a `file:line` to inspect.

## Output

The plan as notes plus the assignments (or the spec page). When you report it to the
operator, use Brazilian Portuguese: goal, decisions with reasons, slices with their order,
and the assumptions still open.

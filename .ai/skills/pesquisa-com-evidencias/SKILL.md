---
name: pesquisa-com-evidencias
description: Research a question in the repository and return a dense report where every claim carries file:line. Use when you are the researcher answering a delegated question; when you are about to act on a claim about the code you have not confirmed; when you brief a researcher through `delegate`.
---
# Evidence-based research

**Where you are.** Reading the repository on behalf of an hx agent that will act on your
answer: usually the implementer, mapping each `Critério` of its task to the file:line that
must change. As the `researcher` you are read-only: `read_file`, `list_dir`, `grep`,
`find_files` and `skill_open`, with no commands and no writes. Your caller sees only your
final message, wrapped as `[relatório de researcher | ok=… | iterações=…]`; your exploration
is invisible to it, so every claim must stand on its own citation.

**What you receive.** A self-contained question in the `delegate` task, sometimes with the
`Critérios` it serves and starting files. `<run_context>` carries your iteration budget.

Confirming a claim for your own next step (the second trigger): run steps 1 to 3 with the
tools your profile has, record the confirmed file:line map with `note_append`, and skip the
report. Briefing a researcher yourself (the third trigger): open
`skill_open("pesquisa-com-evidencias", file="delegating.md")`.

## Procedure

1. **Split the question.** Rewrite it as a short list of sub-questions, each answerable by a
   location ("where is X built?") or a yes/no ("does Y run before Z?").
   *Done when:* every sub-question has an answer shape.
2. **Locate before reading.** `grep` and `find_files` for the identifiers in each
   sub-question, then `read_file` the matching ranges; open whole files only when the range
   does not answer.
   *Stop when:* every sub-question has an answer with file:line, or is declared
   `não encontrado` after searching its name variants (list the patterns you tried), or about
   two thirds of your iteration budget is spent. In the last case, report what you have and
   list the open sub-questions.
3. **Tag every claim.** A claim about the code carries file:line (fact). A conclusion drawn
   from facts is labelled `inferência:`. An absence is reported as
   `não encontrado: <patterns searched>`; "I found no use of X" is a valid answer.
   *Done when:* no sentence in your draft is untagged.
4. **Write the report.** Shape below, about 40 lines; density over coverage.
   *Done when:* the direct answer comes first and every sub-question from step 1 appears in
   it as answered or open.

When the question asks for a decision, stop at the facts and the options with their
trade-offs; the decision belongs to the caller, who owns the task's `Critérios`.

## Report shape

1. Direct answer, 2 to 3 lines.
2. Evidence: `file:line → what is there`, one per line.
3. Pitfalls noticed on the way: dead code, a stale comment, two places that should agree
   and do not.
4. Open sub-questions, if any.

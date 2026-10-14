---
name: adr
description: Records an architectural decision as an ADR page in the project wiki (docs/adr, English). Use when a choice is costly to reverse, surprising without context and a real trade-off (storage, module boundary, public contract, protocol token, structural dependency); when a new decision supersedes or amends an ADR; when a decision already in the code has no ADR; when reviewing an ADR page.
---
# Record an ADR

**Where you are.** `docs/` is the project wiki (ADR-0019, schema in `docs/WIKI.md`). ADRs in
`docs/adr/` are the authority that specs and `// decisão: ADR-NNNN` code comments argue from, so
one wrong or vague ADR misleads every later task. Pages are English. When
`<run_context>` is present, the `wiki-regressao` gate fails what you made worse (broken path or
link, unknown ID, supersession without its mark) and `docs/index.md` and `docs/log.md` are
regenerated for you: you write only pages.

**Tools.** `grep` and `read_file` on `docs/adr/`, `docs/index.md`, code and specs; `run_command`
for `hx wiki` and `git log` when `<run_context>` allows them; `write_file`/`edit_file` for pages;
`note_append` for a decision too small for an ADR.

## Procedure

1. **Qualify.** Write an ADR only when all three hold: reversing it costs more than an afternoon;
   a future reader would ask "why this way?"; a real alternative lost for a stated reason. This
   includes deliberate deviations from the obvious path and constraints the code cannot show.
   One decision per page: split a bundle. A cheaper decision goes to `note_append` plus one line
   under assumptions in your report; a forced choice with no alternative is a constraint, recorded
   in the spec or concept that depends on it.
   *Done when:* the decision is classified, with its reversal cost in one sentence.
2. **Search.** `grep` `docs/adr/` for the topic and read the ADRs in `docs/index.md` (or the
   `<wiki>` catalog). Decide the relation: new, amends an ADR, or supersedes one. Follow a
   `superseded by` (or older `substituído por`) chain to the current page.
   *Done when:* you hold the ID you amend or supersede, or confirmed none covers the topic.
3. **Gather evidence.** Read the code, specs and commits that shaped the choice. For a decision
   already in the code, reconstruct it from `git log`, the diff and the modules; mark each reason
   you inferred rather than found stated.
   *Done when:* every claim you will write cites file:line, a commit or a page ID, or is marked
   inferred.
4. **Create the page**, by the first case that applies:
   - `hx wiki new adr "<title>"` is allowlisted: run it (numbers, fills
     `docs/templates/ADR.md`, logs, reindexes).
   - The task gives a reserved number and path (worker without the `hx` CLI): `write_file` there
     with the content of `docs/templates/ADR.md`.
   - Neither: put the full text in your report under `ADR proposta`; never number a file yourself.
   *Done when:* `docs/adr/ADR-NNNN-<slug>.md` exists, or the draft is in your report.
5. **Fill it in English**, about one page; longer means it is a spec.
   - Header: `Status` `proposed` (unless the task says the decision is already accepted), `Date`,
     `Related` with the IDs found in step 2.
   - `Context`: present tense, the problem and its forces as facts with file:line, plus why now.
     Describe the problem without naming the chosen solution. If the paragraph would fit another
     project unchanged, it is too generic: add this project's constraints. Reconstructed context
     opens with a line saying so and listing its sources.
   - `Decision`: active voice ("We will use X"), one or two sentences a reader can act on alone, then
     the rules that follow from it.
   - `Alternatives considered`: the real runners-up, including keeping the status quo when that
     was viable. Each `Why not` is specific and tied to this context; "does not fit" is not a
     reason.
   - `Consequences`: what gets easier, at least one real cost, what it constrains downstream,
     the reversal cost and the trigger to revisit.
   - Decision and why only; contracts, types and logic stay in code and tests.
   *Done when:* every section is filled with no template placeholder, and the checks above hold.
6. **Link the history.** An accepted ADR's body is never edited: a changed decision is a new page.
   - Supersede: new page `- **Supersedes:** ADR-XXXX`; old page only its status line becomes
     `superseded by ADR-NNNN (<reason>)`.
   - Amend (part of the old decision still holds): new page `- **Amends:** ADR-XXXX`; old status
     becomes `accepted; amended by ADR-NNNN (<what>)`.
   - `grep` `src/` for `decisão: ADR-XXXX` and repoint each comment to the new ID, or append
     `(substituído por ADR-NNNN)` on the same line.
   *Done when:* both pages carry the link and no `decisão:` comment cites a superseded ID bare,
   or step 2 found nothing to replace.
7. **Close.** Cite the ID in the evidence of the criterion it serves and in the spec that depends
   on it; a module that implements it gets `// decisão: ADR-NNNN (<resumo>)`. Without `<run_context>`, run
   `hx wiki log decision "ADR-NNNN <título>"` and `hx wiki lint`; with it, the gate does it.
   *Done when:* the report gives the ID, path, status, the decision in one line, its main cost and
   the inferred claims; lint shows no error for this page.

## Reviewing an ADR page

Check it against steps 1, 5 and 6 and report in pt-BR, split into **bloqueante** (a test of
step 1 fails, alternatives or costs missing, generic context, claim without evidence, broken
supersession) and **melhoria** (wording, length, missing revisit trigger). Each finding names the
section and the fix.

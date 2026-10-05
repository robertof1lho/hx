---
name: adr
description: Record an architectural decision as an ADR page in the hx wiki (docs/adr, pt-BR). Use when the task makes a choice costly to reverse (storage, module boundary, public contract, protocol token, structural dependency); when a new decision replaces an earlier ADR.
---
# Record an ADR

**Where you are.** `docs/` is the project's knowledge wiki (ADR-0019, schema in
`docs/WIKI.md`). ADRs in `docs/adr/` are the authority that specs and code comments argue
from. Pages are written in Brazilian Portuguese. Inside a run the `wiki-regressao` gate lints
the pages you add or touch (header bullets, links, the ID a `substituído por` points to), and
the reviewer receives the pages that cite the code you changed. The harness owns
`docs/index.md` and `docs/log.md`; you write only the page.

**Tools.** `grep` and `read_file` to search `docs/adr/` and `docs/index.md`; `run_command`
for `hx wiki` commands when the `commands` allowlist in `<run_context>` includes them;
`write_file` and `edit_file` for the page; `note_append` to park a decision too small for an
ADR.

## Procedure

1. **Qualify the decision.** It becomes an ADR when reversing it costs more than an
   afternoon: storage, module boundary, public contract format, protocol token, structural
   dependency. A cheaper decision goes to `note_append` and one line under assumptions in your
   report.
   *Done when:* the decision is classified, with the reversal cost in one sentence.
2. **Search before creating.** `grep -ri "<topic>" docs/adr` and read the ADRs section of
   `docs/index.md`.
   *Done when:* you have either the ID of an ADR this one amends or supersedes, or confirmed
   none covers it.
3. **Create the page**, by the first case that applies:
   - `hx wiki new adr "<título em pt-BR>"` is allowlisted: run it. It numbers the file, fills
     `docs/templates/ADR.md` and registers the page.
   - The task gives a reserved number and path (curator worker without the `hx` CLI):
     `write_file` there with the content of `docs/templates/ADR.md`.
   - Neither: put the full ADR text in your final report under `ADR proposta` for the
     operator to create. Number a file only through one of the two cases above.
   *Done when:* `docs/adr/ADR-NNNN-<slug>.md` exists, or the draft is in your report.
4. **Fill it in pt-BR**, under a page. Keep the header bullets `Status` (`proposta`), `Data`
   and `Relacionados`. `Contexto`: the forces, as facts with file:line. `Decisão`: active voice
   ("Usaremos X") and the rules that follow from it. `Alternativas consideradas`: each with
   why not. `Consequências`: what gets easier, what gets harder, the reversal cost, and the
   trigger to revisit.
   *Done when:* every section has content and no template placeholder remains.
5. **Supersede when replacing.** New page: `- **Supersede:** ADR-XXXX`. Old page: status
   `substituído por ADR-NNNN`; the old page stays.
   *Done when:* both pages carry the link, or step 2 found nothing to replace.
6. **Close.** Cite the ADR ID in the evidence of the `Critério` it serves and in the spec
   that depends on it. Outside a run, run `hx wiki lint`; inside a run, the `wiki-regressao`
   gate runs it after you.
   *Done when:* the ID appears in your report and lint shows no error for this page.

---
name: pesquisa-com-evidencias
description: Discipline for investigating a question and returning a dense, verifiable report. Use before acting on something you have not confirmed in the code.
---
# Evidence-based research

The value of research is compression: spending tokens exploring in order to return a
few reliable lines. Whoever receives the report does not see your exploration history
— only the final text. That is why every claim must be traceable.

## Rules

- **Cite file and line** for everything you assert about the code. A claim without
  `file:line` is an assumption, not a finding — mark it as such.
- **Didn't find it? Say so.** "I found no use of X in the repository" is a valid and
  useful answer. Speculating instead of admitting the gap contaminates whoever trusts
  the report.
- **Separate fact from inference.** "Module A imports B (a.py:12)" is fact. "This
  suggests A depends on the same version of B" is inference — label it as such.
- **Density matters more than coverage.** A ~40-line report that answers the exact
  question is worth more than a complete, generic survey.

## Output format

1. Direct answer in 2-3 lines.
2. Evidence: list of `file:line → what is there`.
3. Pitfalls or inconsistencies noticed during exploration (dead code, outdated
   comment, two places that should agree and do not).

If the question asks for a decision (not just a fact), stop at the fact and the
options — the decision itself belongs to whoever has the context to bear its
reversal.

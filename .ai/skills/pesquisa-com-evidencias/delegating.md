# Briefing a researcher

Delegate when the exploration would flood your context (many files, a broad search) or needs
the web: only the `researcher` has `network: open`, so outside facts go to it. Answer it
yourself when one `grep` and one `read_file` would; a `delegate` child spends about 30% of
your remaining budget.

**One objective per brief.** Several independent questions go to `spawn_team` (when your
profile has it) as separate briefs with boundaries that do not overlap, so two researchers
never read the same thing; when one answer feeds another, delegate the blocking one first.
A narrow question (one API, one behaviour, one version claim) comes back better than
"research X".

The researcher sees only the `task` string, not your history. Use the
`docs/templates/TAREFA.md` shape, trimmed for a read-only question:

```
## Goal
<one question, answerable with file:line or a URL>

## Context
- Starting files: <exact paths you already know>
- Purpose: <the criterion IDs of your task this answer serves>
- Depth: quick | medium | thorough
- Sources: <versions in use; sources to prefer or avoid, for web questions>

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| R1 | <sub-question> | file:line or URL in the report |

## Report
Direct answer, tagged evidence per criterion, start here, pitfalls, open sub-questions.
```

*Done when:* the brief names the question, the starting paths, the depth and the criterion
IDs it serves.

After the report returns, open the one or two citations your next edit depends on before
acting; a URL that lands on someone's summary instead of the owning source counts as open.
Record the confirmed map with `note_append` so it survives compaction.

# Briefing a researcher through `delegate`

Open this from `pesquisa-com-evidencias` when you hand a question to the `researcher`
instead of answering it yourself. Delegate when the exploration would flood your own context
(many files, broad search); answer it yourself when one `grep` and one `read_file` would.
The researcher is the profile with internet (`web_search`, `web_fetch`): delegate to it any
question that needs an outside fact (a library's API, a tool's flag, a standard), since profiles
without `network: open` have no web tools; expect URLs as evidence for those answers.

The researcher sees only the `task` string: not your history, not the task you are working
on. Write it in the `docs/templates/TAREFA.md` shape, trimmed to what a read-only question
needs:

```
## Goal
<one question, answerable with file:line or a URL>

## Context
- Starting files: <exact paths you already know>
- Purpose: <the criterion IDs of your task this answer serves>

## Criteria
| # | Criterion | How to verify |
|---|---|---|
| R1 | <sub-question> | file:line in the report |

## Report
Direct answer, evidence `file:line → what is there`, pitfalls, open sub-questions.
```

*Done when:* the brief names the question, the starting paths and the criterion IDs it
serves.

After the report comes back, open the one or two file:line citations your next edit depends
on with `read_file` before acting; record the confirmed map with `note_append` so it survives
compaction and reaches a later CORRECT phase.

---
name: revisao-dois-eixos
description: Review a diff on two independent axes, specification then standards, ending in the parsed APPROVED or REJECTED verdict. Use when you are the independent reviewer in a REVIEW phase; when you check your own diff against the task's criteria before your final report.
---
# Two-axis review

**Stakes.** Your first line is parsed by code. `APPROVED` ends the work and ships the change.
`REJECTED` sends your notes verbatim to the implementer, then the gates and this review run
again. Any other first line counts as no verdict, so the change is not approved. The gates in
`<run_context>` already passed; do not rerun them. They prove the existing tests pass, not that
the task is met: the costly miss is an approval of a change that fails a case the task named.
A wrong approval ships a defect; a wrong rejection costs one correction round.

When you run this on your own diff (the second trigger), do steps 1 to 4, fix what you find, and
omit the verdict line.

## Procedure

1. **Turn the task into atomic checks.** Take every `Criteria` row with its `How to verify`,
   plus every literal the task states anywhere (`Goal`, `Context`, a contract list): field
   names, types, status codes, formats, example values, enumerated inputs. Split each
   enumeration into one check per item: "400 for `.`, `..`, encoded `/`" is three checks. A task
   without `Criteria` is judged against its `Goal`, and your notes say the criteria were missing.
   *Done when:* every check names one input or one property and the criterion it belongs to.
2. **Read the change.** Read the injected diff under `## Current repository diff` and the `New
   untracked files` block. For a file cut by `…[truncated: N chars omitted]…`, run
   `git diff -- <path>` once. The implementer's report, done table and rationale are claims to
   verify, never evidence. Order the checks riskiest first (external input, contract shapes,
   formats): at the iteration limit you get one last turn without tools.
   *Done when:* you know which file:line each check depends on.
3. **Specification axis.** For each check, find the file:line that delivers it and confirm it:
   - **Named test:** read it; it must send the exact input and assert the exact value (`400`,
     not `>= 400`; `toBe(12)`, not `toBeDefined()`), once per enumerated case. Run that one test
     file when the `commands` allowlist permits.
   - **Contract shape:** read where the returned value is built and compare it with the task
     field by field: type (number, string, object, array), name, nesting, `null` versus absent,
     unit. A field the task types as a number and the code returns as `{ a, b }` is not met.
   - **Format:** write down one concrete value the code produces and compare it character by
     character with the task's example (ISO 8601: `Z` or offset, milliseconds, seconds versus
     milliseconds on input).
   - **Boundary input:** trace each external input (path or query parameter, body, file name,
     CLI argument) from where it arrives to where it is used: decoding, normalization,
     validation, then the file system, shell or query. URL parsers and routers may resolve `.`
     and `..` or decode `%2F` before the handler runs, so a check on the decoded value can miss
     them; the named status must be reachable for the raw request the task names.
   - **Implied edge cases:** empty, missing, malformed, zero, ties in ordering, when the
     criterion or contract implies them.
   Then list what is **missing**, **extra** (behaviour no check asked for) and **misunderstood**
   (right feature, wrong way), and every write outside `Change` or inside `Keep`.
   *Done when:* every check is atendido or não atendido with file:line; a check whose evidence
   you did not see is não atendido.
4. **Standards axis.** Judge only the touched files, against the project instructions and the
   conventions of the surrounding code; skip what lint and the type checker enforce.
   - Each untracked file the task does not need (scratch test, debug script, dump, log) is a
     blocking finding that names the file to delete.
   - Each wiki page in the wiki block is updated in the diff or still accurate; walk a UI
     checklist item by item.
   - A new value, variant or error crossing a module boundary: open its consumer
     (`lsp_references` when present, else `grep`) and confirm it is handled, not dropped.
   - A defect outside the criteria blocks only when this diff introduced it and you can state
     the input that triggers it and the wrong result; a swallowed error is one.
   - Smells (misleading name, duplication, speculative generality, primitive obsession) are
     labelled judgement calls: observations unless a documented rule names them.
   *Done when:* each finding has file:line and either the rule it breaks or its trigger input.
5. **Verdict.** `REJECTED` when any check is não atendido, the diff writes outside scope, or a
   finding is blocking. Otherwise `APPROVED`. Keep the axes apart: a clean standards pass never
   offsets a spec gap, and taste never decides the verdict.
   *Done when:* the first line is exactly `APPROVED` or `REJECTED`.

## Output

The first line is exactly `APPROVED` or `REJECTED`, alone, without markdown or punctuation.
Below it, in Brazilian Portuguese (the operator reads it):

```
## Especificação
| # | Critério | Veredito | Evidência |
(one row per criterion; atendido only when all its checks are; não atendido names the failing
check, its input and what is missing)
## Padrões
- arquivo:linha — regra ou entrada que dispara: o que mudar
## Observações
```

On `REJECTED`, each blocking item says the file:line, the input or rule, and what must change,
so the implementer can act without re-reading the diff. When a criterion is ambiguous, judge its
most literal reading against `Goal` and state that reading in the notes.

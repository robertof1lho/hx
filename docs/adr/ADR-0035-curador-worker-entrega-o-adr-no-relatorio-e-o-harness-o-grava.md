# ADR-0035: The curator worker delivers the ADR in its report and the harness writes it

- **Status:** proposed
- **Date:** 2026-10-08
- **Related:** ADR-0016 (worker under jail), ADR-0019 (wiki: the ADR is the authority, supersede rather than delete), ADR-0020 (`spec` workflow)

## Context

In the `spec` workflow, the curator runs as the `wiki-curator` worker (writes only in `docs/**`). The
`adrStep` in `src/workflows/spec.ts` reserved a number and told the worker to write
`docs/adr/ADR-NNNN-<slug>.md` with `write_file`, but `docs/adr/**` is a protected path
(`src/permissions/paths.ts`, hook `.ai/hooks/protected_paths.ts`): the write came back `BLOCKED`.
In run `20261007T105559-261b5e` the curator spent iterations on the blocked ADR, the spec cited an
ADR-0029 that did not exist (`ref-corpo` in `wiki-regressao`) and the ADR draft came out `aceito`.

The protection exists because an ADR is the project's authority (ADR-0019): no agent rewrites an ADR
that has already been written; it changes through supersession.

## Decision

The worker does not gain write access to `docs/adr/`. It returns the ADR in its final report, under `ADR
proposta`, in a single fenced block that opens with `# ADR-NNNN: <título>` at the reserved number. After
the worker finishes (`completed`), the orchestrator (`src/wiki/proposed-adr.ts`, called by
`runCurator`) writes the file to `docs/adr/ADR-NNNN-<slug>.md`:

- only at the run's reserved number, fixed from DRAFT to CORRECT (`state.data.adrReserved`);
- with `Status: proposta` forced, whatever status the curator wrote;
- only if no other file uses the number; the file the run itself wrote may be rewritten
  in a CORRECT. A taken number fails the `adr-proposta` gate;
- a block with another number is ignored.

The spec cites the reserved number. If the ADR is not delivered, the citation falls into
`wiki-regressao`'s `ref-corpo` and the run goes back to CORRECT; the index and the log follow through the wiki closing.

## Alternatives considered

| Alternative | Why not |
|---|---|
| Let the worker create only the file at the reserved number | Opens a protected path to an LLM agent and requires run state inside the hook and the classifier; "create only" breaks CORRECT (the worker could not fix its own ADR) and the `proposta` status would be up to the model. |
| Not reserve a number and leave the ADR only in the report | Leaves the decision outside the wiki and the spec without an ID to cite; a human would have to transcribe it. |

## Consequences

- `docs/adr/**` remains protected for every agent; only the harness's deterministic code creates the
  ADR, without overwriting someone else's page.
- The curator drafts the ADR as text, without a write tool: a malformed block (without the number's
  H1) is simply not written, and the citation in the spec fails validation.
- In the in-process mode (without the worker), the curator keeps creating with `hx wiki new adr`.
- Revisit if a run needs more than one ADR: today only one number is reserved.

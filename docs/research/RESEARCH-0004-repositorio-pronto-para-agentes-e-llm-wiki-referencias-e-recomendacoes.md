# RESEARCH-0004: Agent-ready repository and LLM-wiki: references and recommendations

- **Status:** done
- **Date:** 2026-10-06
- **Question:** what repository, wiki and profile/skill/prompt-writing pattern makes a project started by hx easier and more reliable for agents to implement?
- **Method:** reading the primary sources below (web pages on 2026-10-06) and a read-only audit of this repository (structure, `src/wiki/`, `hx init`, instruction files). Limits: Akita's tags page about Codex returned 404; the ai-jail README and Karpathy's original post on X were not opened (the gist and the search summary stand in for them).

## Findings

**LLM-wiki (Karpathy).** Three layers: immutable raw sources, a wiki compiled by the model and a
schema (CLAUDE.md/AGENTS.md) that disciplines the maintainer. Navigation through `index.md` (catalog by
category with **one summary line per page**) and an append-only `log.md`. Operations: ingest
(one source updates several pages), query (a good answer goes back into the wiki as a page) and lint
(contradiction, stale claim, orphan, gap). Up to ~100 sources the index is enough, without embeddings.
Akita applies the same idea in ai-memory and warns: bad memory does more damage than amnesia — only
durable knowledge, with evidence and review.

**Claude Code and Anthropic.** Context is the scarce resource; give the agent a check it
can run. For each line of CLAUDE.md: "would removing it make Claude make mistakes?"; nothing the code
already says; under 200 lines. Claude Code reads `AGENTS.md` only when there is no `CLAUDE.md` or when
`CLAUDE.md` imports it. Skills: `description` says what it does **and when to use it**; body under
500 lines; references one level deep; scripts for the deterministic parts; evaluations before writing.
Context engineering: the smallest set of high-signal tokens, on-demand retrieval by
identifiers, structured notes, subagents that return only the distilled result. Tools:
few, without overlap, meaningful names, truncate with a hint of the next step, an error that says
how to fix it.

**Matt Pocock (`mattpocock/skills`).** Process skills (to-spec, to-tickets with vertical
slices, triage, implement) and model skills (domain-modeling, codebase-design, tdd,
diagnosing-bugs, two-axis code-review, writing-for-agents). A glossary without implementation,
created on demand; an ADR only for a decision that is hard to reverse, surprising without context and the result
of a real trade-off. Writing for agents: trigger word first, one trigger per branch,
reference pushed behind pointers, a verifiable completion criterion, each meaning in
only one place.

**Fabio Akita.** Remove the confirmation friction from inside the agent, but fence it in at the operating
system (ai-jail). Disposable prototypes in `experiments/`; canonical documentation in
`docs/`; auditing with two models. Clean code for agents: files of 200–300 lines
(maximum 500), names that `grep` finds, tests with a single command and no human setup, comments
that explain the why, CLAUDE.md under 100 lines.

**Standards.** `AGENTS.md` (agents.md, Agentic AI Foundation): overview, build and test,
style, tests, security; the nearest one wins. Codex concatenates from the root down to the cwd with a cap of
32 KiB. spec-kit (constitution → specify → plan → tasks → implement) and Kiro (specs with
requirements/design/tasks; steering `product.md`, `tech.md`, `structure.md`) converge on the
spec → plan → tasks flow. llms.txt: title, summary, lists of links, optional section.

**State of hx before this research** (audit). `hx init` only created `.hx/` and depended on the
release download (private repo → 404); it did not set up a wiki, `AGENTS.md` or a glossary. Three files
competed for the role of instructions (`CLAUDE.md`, .ai/AGENTS.md, README). The wiki index only
had summaries for concepts. The repo carried a copy of 39 third-party skills that hx does not
read, already executed plans (~9,900 lines) and a generic `RELEASE.md`.

## Conclusion

High confidence in the structure recommendations (the sources converge); medium in the measurement ones
(per-skill evals do not exist in hx yet). What was adopted is in ADR-0026: an embedded floor of
profiles and skills, `AGENTS.md` at the root as the single source (`CLAUDE.md` imports it), an `hx init` that
sets up the repository pattern with its own wiki, and an index with one summary line per page.
Left as a queue (concept `fila-de-trabalho`): lint of skills and profiles, per-skill evals,
code→docs links (`// decisão: ADR-NNNN` checked by the lint), `caminho-quebrado` as an error in
new projects, and moving eval baselines out of `docs/`.

## Sources
- https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f
- https://akitaonrails.com/en/2026/06/16/ai-memory-long-term-memory-karpathy-wiki-self-improvement-hermes-projects/
- https://code.claude.com/docs/en/best-practices
- https://code.claude.com/docs/en/memory
- https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices
- https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- https://www.anthropic.com/engineering/writing-tools-for-agents
- https://www.anthropic.com/engineering/building-effective-agents
- https://github.com/mattpocock/skills
- https://akitaonrails.com/en/2026/05/24/akita-ai-tips-toolkit-ai-jail-ai-memory-ai-usagebar/
- https://akitaonrails.com/en/2026/04/20/clean-code-for-ai-agents/
- https://github.com/akitaonrails/ai-jail
- https://agents.md/
- https://github.com/github/spec-kit
- https://kiro.dev/docs/specs/ and https://kiro.dev/docs/steering/
- https://llmstxt.org/

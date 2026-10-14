# ADR-0037: Guided onboarding with hx onboard

- **Status:** proposed
- **Date:** 2026-10-08
- **Related:** ADR-0019 (wiki), ADR-0020 (`spec` workflow), ADR-0026 (embedded floor), ADR-0035 (the harness writes the proposed ADR)

## Context

After `hx init` the person only got a static list ("complete os TODO de AGENTS.md…",
`src/cli-commands/init.ts`). In an ongoing project, someone had to read the code and fill in
AGENTS.md by hand; in an empty directory, there was no path from "I want to build X" to the first
task. The operator also did not know what `[[validation.gates]]` was nor how to edit
`.hx/config.toml`, and had to type `hx init`, then `hx onboard`, then `hx run`. hx's runs
are autonomous and without human approval, but onboarding depends on the person's answers. The
interactive session (`src/orchestrator/interactive.ts`) is the `manager` loop for the TUI, without
stages, completeness gates or structured output; it does not suit a short interview followed
by verified writing.

## Decision

A command `hx onboard [--mode existing|new] [--answers <arquivo>] [--gates]`
(`src/cli-commands/onboard.ts`) that detects the mode, conducts the interview in the terminal, configures the
project on its own and chains ordinary runs. Every message to the person is plain pt-BR; a technical term
only appears explained in the same sentence ("portões (comandos que o hx roda para conferir o trabalho,
como os testes)").

- **Detection.** "Existing" when there is a file other than hx's own (`.hx/`, `.ai/`, `docs/`, AGENTS.md,
  CLAUDE.md, `experiments/`, dotfiles; README/LICENSE do not count) or a commit that touched a path
  outside them. The detected mode is printed with the evidence; `--mode` overrides it.
- **Interview in the CLI, between runs.** The agent returns the questions (with one suggestion each) in the
  `output_schema` JSON; the CLI shows them, reads the answers from the terminal (one line each, empty = the
  suggestion) or from `--answers` (`src/cli-commands/asker.ts`: JSON `{description, answers,
  confirm}`, a JSON array or one per line) and passes them to the next run in the task text. No
  new tool in the kernel: each stage is a run with trace, budget, `hx resume` and
  `hx run --revert`.
- **`onboarder` profile** (`.ai/agents/onboarder.md`) and `onboard` workflow
  (`src/workflows/onboard.ts`), with the stage in the input (`stage`, via `Orchestrator.run(…, {input})`):
  `survey` writes AGENTS.md and `docs/concepts/estado-atual-do-projeto.md` and lists the verification
  commands; `questions` only asks; `foundation` writes the vision SPEC and AGENTS.md and returns
  the stack ADRs, the verification commands and the skeleton task in the JSON. Writing is
  confined per phase (`confineWrites`); `docs/adr/` and `.hx/` remain protected, so the harness
  writes the ADRs (`writeProposedAdr`, always `proposta`). A CHECK in code (AGENTS.md without TODO,
  page, complete SPEC, TAREFA headings, wiki lint) returns the pending items to the onboarder up to the
  correction ceiling.
- **Gates configured by the harness, never only proposed** (`src/cli-commands/onboard-setup.ts`).
  Candidates = the detected stack (`detectStack`) + the onboarder's commands. A
  deterministic floor only accepts a command of a known verification tool (1st word), on one line,
  without chaining or redirecting. The harness runs each one once through the project's backend (jail when
  configured): exit 0 or a real test failure goes in as `[[validation.gates]]`; a missing command
  (127, "command not found", "missing script"…) is left out. Nothing runnable and no gate:
  `[validation] allow_no_gates = true`. Editing the TOML is surgical (one line or blocks at the end,
  checked with `Bun.TOML.parse`); the rest of the file stays as it was. In a new project the
  candidates stay in `.ai/onboard/gates.json` and go in after the skeleton (in the same process, or
  with `hx onboard --gates`).
- **Model.** Before the first run, a minimal call (1 token) to `[models] main`. Without quota,
  a nonexistent or refused model: the harness looks in the service's `/models` for one that answers and
  offers the switch in a question; yes writes `[models] main` to `.hx/config.toml`. A refused key or
  a service that is down stop with a pointer to `hx doctor`. `HX_NO_PREFLIGHT=1` skips the check.
- **Existing project:** survey → gates → interview (3 to 7 questions) → `spec` workflow with the
  curator, which turns the answers into a `proposta` SPEC with the rest as backlog → first
  task (`.ai/onboard/first-task.md`, a TAREFA with the SPEC's criterion rows).
- **New project:** description → questions (up to 8) → interview → foundation (skill
  `projeto-do-zero`) → the skeleton is the first task.
- **Guided chain** (`src/cli-commands/guided.ts`). `hx init` ends by asking (in a terminal)
  "Quer que eu entenda o projeto e configure tudo agora? [S/n]"; yes runs the onboarding in the same
  process. Without a terminal, `--yes` proceeds and otherwise it prints the next command; `--no-onboard` never
  proceeds. `hx` without arguments in a folder without hx offers init + onboarding; in a folder with hx it opens the
  TUI as before. The end of the onboarding shows the first task in one line and asks "Começo agora?
  [S/n]": yes starts the run (simple `implement` flow, with `--spec` in the existing project; the
  `--agentic` manager when the task has 6 criteria or more), no prints the exact command. (Superseded
  by the 2026-10-08 addendum: the end hands the project over to Claude Code.)
- **Answers file and confirmations.** `--answers` also answers the confirmations
  (`confirm.onboard`, `confirm.model`, `confirm.start`, `confirm.setup`). A confirmation missing from the
  file counts as "no": a script never starts a paid run by accident. In the terminal, an empty Enter is
  "yes".

## Alternatives considered
| Alternative | Why not |
|---|---|
| An `ask_user` tool in the agent loop | breaks the premise of an autonomous run, locks `hx_start`/MCP and resume in the middle of a call; the interview between runs gives the same result without touching the kernel |
| Reuse the `manager`'s interactive session (TUI) | no stages nor completeness verification; does not run without a TTY nor with `--answers` |
| Reuse `curator` or `researcher` as the onboarder | the curator writes only `docs/` and does not run tests; the researcher is read-only with network. The onboarder needs AGENTS.md, inspection `run_command` and JSON output |
| Let the model write the gates, or only propose them in the report | the model does not edit `.hx/` (protected) and a gate that does not run fails every run; the person does not know how to edit the TOML. The harness runs and writes them |
| Run the first run without asking | the stack ADRs are still proposals and the run writes code and spends; the question costs one keystroke |

## Consequences

It becomes easy: from `hx` (or `hx init`) to the first run with a filled-in AGENTS.md, a current-state
page, a plan, gates and a working model, without editing config by hand. Onboarding is testable without
a TTY (`--answers`) and with a fake LLM and command executor. It becomes harder: the existing mode
requires git (the `spec` workflow checks scope through it); each stage is a run, so an onboarding
costs two runs besides the first; running the candidate commands takes the time of the test suite.
Revisit if the person needs more than one round of questions, if detection gets monorepos
with only documentation wrong, or when `hx doctor`'s model probe exists (onboarding then
reuses it).

## Addendum (2026-10-08): the end of onboarding hands the project over to Claude Code

**Context.** In real use (`~/finance-plan`) the operator wanted to continue through Claude Code: it converses
and plans, hx executes. The "Começo agora?" kept the person in hx's terminal, and the output of each
stage carried the raw event stream (`  · run_start: {…}`, `  · llm_call: {…}`).

**Decision.**

- **Clean output.** The onboarding stages create the orchestrator with `echo: false`
  (`runOnboard` in `src/cli.ts`): only the progress lines (`▶ … ✓ pronto`) and the questions.
  `--verbose` brings back the raw events. A failure remains on one line, with the run folder and
  `hx resume`.
- **Handover to Claude Code** (`src/cli-commands/onboard-handoff.ts`), in place of "Começo agora?":
  1. The project's `.mcp.json` registers hx's MCP server: the absolute executable in use
     (`process.execPath`; from source code, `bun <hx>/src/cli.ts`) with `mcp --root <projeto>`, and the
     key only by reference (`"env": {"HX_PROXY_KEY": "${HX_PROXY_KEY}"}`, with the variable from
     `[llm] api_key_env`), which Claude Code expands. The value is never written. An existing
     `.mcp.json` is merged (only `mcpServers.hx` changes); an invalid one stays untouched, with a warning.
  2. The orchestrator brief, in English, in `.ai/onboard/claude-code.md`, imported by
     `CLAUDE.md` (`@.ai/onboard/claude-code.md`): the pages created (SPECs and ADRs with their status,
     state page), the backlog, the first task with the `hx_start` ready, how to follow the
     run (`hx_wait`, `hx_status`, `hx_report`, `hx_runs`, `hx_interrupt`), `hx doctor` showing
     the environment ready before the first run, and the rules. The new mode does not start the skeleton
     on its own: it is the first task that Claude Code proposes through `hx_start`. Claude
     Code does not write code without the person asking; a `proposta` page needs approval before
     becoming a basis for work; a run only with the person's ok; conversation in pt-BR.
  3. One question: "Abrir o Claude Code para seguir com o projeto? [S/n]". With yes and `claude` on the
     PATH, hx releases its resource lock (the `hx_start` runs need it), hands over the
     terminal and opens `claude "<prompt>"` in the folder. The prompt asks for the plan summary in pt-BR and the
     proposal to start the first task through `hx_start`, waiting for the ok. Without `claude`:
     instructions, the prompt to paste and the `hx run` for the first task. With no: both
     alternatives. In `--answers` the key is `confirm.claude`; absent counts as "no"
     (`confirm.start` is still accepted and does nothing).
- **`hx onboard --handoff`** redoes only the handover in an already onboarded project; the first task comes
  from `.ai/onboard/first-task.md` or from `.ai/onboard/scaffold-task.md`. In a new project the pending
  gates go into the brief: after the skeleton Claude Code runs `hx onboard --gates`.

**Alternatives.** Keep "Começo agora?" and only print how to open Claude Code (the person
would lose the context the onboarding has just created). Register the MCP in the user scope with
`claude mcp add -s user` (writes outside the project and depends on `claude` being installed). Write the key
into `.mcp.json` (it would leak into the repository).

**Consequences.** `.mcp.json` has absolute paths of this machine: moving hx elsewhere requires
`hx onboard --handoff` again. Without `HX_PROXY_KEY` in the environment where Claude Code runs, the
MCP server starts without a key and the runs fail on the first call to the model (`hx doctor` shows it).

## Amendment (2026-10-09): maximum autonomy for Claude Code

Operator request: Claude Code orchestrates hx without asking for an ok to run, commit or move on to the next task. The brief swaps the "Rules" for an "Autonomy policy": it fixes things on its own (up to 2 attempts per task), decides based on the repository and the wiki and, between two plausible options, through a Claude Code judge subagent; it only stops at what is critical (irreversible, money or external accounts, data leaving the machine, real deploy, security/privacy, contradiction with an accepted ADR). Whatever gets stuck goes to `.ai/onboard/pendencias.md` and is asked at the end, with a recommendation. Claude Code's initial message starts the first task without waiting for the ok.

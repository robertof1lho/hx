# ADR-0024: Auto permission mode: agents decide inside the jail and a deterministic floor

- **Status:** accepted
- **Date:** 2026-10-05
- **Related:** ADR-0006, ADR-0008, ADR-0009, ADR-0016, SPEC-0013 (Q55)

## Context
Operator request (2026-10-05): "Ajuste para os projetos poderem rodar com automode, tem
como fazer isso, fazendo com que comandos destrutivos precisem de permissão." ("Adjust it so projects can run with automode — is there a way to do it, making destructive commands require permission.") The first
design paused the destructive call and waited for a "yes" from the operator per file (`hx
approve`, including via `ssh` when hx runs on a VM). On review, the operator decided:
"Eu não quero ter que aprovar permissões, apenas um automode está bom para mim, os agentes
mais inteligentes deveriam ter a liberdade de rodar os comandos necessários ou autorizar os
comandos necessários para completar tarefas." ("I don't want to have to approve permissions, just an automode is fine for me; the smarter agents should have the freedom to run the necessary commands or authorize the necessary commands to complete tasks.")

Until then there were two positions: `strict` — the `run_command` allowlist (SPEC-0013 Q04) and hooks
that deny (`security_monitor`, `protected_paths`, ADR-0008) — or `--yolo --unsafe-yolo`, which
turns off the allowlist (Q28). A command outside the allowlist came back `BLOCKED: … Ask the human to
authorize it.`, a dead end. And SPEC-0013 listed as a non-goal "an LLM classifier
as the only approval barrier".

## Decision
**`[permissions] mode = "strict" | "auto"`** (default `strict`, same as before) and, per run,
`hx run|resume --permission-mode auto`. In `auto` no human approves anything during the run:
**the barrier is ai-jail (no network, confined writes) plus a deterministic floor; inside
it, the agent decides.** This replaces, for this mode, the non-goal "LLM classifier
as the only barrier": there is no LLM classifier — the floor and the classes are code
(`src/permissions/policy.ts`), and the model's judgment only acts inside them.

Each call is classified, in this order:

1. **Floor — nobody passes, not the manager, not with authorization:** writing or deleting outside the
   project root (a command that is not read-only with an absolute/`..`/`~` path outside it;
   `write_file`/`edit_file` outside it); reading or writing `.env*`, `*credentials*` files,
   `~/.ssh` and the CLIProxy config; `sudo`/`doas`/`su`/`runuser`/`pkexec`; disk and system
   (`mkfs*`, `dd of=`, `fdisk`, `parted`, `wipefs`, `shutdown`, `reboot`, `poweroff`, `halt`,
   `systemctl reboot|poweroff|halt`); `git push --force`/`-f`/`+refspec` and a push to
   `main`/`master`. It holds through wrappers (`env`, `timeout`…) and through `bash -c "<script>"`;
   a command the parser does not read (redirection, `$(`) is scanned piece by piece.
2. **Destructive — only with authority or authorization:** the Q32 families (rm -r/-f,
   kill/pkill/killall, find -delete/-exec), `git push`, `git reset --hard`, `git clean` (except
   `-n`), `git checkout`/`git restore` over many files, `chmod/chown/chgrp -R`, writing to a
   protected path (`config.toml`, `docs/adr/**`, `.git`, `.ai/hooks`, `.ai/*.toml`), a command
   the parser does not read and any `ask` from a hook.
3. **Allowlisted** → runs, as in strict.
4. **The rest** → runs directly.

**Authority.** A profile with `authority: true` in the frontmatter (today only `manager`) runs the
destructive class directly and, in `auto`, receives the `authorize` tool — injected by the
orchestrator, not declared in `tools:`, because it only exists in this mode.

**Manager authorization (a tool, not a synchronous judgment).** A child without authority gets
`BLOCKED: needs authorization from the manager: <motivo>` and reports the exact command in the
final report. The manager decides and calls `authorize(agent, pattern, reason)`; the next
delegation to that agent (or to any, with `*`) passes. `pattern` is the exact tokens of the
destructive part (`rm -rf build`; a trailing `*` frees the rest: `git push origin *`) or
`path:<glob>` for a protected path. A pattern that falls into the floor is refused. It holds until the end of the run.

**Without a manager** (`implement`/`spec` workflow, workers): the destructive call of an agent without authority
stays BLOCKED with the explanation; the benign one runs. Workers (ADR-0016) use the same policy, without
a manager: their jail's path capability still holds.

**Audit.** `auto_command` {agent, tool, command|path, classification, authorizedBy}
for every command outside the allowlist that runs (`authorizedBy` = `auto`, `authority` or
`manager:g<n>`); `auto_blocked` {…, reason, floor} for every refusal; `authorization_granted`
for each authorization, which also goes to `.ai/runs/<runId>/authorizations.jsonl`.
`hx authorizations [--run <id>] [--json]` lists them, read-only. The observatório reads the events
(integration in its repository).

**Outside the jail** (`local`, `ssh`, `container`) `auto` works, but the barrier is only the floor:
the report records `auto_without_jail` and `hx doctor` warns.

**Text for the model** (English, `.ai/PROMPTING.md`): in `auto`, a `permissions: auto
— …` line in `<run_context>`, different for whoever has authority, a child with a manager and an agent without
a manager; the `manager` profile learns when and how narrowly to authorize. In `strict`, the allowlist's BLOCKED
now says how the operator frees it (auto mode or `[tools].allow_commands`).

The inactivity limit (Q51) does not change: nothing waits for a human.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Human approval per file (`hx approve`, polling, timeout) — the first design | Rejected by the operator: does not want to approve anything; a run stopped waiting for someone is the opposite of "automode" |
| Synchronous call to the manager's model to judge each request from the child | Non-deterministic and expensive per call; injectable through the content of the request itself; hard to audit. The tool leaves the decision explicit in the manager's history and in the log |
| Authorization by token prefix (like the allowlist) | `rm -rf build` would cover `rm -rf build src`; for destructive, exact by default and `*` only when the manager wants it |
| Every agent free in `auto` | The implementer works with a narrow context; the manager sees the whole plan — it is the one who should free the irreversible |
| `auto` only with the `jail` backend | The operator uses VMs and ssh; with the `auto_without_jail` warning the choice stays visible without blocking |

## Consequences
- The run proceeds without a babysitter: the agent uses what it needs in the jail; the irreversible goes through the manager,
  and what could harm outside the project goes through nobody.
- The security of `auto` is that of the jail plus the floor; outside the jail, only the floor — and the floor looks at
  tokens, not semantics: a project script called by a benign command can do whatever it
  wants within what the system allows (in the jail, confined to the root and without network).
- The floor is conservative: a command with an outside path that is not on the read-only list is
  refused; an argument that only looks like a path (`grep /x/`, pattern `.env`) too.
- The manager may err when authorizing; the log (`authorization_granted`, `auto_command`) and
  `hx authorizations` leave the trail for review and for the snapshot/revert (Q25).
- `strict` remains the default; nothing changes for whoever does not declare `mode = "auto"`.
- Trigger to revisit: a destructive call that passed without authorization, an `auto_blocked floor` that
  frequently blocked legitimate work, or authorizations too broad in real runs.

## Amendment (2026-10-13): the correction loop learns from BLOCKED and stops when no progress is possible
finance-plan runs `02bffc` and `0cf6b3` (auto, `implement`, no manager): the task asked to change an
ADR; each CORRECT retried the same blocked edits in `docs/adr/**` (`changed=0`) until
`halted_max_corrections`. The policy does not change (what is protected, who has authority); what changes is
what the workflow does with the block (`src/workflows/authority.ts`):
- **Memory:** each IMPLEMENT/CORRECT gathers the `tool_call_blocked` events (which now carry `target`,
  the path or command) from all of the phase's agents, without repeating (tool, target, short
  reason), into `state.data` — `hx resume` keeps them. The CORRECT handoff gains
  `## Already tried and blocked`: do not repeat; a reviewer point that can only be met through there goes to the
  report.
- **Stop:** before another round (and before model escalation), CORRECT_CHECK stops
  with `halted_needs_authority` (class `config`, not resumable) when the last CORRECT hit
  some block **and** (a) the diff did not change in the round, or (b) all its blocks had already
  appeared in a previous round. The report gains `needsAuthority { targets, reason }`
  and the `correction_needs_authority` event. Without a block, the loop proceeds as before.
- **Warning at start:** in `auto`, in a `main` workflow without `authority`, a task that cites a
  protected path emits `task_needs_authority { paths }` and the warning goes to the report. Citing already
  counts (there is no reading of verbs); the run is not blocked.

## Amendment (2026-10-13): the protected path also holds for the shell
finance-plan run `0cf6b3`: the curator's `edit_file`/`write_file` in `docs/adr/` came back BLOCKED,
but `run_command` with `hx wiki new adr …` created the ADR (exit 0) — the floor only looked at the file
tools, and a command does not say what it writes (`>`, `cp`, `mv`, `sed -i`, a script, `hx`).
Operator decision ("implemente tudo pendente" — "implement everything pending"): close it by the effect, with the safe default.
- **Guard (`src/permissions/shell-guard.ts`):** in `auto`, before a permitted `run_command`
  from an agent **without** authority, the loop snapshots the paths that match `PROTECTED_GLOBS` (bytes
  and mode of each file, and the directories); after the command it compares and restores to the previous
  state everything that changed (created is deleted; modified, deleted or renamed comes back byte for
  byte). The response becomes `BLOCKED: the command changed protected path(s) …; the change was
  undone. …`, with the command's output after it, and one `tool_call_blocked` is emitted per path (`target`
  = the path), which the block memory and the stop rule above already read; plus an
  `auto_blocked` with `undone`.
- **Outside the snapshot:** `.git` (git writes to it on every commit; the dangerous parts of git the classifier
  already catches) and `**/.env*` (it would require scanning the tree; the secrets floor refuses the command that cites
  `.env`). The rest are fixed, shallow directories, never the whole repository.
- **Who writes:** a profile with `authority: true` is not snapshotted; the manager's `path:<glob>` authorization
  also holds for the shell (the authorized path is not undone).
- **Backends:** only `local` and `jail`, where the command writes to this process's tree
  (the policy's `localRoot`). In `ssh`/`container` the tree is remote and the guard does not apply
  (the classifier remains). A team member in its own worktree also stays out (the snapshot is of the root).
- **Strict:** no change — the allowlist decides; a command freed in it by the operator writes.
- **Known limit:** undoing is by snapshot, not by agent; a legitimate write by another
  agent with authority to the same path, during the command, would also be undone.

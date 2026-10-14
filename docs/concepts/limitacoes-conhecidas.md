---
title: Known limitations
type: concept
status: current
updated: 2026-10-06
confidence: medium
summary: What hx is known not to do, has only tested in simulation, or accepts as residual risk — sandbox, network, resume, hooks, workers, eval and distribution.
sources: docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, docs/adr/ADR-0009-abstracao-de-operacoes.md, docs/adr/ADR-0023-suporte-so-a-ubuntu.md, docs/spec/SPEC-0011-workers-declarativos-e-delegacao-segura.md, docs/concepts/lacunas-e-gatilhos.md, docs/concepts/publicar-uma-release-estavel.md
---

# Known limitations

Limits accepted on purpose or never exercised on real infrastructure. The detailed residual
risks are in SPEC-0013 §12.2; what has an evolution trigger is in the
[Work queue](fila-de-trabalho.md). Inherited from the old `HANDOFF.md` and reviewed against
SPEC-0013 on 2026-10-06.

## Never tested against real infrastructure

- **`backend = "ssh"`** was only tested against sshd in Docker (alpine and debian); a real SSH
  host, never.
- **`ContainerOperations`** (`docker exec`) was validated in Docker, but it is not strong
  isolation: shared kernel, it protects against accidents and not against an adversarial agent
  (ADR-0009).
- **Compaction** never fired in production: the largest request measured had 112k tokens, below
  microcompaction (150k) and compaction (200k) (SPEC-0013 §11, L14).

## Network

- **No command in the jail has internet** (Q50). The domain allowlist (Q38) only applies to the
  worker shell, goes through a SOCKS5 gateway on a unix socket and only serves SOCKS clients
  (e.g. `curl` with `ALL_PROXY`); `npm`/`bun install`/`pip`/`git` over the network inside the jail
  do not work. Gates that need the network ask for an explicit `backend = "local"`.
- **Research internet** (`web_fetch`/`web_search`) is open and logged, not allowlisted.
  Residual risks: DNS rebinding between the check and the connection, content injection into
  the `researcher` (defense only by prompt and scope) and leakage through the query text.

## Execution and resume

- **`spawn_team` worktree isolation** only on the local backend; orphan worktree after
  SIGKILL; on ext4 the copy of `node_modules` is a real copy.
- **Resume** (`hx resume`) restarts the phase from scratch, with no dedupe of effects.
- **Revert** does not protect edits made during the run and refuses runs without a seal.
- **Idleness:** a step silent for more than 1 h (`claude -p`, long gate) is treated as
  idle and stops the run (Q51).
- **Agentic mode:** a run with no commit at all ends `completed` (risk accepted in Q52).

## Hooks and command filter

- Wrappers outside the list (`setsid`, `taskset`, `ssh host cmd`, `python -c`) still go
  through `security_monitor`; an unknown wrapper option produces a false positive.

## Workers

- Only `runtime = "model"`; `claude_agent`/`claude_api` are refused by design.
- Network only through the SOCKS gateway above (no loopback, no npm/pip/git).

## Models and measurement

- **Exhausted-quota detection is by text** of the provider's message (Q60): a new message
  passes as an ordinary 429.
- **A real provider 429** was only seen by the Q59 baseline (`usage_limit_reached` on
  Codex); fallback on an ordinary rate limit is still validated only in simulation.
- **The Q62 sample** is from one operator and three projects; the "with data" closures hold for
  that usage.

## Distribution

- Linux/Ubuntu only (ADR-0023); the macOS path of worktree isolation was only tested through
  argv.
- The stable release `v0.1.0` requires the `NPM_TOKEN` secret; without it `publish-npm` is
  skipped ([Publishing a stable release](publicar-uma-release-estavel.md)).

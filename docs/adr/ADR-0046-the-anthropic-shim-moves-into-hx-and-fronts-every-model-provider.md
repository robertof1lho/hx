# ADR-0046: The anthropic-shim moves into hx and fronts every model provider

- **Status:** accepted
- **Date:** 2026-10-19
- **Related:** ADR-0010, ADR-0013, ADR-0030, ADR-0045, SPEC-0002

## Context
The owner's stack ran two local services in front of the subscriptions: CLIProxyAPI on
`127.0.0.1:8317` (OpenAI dialect, OAuth logins) and `anthropic-shim` on `127.0.0.1:8788`, a
separate Bun repository (about 3,500 lines, zero runtime dependencies). The shim serves two
front doors:

- `/v1/messages`: the Anthropic Messages API, so Claude Code can use any gateway model
  (`ANTHROPIC_BASE_URL`).
- `/openai/v1`: the OpenAI dialect for hx, guarded by `Bearer $HX_PROXY_KEY`.

Behind both doors it routes by model id: to CLIProxy, to NVIDIA NIM (`nvidia-*`) or to
OpenRouter (`openrouter-*`, free models only). It also adds context compaction, cache affinity,
model health and capability routing.

hx itself still called CLIProxy directly. So hx and Claude Code saw different catalogs, and
OpenRouter and NVIDIA were only reachable from Claude Code. The shim was installed and supervised
by hand (`shim.service`, the owner's `stack`), outside every project hx creates.

## Decision
The shim's code lives in hx, under `src/shim/`, moved from `anthropic-shim` at commit `43f9f6a`.
hx is now its source of truth, and the old repository stops receiving changes. Only two things
changed in the move:

- `server.ts` is wrapped in `startShim(opts)`, with the config path, environment and state
  directory passed in instead of read from the working directory.
- The version comes from hx. Tests that depended on the owner's machine (a personal
  `statusline.sh`) stayed out.

Every model provider is reached through the shim:

- `hx shim serve` runs it. The systemd user unit `hx-shim.service` (written by `hx setup` or
  `hx proxy install`) runs it with `$HX_HOME/shim.toml` and the keys in `$HX_HOME/shim.env`
  (mode 0600: `HX_PROXY_KEY` for hx, `CLIPROXY_KEY` for the upstream, `NVIDIA_API_KEY`,
  `OPENROUTER_API_KEY`).
- The managed `hx setup` path (ADR-0045) points hx at `http://127.0.0.1:8788/openai/v1` with
  `api_key_env = "HX_PROXY_KEY"`. CLIProxy becomes the shim's upstream. OpenRouter and NVIDIA NIM
  are offered under "Other provider" as shim upstreams with an API key. A generic
  OpenAI-compatible endpoint still goes direct, because the shim has no generic upstream.
- `hx proxy up|down|restart|status|logs` drives CLIProxy and the shim together (proxy first on
  the way up, shim first on the way down).
- The unit `shim.service` from before the move occupies the same port. `hx setup` detects it
  running, does not touch it, and explains the migration instead.

**Only hx is a client of the shim** (operator's decision, 2026-10-19). Claude Code is not pointed at
it: `hx setup` never sets `ANTHROPIC_BASE_URL` nor touches Claude Code's model settings, and Claude
Code keeps talking to its own provider. The Anthropic door (`/v1/messages`) moved with the code and
stays tested, but no managed setup uses it; removing it is a later, separate decision.

`src/shim/` imports nothing from the rest of hx except the version, and nothing else imports it
except the CLI. It keeps the zero-dependency rule.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Copy the shim and keep both repositories alive | Two sources of the same translation code drift; every fix is made twice |
| Import `../anthropic-shim` at build time | hx stops building on its own (GitHub, CI) outside the owner's `hrnx` checkout |
| Keep hx calling CLIProxy directly and use the shim only for Claude Code | hx and Claude Code see different catalogs, and the extra providers stay out of hx's reach |
| Run the shim inside each `hx run` process | The shim is shared by every run, the MCP server and the observatório; a per-run server would come and go with each run |
| Point Claude Code at the shim too (`ANTHROPIC_BASE_URL`) | Rejected by the operator: Claude Code keeps its own provider; the shim serves hx only |

## Consequences
- One binary gives a new user the whole stack: hx, the shim and a managed CLIProxy.
- The hx test suite now carries the shim's tests (`test/shim/`), plus an end-to-end test of both
  front doors over a fake upstream.
- Model calls from hx take one more local hop. The `/openai/v1` path is a pass-through: model
  mapping, provider resolution and effort normalization, with no context compaction (that lives
  on the Anthropic door, which no managed setup uses).
- The owner's `stack` script and `shim.service` keep working until the owner migrates: stop and disable
  `shim.service`, then run `hx proxy install`.
- Revisit if the shim gains a generic upstream list (then "Other provider" can always go through
  it), or if a second machine needs the shim without hx.

## Amendment (2026-10-22): starting the stack without systemd
A Windows 11 report (0.6.0) showed `hx setup` pointing hx at the shim while nothing listened on
`127.0.0.1:8788`: the shim and CLIProxy only ran as systemd user services. Without a user systemd
(Windows, macOS, Linux without a user session), hx now starts them itself, on demand: `hx setup`,
`hx proxy up`, and the start of `hx run`, `hx resume` and `hx doctor` check `GET <base_url>/models`;
when the connection is refused or times out (a 401 or 5xx counts as up) and `base_url` is the managed
shim or CLIProxy, hx spawns CLIProxy (if installed and down) and then `hx shim serve`, detached, with
no console window, logs in `$HX_HOME/logs/`, and waits for them. With systemd nothing changes; the
services stay systemd's. `HX_NO_AUTOSTART=1` turns this off. For an endpoint the user manages,
`[llm] start_cmd` declares the command hx runs (through the platform shell, in the background, log
in `$HX_HOME/logs/start-cmd.log`, up to ~20 s of wait) when its own endpoint does not respond.
Implementation: `src/cli-commands/endpoint-start.ts`.

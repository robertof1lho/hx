# ADR-0045: hx setup manages CLIProxy and, with consent, the user's Claude Code statusline

- **Status:** accepted
- **Date:** 2026-10-19
- **Related:** ADR-0010, ADR-0030, ADR-0040, ADR-0046, SPEC-0002, SPEC-0014

## Context
ADR-0010 made CLIProxyAPI the model endpoint (`127.0.0.1:8317/v1`) and left installing,
supervising and logging into it to the operator. SPEC-0002 kept supervision (systemd) "outside
the harness". In practice a new user had to find the CLIProxy release, write a `config.yaml`,
write a systemd unit, run `cli-proxy-api -<provider>-login` with the service stopped, invent an
API key and copy it into `.env`, and only then run `hx setup`, which asked for a URL, a key
variable and two model ids. The owner's machine does all of this through a personal `stack`
script (`stack up|down|restart|status|logs|login [claude|codex]`); nobody else has it.

ADR-0040 decided that hx only reads the user's `~/.claude/settings.json` and writes the
statusline into the project's `.claude/settings.json`. That keeps hx from changing a user's
global setup behind their back, but it also means a user who wants hx run tracking in every
Claude Code session has to edit their settings by hand.

CLIProxyAPI 8.0.17 offers OAuth logins for Claude (`-claude-login`), OpenAI/ChatGPT
(`-codex-login`, `-codex-device-login`) and Google through Antigravity (`-antigravity-login`).
It has no Gemini CLI login; Antigravity is the Google-account OAuth that serves Gemini models.
The release publishes `checksums.txt` and builds for Linux and macOS on amd64 and aarch64. A
minimal `config-version: 8` file (`server.host`, `server.port`, `access.api-keys`,
`oauth.auth-dir`) is enough: checked on 2026-10-19, `/v1/models` answers 200 with the key and
401 without it.

## Decision
`hx setup` opens with a provider menu: **OpenAI**, **Claude (Anthropic)**, **Gemini** and
**Other provider**. The first three take the managed CLIProxy path; "Other provider" is the
previous flow (URL, key variable, key, models).

The managed path, in deterministic code (`src/cli-commands/cliproxy.ts`):

1. **Find or install CLIProxy.** The proxy directory is `$CLIPROXY_DIR`, else
   `~/.local/bin/cliproxy`, the same one the owner's `stack` uses, so both tools drive the same
   install. Without a binary there, hx writes the one **embedded in its own executable**:
   `scripts/build.mjs` puts the pinned release (`CLIPROXY_VERSION`) for each build target
   (linux-x64, linux-arm64, windows-x64) into the binary with `type: "file"`, after checking it
   against a SHA-256 **pinned in the source**, not against the `checksums.txt` served next to it.
   The MIT `LICENSE` of CLIProxy is embedded too and written next to the binary as
   `LICENSE.cliproxy`. A source checkout, a build with `HX_BUILD_NO_CLIPROXY=1` or an embedded
   copy of another version falls back to downloading that release, checked against the same
   pinned hashes. A wrong hash installs nothing.
2. **Write what is missing, never what exists.** Without `config.yaml`, hx writes the minimal v8
   file (bound to `127.0.0.1`, mode 0600) with a fresh random API key. Without the systemd user
   unit `cliproxy.service`, hx writes one and enables it. An existing config or unit is the
   operator's and stays untouched; hx then needs the key from `$HX_PROXY_KEY` or asks for it.
3. **Log in.** The provider maps to a login flag (OpenAI → `-codex-login`, Claude →
   `-claude-login`, Gemini → `-antigravity-login`). hx stops the unit, runs the binary with
   `-no-browser` in the proxy directory so it prints the OAuth link for the person to open, and
   starts the unit again: the same sequence as `stack login`. hx never reads the token files;
   it lists their names in the auth directory to tell which providers are connected.
4. **Configure hx through the shim** (ADR-0046). CLIProxy becomes the upstream of the shim that
   hx now ships: the CLIProxy key is found by testing candidates against its `/v1/models` (the
   key hx just generated, `$HX_PROXY_KEY` from when hx called the proxy directly,
   `$CLIPROXY_KEY`) or asked once, and stored in `$HX_HOME/shim.env`. hx gets `[llm] base_url =
   "http://127.0.0.1:8788/openai/v1"`, `api_key_env = "HX_PROXY_KEY"`, the shim's key in the
   project's `.env`, and the models picked from `/models` (the main model defaults to the chosen
   provider's family). The setup offers to connect a second provider, because judges should come
   from a different model family than the implementer (ADR-0030).

**Over SSH** (`SSH_CONNECTION`/`SSH_TTY` set), the browser runs on another machine and cannot
reach this machine's `localhost`. OpenAI then uses `-codex-device-login` (a code typed in any
browser, no callback). Claude and Gemini have no device flow, so hx prints the exact
`ssh -N -L <port>:localhost:<port> user@host` tunnel for the provider's default callback port
(Claude 54545, Antigravity 51121, Codex 1455, from the CLIProxy source). The port is never
overridden, because the redirect URI is registered with the provider. While the login runs, the
setup's terminal reader pauses so the CLIProxy process gets every keystroke.

**In a terminal, the setup and `hx proxy login` run as a small ink TUI** (`src/tui/setup-ui.tsx`,
on the ink + react already allowed for the TUI, so no new dependency). It shows arrow-key lists with
each account's state, a model list you can filter by typing (a custom id is accepted), masked keys,
a spinner, and the login instructions in a box. It implements the same `Asker` as the line
prompts, so the flow logic is shared; `HX_PLAIN=1` or a session without a terminal keeps the line
prompts. Before the login the TUI unmounts, so the CLIProxy process owns the terminal. The
login's stdout and stderr go through a filter that drops CLIProxy's version banner, its log lines,
and the "SSH tunnel may be required" block, which it always prints with a guessed user and IP. The
filter keeps the link, highlighted, and every unknown line.

**An expired login becomes an action.** `loginExpired` in `src/kernel/cooldown.ts` recognizes
CLIProxy's `503 auth_unavailable` and a provider's expired OAuth token (401/403/500 with
`token expired`/`invalid_grant`), and not a wrong proxy key. The LLM client then fails at once
with `rode hx proxy login <provider>`, inferring the provider from the model family: retrying
with backoff cannot bring a login back. The failure stays fallbackable, so a model from another
provider can still answer. The `hx doctor` probe reports the model as `sem login` with the same
command.

`hx proxy` exposes the same operations as everyday commands: `hx proxy login [openai|claude|
gemini]` (re-auth; without a provider it shows a menu with each account's state), `status` (service, health, connected providers), `up`, `down`, `restart`,
`logs` and `install`, acting on CLIProxy and the shim together. Service control uses
`systemctl --user`; on a machine without systemd, hx installs and logs in but tells the operator
to run the binary and `hx shim serve` themselves.

**Statusline, amending ADR-0040.** At the end, `hx setup` asks whether to add hx run tracking to
the user's Claude Code statusline. Only on an explicit yes does hx write
`~/.claude/settings.json`: it keeps a backup next to it, saves the original `statusLine` in
`$HX_HOME/cc/statusline.json`, and points `statusLine` at `hx cc statusline`, which keeps
printing the original statusline and adds one line per active hx run of the session's project.
`hx cc user-statusline --remove` puts the original back. Without that yes, ADR-0040 holds as
written: hx only reads the user's settings.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Keep CLIProxy entirely outside hx (ADR-0010 as written) | Every new user rebuilds the owner's `stack` script by hand; the most common setup failure is a proxy that is not running or not logged in |
| Log in through CLIProxy's management API, without stopping the service | Needs a management secret the operator must also configure; a fresh install has none. The stop/login/start sequence works on every install and is the one the owner already trusts |
| Trust the release's `checksums.txt` | It comes from the same place as the binary, so it does not protect against a compromised release; a pinned hash does, at the cost of a source change per upgrade |
| Rewrite an existing `config.yaml` to add hx's key | The file holds the operator's other upstreams and secrets; hx editing it could break a working proxy. Asking for the key once is cheaper |
| Write the user's statusline on every `hx cc install` | ADR-0040's reason stands: a global change needs the user's explicit consent |

## Consequences
- A new user goes from `hx setup` to a working endpoint by picking a provider and opening one
  link. Re-auth is `hx proxy login <provider>`.
- hx now ships CLIProxy inside its executable, pinned by version and hash. Upgrading CLIProxy is
  a source change (`CLIPROXY_VERSION` plus the hashes), like `VALIDATED_AI_JAIL`, and reaches
  users with the next hx release. Each hx binary grows by about 66 MB (the linux-x64 build went
  to 147.6 MB on 2026-10-19). The release build needs network once per CLIProxy version, and
  `dist/cliproxy/<version>/` caches it.
- An existing `cli-proxy-api` is never replaced, even an older one; the operator upgrades it by
  removing it and running `hx proxy install`.
- Login stops the proxy for as long as the OAuth takes, so model calls from runs in flight fail
  meanwhile (`503`/connection refused, classified as provider errors and resumable).
- Revisit when CLIProxy adds a Gemini CLI login (switch the Gemini entry), when its config
  format changes past v8, or when a non-systemd platform needs managed supervision (launchd).

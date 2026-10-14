# ADR-0018: HX as a portable executable with self-update

- **Status:** accepted — 2026-10-01: `v0.1.0-rc1` published by `release.yml` (4 binaries + `hx-harness-v0.1.0-rc1.tar.gz` + CHECKSUMS) and actually installed by `hx init`. Pending: publishing on NPM (only on a stable release; requires the `NPM_TOKEN` secret). Amended by ADR-0023 (2026-10-05): Linux/Ubuntu only, no macOS binaries nor Homebrew
- **Date:** 2026-09-19
- **Related:** ADR-0014, ADR-0016, SPEC-0012, ADR-0017, ADR-0023

## Context

Currently, `hx` is monolithic in the `hrnx/hx` repository and evolves together with the harness.
Users who want to apply `hx` to multiple projects face:

1. **Duplication:** copying the whole repository into each project
2. **Synchronization:** harness updates have to be merged manually into
   each instance
3. **Coupling:** product changes affect all projects simultaneously
4. **Portability:** integrating with new projects requires a git submodule, a fork or a
   manual download

The vision is for `hx` to evolve independently and be distributed as a **single
executable**, which each project can install, configure and update autonomously.

## Decision

`hx` will be compiled and distributed as a **portable binary** (`hx` on the PATH) that
invokes the harness from any project without modifying the project's code.

### Structure

```
~/.hx/
├── bin/
│   └── hx                      # executável portável
├── lib/
│   ├── core/                   # kernel, orquestrador, observabilidade
│   ├── skills/                 # skills versionadas
│   ├── agents/                 # perfis vanilla (trabalhadores)
│   └── hooks/                  # hooks padrão (MCP, path guarding)
├── config.global.toml          # defaults globais do usuário
└── CHANGELOG.md                # histórico de versões

projeto-A/
├── .hx/
│   ├── config.toml             # overrides locais
│   ├── workers.toml            # capacidades de workers
│   └── design.md               # contrato de design (opcional)
├── .agents/                    # skills customizadas (opcional)
└── HANDOFF.md

projeto-B/
├── .hx/
│   ├── config.toml
│   ├── workers.toml
│   └── design.md
└── HANDOFF.md
```

### Update

```bash
hx update               # verifica versão remota, baixa, substitui ~/.hx/bin/hx
hx version              # mostra versão instalada
hx check-updates        # verifica sem instalar
```

The executable will embed:
- Build timestamp and commit hash
- A compatibility check against `.hx/config.toml`
- An update suggestion if there are breaking changes

### Integration with a project

When invoking `hx` in a project:

1. Looks for `.hx/config.toml`; if it does not exist, creates defaults
2. Loads `.hx/workers.toml` (local policy)
3. Merge: `~/.hx/lib/agents/*.md` (vanilla) + `.agents/*.md` (local) if any
4. Starts the harness with effective capabilities (ADR-0016)
5. Writes events to `.ai/runs/*/events.jsonl` (local observability)

### Distribution

It will be published on:
- **GitHub Releases:** precompiled binaries for Linux, macOS, Windows
- **Homebrew:** `brew install hx` (macOS/Linux)
- **NPM:** `npm install -g @robertof1lho/hx` (fallback, via `bun --no-install`)
- **Docker:** `docker run --rm -it hx:latest` for containerized environments

Semantic versioning:
- `v1.0.0`: initial release with a stable kernel
- `v1.1.0`: new skills, no breaking changes in workers.toml
- `v2.0.0`: change in the capability contract or the config format

## Alternatives considered

| Option | Pros | Cons | Why not |
|---|---|---|---|
| Git submodule | versioned | hard to sync, forces a commit in each project | strong coupling to the VCS |
| Copy-paste the repository | independent | duplication, manual updates | does not scale |
| Base Docker image | portable | container overhead on every execution | heavy for local development |
| **Single executable** | no dependencies, easy install/update, portable | requires a cross-platform build, extra distribution | **chosen** |

## Consequences

**Positive:**
- Each project evolves independently; `hx` updates without a git merge
- New projects: `hx init` in 30 seconds
- Centralized observability (`<projeto>/.ai/runs/`) but segregated per project
- Skills can be versioned globally (smooth upgrade) or customized locally

**Costs:**
- Multiplatform build and distribution: extra CI/CD, tests in 3+ environments
- Compatibility: the executable needs to be tested against old versions of
  `.hx/config.toml`
- Discovery: new users need to learn `hx init`, `hx update` instead of
  git clone

**Not decided here:**
- Central project registry (discovery of shared resources)
- Synchronization of results between projects (backups, analytics)
- Community skills marketplace
- Sandboxing between projects (each one can see the other's `<projeto>/.ai/runs`)

## Implementation

### Phases

**Phase 8b (executable, week 1):**
- Compile `hx` with Bun (`bun build --target=bun`)
- Create an install/update shell script
- Publish on GitHub Releases (Linux x64, arm64; macOS x64, arm64)

**Phase 8c (project integration, week 2):**
- `hx init` command creates `.hx/config.toml` with defaults
- Skill merge: vanilla (global) + local (project)
- Validation of `workers.toml` against vanilla profiles

> **Implemented (2026-10-01).** Config: `~/.hx/config.toml` < `.hx/config.toml` <
> root `config.toml` (compatibility). Skills: `.hx/lib/skills` (versioned)
> < `~/.hx/skills` < `.ai/skills`. Workers: `.hx/workers.toml`, with a fallback to
> the `workers.toml` in `.ai/`; `hx init` validates what it generates and `--force` preserves the edited
> policy. `.gitignore` ignores only the downloaded harness (`.hx/bin/`, `.hx/lib/`,
> `.hx/VERSION`) and `<projeto>/.ai/runs/` — the policy stays versioned and auditable.
> Agent profiles (item 3 of "Integration with a project"), in layers where the
> last one wins: `.hx/lib/agents` < `~/.hx/lib/agents` < `.ai/agents` < `.agents/`.
> Out of scope: the actual download of the harness (`downloadHarness` and
> `getLatestVersion` are still stubs).

> **Harness package (2026-10-01).** Each release publishes
> `hx-harness-v<versão>.tar.gz`, generated once by `scripts/package-harness.mjs`
> in the `create-release` job (platform-independent) and listed in
> `CHECKSUMS-<versão>.txt` and in the `harness` field of `manifest-<versão>.json`. The root
> of the tarball is the root of `.hx/`: `VERSION`, `lib/skills/` (← `.ai/skills`) and
> `lib/agents/` (← `.ai/agents`) — the lowest layers of skills and profiles.
> Left out are `config.toml`/`workers.toml` (project policy, which
> `installHarness` preserves anyway), `bin/` (the binary is per platform
> and arrives via brew/npm/download) and `lib/core`/hooks, which no code reads from
> `.hx/`. Packaging is deterministic (fixed order, mtime, owner and gzip).

**Phase 8d (distribution, week 3):**
- Homebrew tap with a formula
- NPM registry with a wrapper script
- Automatic release CI/CD on every tag

### Compatibility with ADR-0016

Workers will continue to be declared in vanilla profiles in the executable. Projects
customize via `.hx/workers.toml`. The Orchestrator reads both and enforces
`capacidade = vanilla ∩ projeto`.

### Compatibility with ADR-0017 (web design)

Each project's `<projeto>/.ai/design.md` stays versioned locally. The executable
loads it via progressive disclosure (same logic as today), but without being
tied to a specific `hx` branch.

## Related records and decisions

- **ADR-0014:** Dedicated worktrees — remain the local unit of work
- **ADR-0016:** Declarative workers — vanilla profiles are now part of the executable
- **ADR-0017:** Web design — `<projeto>/.ai/design.md` stays local, is not affected
- **SPEC-0012:** Design contract — documented in the project, not in the executable

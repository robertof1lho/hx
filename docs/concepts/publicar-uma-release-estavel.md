---
title: Publishing a stable release
type: concept
status: draft
updated: 2026-10-07
confidence: medium
summary: The operator's step by step for publishing a stable release (tag vX.Y.Z) with the private source code, the binaries mirrored in the public hx-releases repo and npm via Trusted Publishing.
sources: .github/workflows/release.yml
---

# Publishing a stable release

The source code repository, `robertof1lho/hx`, is **private**; each release's assets
are mirrored in the **public** repository `robertof1lho/hx-releases`, from which
`hx init`/`hx upgrade` (`RELEASES_REPO` in `src/cli-commands/releases.ts`), the npm wrapper's
`postinstall` (`npm-wrapper/bin/install.js`) and anyone following `INSTALL.md` download — without
a token (operator's decision, 2026-10-07). The compiled binaries expose the bundled JS; that is
accepted.

The `.github/workflows/release.yml` workflow runs when a `v*` tag is pushed (or via
`workflow_dispatch`) and has four jobs:

1. **`build`** calls `build-portable.yml`, which compiles one executable per target with
   `bun build --compile` (`scripts/build.mjs --target <alvo>`, Bun pinned in `.bun-version`):
   `hx-linux-x64` and `hx-linux-arm64` on an Ubuntu runner and `hx-windows-x64.exe` on a Windows
   runner (ADR-0027). The binaries carry the Bun runtime and the embedded profile/skill floor
   (ADR-0026): whoever downloads them does not need Bun. There are no macOS binaries and no
   Homebrew.
2. **`create-release`** publishes the `vX.Y.Z` release in the private repo with the binaries, the
   harness package, `CHECKSUMS` and the manifest.
3. **`mirror-releases`** downloads those assets and creates the same release in `hx-releases` (or,
   if it already exists, re-uploads the assets with `--clobber`), authenticated by the
   `HX_RELEASES_TOKEN` secret. Without the secret, it **is skipped with a warning (`::notice::`)**.
4. **`publish-npm`** runs after the mirror and publishes `@robertof1lho/hx` via **Trusted
   Publishing** (OIDC): `id-token: write`, npm >= 11.5.1, `npm publish --access public`, with no
   npm token in a secret. Before publishing it checks that the version's `hx-linux-x64` exists in
   `hx-releases` (the `postinstall` would download from there); if it does not exist, it is skipped
   with a warning. A tag with a semver suffix (`-rc1`, `-beta`) is a prerelease and skips npm
   (publishing is irreversible).

Classic and automation npm tokens no longer exist (revoked in December 2025); the
`NPM_TOKEN` secret is not used.

The operator's local binary (`~/.local/bin/hx-exe`) does not come from the release: it is rebuilt
from the checkout after each merge into main, see
[Installing the local hx after a merge](instalar-o-hx-local-depois-do-merge.md).

## One-time setup

1. **The `hx-releases` repo.** Public, with at least one commit (a README is enough):
   `gh release create` creates the tag on its default branch.
2. **The `HX_RELEASES_TOKEN` secret.** On GitHub, create a *fine-grained personal access token*
   with access only to the `robertof1lho/hx-releases` repository and the permission *Contents:
   Read and write*. In `robertof1lho/hx`, *Settings → Secrets and variables → Actions → New
   repository secret*, create `HX_RELEASES_TOKEN` with that value. The PAT expires: renew it
   before the date.
3. **First publication of the package on npm (manual).** The Trusted Publisher can only be
   configured on a package that already exists. With the version's release already in
   `hx-releases` (the `postinstall` downloads from there):
   ```bash
   npm login                       # conta robertof1lho, com 2FA
   cd npm-wrapper
   npm publish --access public     # pede o código 2FA
   ```
4. **Trusted Publisher on npmjs.** On npmjs.com, package `@robertof1lho/hx` → *Settings →
   Trusted Publisher → GitHub Actions*: organization/user `robertof1lho`, repository `hx`,
   workflow `release.yml` (no environment). After that, releases publish on their own. Optional:
   in *Publishing access*, require 2FA and forbid tokens, since the only publication path
   becomes OIDC.

Provenance (`--provenance`) is not generated: npm only emits it for publications coming from a
public repository, and the workflow runs in the private repo. The `repository.url` of
`npm-wrapper/package.json` remains `git+https://github.com/robertof1lho/hx.git`, the repository
that publishes.

## On each release

1. **Check `main`.** Green CI — including the `binary-linux` job (the binary in an `ubuntu:24.04`
   without Bun). The `windows` job (the `.exe` on a `windows-latest`) only runs on a `v*` tag or
   by hand (*Actions → CI → Run workflow*), to save the minutes quota; run it by hand before the
   tag.
2. **Create the tag.** `git tag v0.2.0 && git push origin v0.2.0` (or run the *Release* workflow
   manually entering `0.2.0`). The version in `npm-wrapper/package.json` is adjusted in the job
   (`npm version --allow-same-version`), no commit needed.
3. **Follow the workflow.** In *Actions → Release* read the warnings: `mirror-releases pulado`
   indicates `HX_RELEASES_TOKEN` is missing; `publish-npm pulado` indicates that the release did
   not reach `hx-releases`. Once the secret is fixed, run the workflow again (*Re-run all jobs*):
   the mirror is idempotent.

## Without Actions

With Actions stopped (billing blocked, for example), `scripts/release-manual.sh` repeats
`release.yml`'s steps by hand, in the same order and with the same asset names. First, bump the
`version` in `package.json` in a merge into `main`; run it on a clean `main`:

```bash
scripts/release-manual.sh build    # bun run check, build:all, pacote do harness, manifesto, notas
scripts/release-manual.sh github   # release privada (cria a tag no HEAD)
scripts/release-manual.sh mirror   # espelho público em hx-releases (gh logado com escrita lá)
npm login                          # conta robertof1lho, com 2FA
scripts/release-manual.sh npm      # publica @robertof1lho/hx na versão do package.json
```

The `npm` step uses a copy of `npm-wrapper` with the adjusted version (nothing to commit) and
refuses to publish if the binary is not yet in `hx-releases`.

## Verification

- `gh run view` shows `mirror-releases` and `publish-npm` as *success* (or *skipped*/warning),
  never *failure* for lack of configuration.
- `gh release view vX.Y.Z --repo robertof1lho/hx-releases` lists `hx-linux-*`,
  `hx-windows-x64.exe`, `hx-harness-*`, `CHECKSUMS-*` and `manifest-*`.
- `curl -fsIL https://github.com/robertof1lho/hx-releases/releases/download/vX.Y.Z/hx-linux-x64`
  answers 200 without a token.
- `npm view @robertof1lho/hx version` returns the published version; `npm install -g
  @robertof1lho/hx` installs and `hx version` runs.
- The downloaded binary runs without Bun: `./hx-linux-x64 version` shows the version, the commit and
  `target: linux-x64`; `file hx-windows-x64.exe` says `PE32+`.

## Contradictions

- `scripts/generate-release-manifest.mjs` builds the URLs of `manifest-<versão>.json` with
  `GITHUB_REPOSITORY`, which in Actions is the private repo: the manifest mirrored in `hx-releases`
  still points at `robertof1lho/hx`. Nothing in hx reads those URLs; fix it when the script is
  touched.

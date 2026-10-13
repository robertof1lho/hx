---
title: Publicar uma release estável
type: concept
status: rascunho
updated: 2026-10-07
confidence: medium
summary: Passo a passo do operador para publicar uma release estável (tag vX.Y.Z) com o código-fonte privado, os binários espelhados no repo público hx-releases e o npm por Trusted Publishing.
sources: .github/workflows/release.yml
---

# Publicar uma release estável

O repositório do código-fonte, `robertof1lho/hx`, é **privado**; os assets de cada release
ficam espelhados no repositório **público** `robertof1lho/hx-releases`, de onde baixam o
`hx init`/`hx upgrade` (`RELEASES_REPO` em `src/cli-commands/releases.ts`), o `postinstall` do
wrapper npm (`npm-wrapper/bin/install.js`) e quem segue o `INSTALL.md` — sem token (decisão do
operador, 2026-10-07). Os binários compilados expõem o JS empacotado; isso é aceito.

O workflow `.github/workflows/release.yml` roda ao empurrar uma tag `v*` (ou por
`workflow_dispatch`) e tem quatro jobs:

1. **`build`** chama o `build-portable.yml`, que compila um executável por alvo com
   `bun build --compile` (`scripts/build.mjs --target <alvo>`, Bun fixado em `.bun-version`):
   `hx-linux-x64` e `hx-linux-arm64` num runner Ubuntu e `hx-windows-x64.exe` num runner
   Windows (ADR-0027). Os binários levam o runtime do Bun e o piso de perfis/skills embutidos
   (ADR-0026): quem baixa não precisa de Bun. Não há binários macOS nem Homebrew.
2. **`create-release`** publica a release `vX.Y.Z` no repo privado com os binários, o pacote
   do harness, o `CHECKSUMS` e o manifesto.
3. **`mirror-releases`** baixa esses assets e cria a mesma release em `hx-releases` (ou, se ela
   já existe, reenvia os assets com `--clobber`), autenticado pelo secret `HX_RELEASES_TOKEN`.
   Sem o secret, **pula com um aviso (`::notice::`)**.
4. **`publish-npm`** roda depois do espelho e publica `@robertof1lho/hx` por **Trusted
   Publishing** (OIDC): `id-token: write`, npm >= 11.5.1, `npm publish --access public`, sem
   token do npm em secret. Antes de publicar confere que `hx-linux-x64` da versão existe em
   `hx-releases` (o `postinstall` baixaria dali); se não existe, pula com aviso. Uma tag com
   sufixo semver (`-rc1`, `-beta`) é prerelease e pula o npm (publicar é irreversível).

Tokens clássicos e de automação do npm não existem mais (revogados em dezembro de 2025); o
secret `NPM_TOKEN` não é usado.

O binário local do operador (`~/.local/bin/hx-exe`) não vem da release: é reconstruído do
checkout depois de cada merge no main, ver
[Instalar o hx local depois do merge](instalar-o-hx-local-depois-do-merge.md).

## Configuração única

1. **Repo `hx-releases`.** Público, com ao menos um commit (um README basta): o
   `gh release create` cria a tag no branch padrão dele.
2. **Secret `HX_RELEASES_TOKEN`.** No GitHub, crie um *fine-grained personal access token* com
   acesso só ao repositório `robertof1lho/hx-releases` e permissão *Contents: Read and write*.
   Em `robertof1lho/hx`, *Settings → Secrets and variables → Actions → New repository secret*,
   crie `HX_RELEASES_TOKEN` com esse valor. O PAT expira: renove-o antes da data.
3. **Primeira publicação do pacote no npm (manual).** O Trusted Publisher só pode ser
   configurado num pacote que já existe. Com a release da versão já em `hx-releases` (o
   `postinstall` baixa de lá):
   ```bash
   npm login                       # conta robertof1lho, com 2FA
   cd npm-wrapper
   npm publish --access public     # pede o código 2FA
   ```
4. **Trusted Publisher no npmjs.** Em npmjs.com, pacote `@robertof1lho/hx` → *Settings →
   Trusted Publisher → GitHub Actions*: organização/usuário `robertof1lho`, repositório `hx`,
   workflow `release.yml` (sem ambiente). Depois disso, as releases publicam sozinhas. Opcional:
   em *Publishing access*, exija 2FA e proíba tokens, já que o único caminho de publicação passa
   a ser o OIDC.

Proveniência (`--provenance`) não é gerada: o npm só a emite para publicações vindas de
repositório público, e o workflow roda no repo privado. O `repository.url` do
`npm-wrapper/package.json` continua `git+https://github.com/robertof1lho/hx.git`, o repositório
que publica.

## A cada release

1. **Confira o `main`.** CI verde — inclusive o job `binary-linux` (binário num `ubuntu:24.04`
   sem Bun). O job `windows` (o `.exe` num `windows-latest`) só roda em tag `v*` ou à mão
   (*Actions → CI → Run workflow*), para poupar a cota de minutos; rode-o à mão antes da tag.
2. **Crie a tag.** `git tag v0.2.0 && git push origin v0.2.0` (ou rode o workflow *Release*
   manualmente informando `0.2.0`). A versão do `npm-wrapper/package.json` é ajustada no job
   (`npm version --allow-same-version`), não precisa de commit.
3. **Acompanhe o workflow.** Em *Actions → Release* leia os avisos: `mirror-releases pulado`
   indica `HX_RELEASES_TOKEN` ausente; `publish-npm pulado` indica que a release não chegou a
   `hx-releases`. Corrigido o secret, rode o workflow de novo (*Re-run all jobs*): o espelho é
   idempotente.

## Sem o Actions

Com o Actions parado (cobrança bloqueada, por exemplo), `scripts/release-manual.sh` repete à
mão os passos do `release.yml`, na mesma ordem e com os mesmos nomes de assets. Antes, suba a
`version` do `package.json` num merge no `main`; rode no `main` limpo:

```bash
scripts/release-manual.sh build    # bun run check, build:all, pacote do harness, manifesto, notas
scripts/release-manual.sh github   # release privada (cria a tag no HEAD)
scripts/release-manual.sh mirror   # espelho público em hx-releases (gh logado com escrita lá)
npm login                          # conta robertof1lho, com 2FA
scripts/release-manual.sh npm      # publica @robertof1lho/hx na versão do package.json
```

O passo `npm` usa uma cópia do `npm-wrapper` com a versão ajustada (nada a commitar) e recusa
publicar se o binário ainda não estiver em `hx-releases`.

## Verificação

- `gh run view` mostra `mirror-releases` e `publish-npm` como *success* (ou *skipped*/aviso),
  nunca *failure* por falta de configuração.
- `gh release view vX.Y.Z --repo robertof1lho/hx-releases` lista `hx-linux-*`,
  `hx-windows-x64.exe`, `hx-harness-*`, `CHECKSUMS-*` e `manifest-*`.
- `curl -fsIL https://github.com/robertof1lho/hx-releases/releases/download/vX.Y.Z/hx-linux-x64`
  responde 200 sem token.
- `npm view @robertof1lho/hx version` devolve a versão publicada; `npm install -g
  @robertof1lho/hx` instala e `hx version` roda.
- O binário baixado roda sem Bun: `./hx-linux-x64 version` mostra a versão, o commit e
  `target: linux-x64`; `file hx-windows-x64.exe` diz `PE32+`.

## Contradições

- `scripts/generate-release-manifest.mjs` monta as URLs do `manifest-<versão>.json` com
  `GITHUB_REPOSITORY`, que no Actions é o repo privado: o manifesto espelhado em `hx-releases`
  ainda aponta para `robertof1lho/hx`. Nada no hx lê essas URLs; corrigir quando o script for
  tocado.

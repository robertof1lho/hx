---
title: Publicar uma release estável
type: concept
status: rascunho
updated: 2026-10-06
confidence: medium
summary: Passo a passo do operador para publicar uma release estável (tag vX.Y.Z) sem o workflow falhar por falta de secret.
sources: .github/workflows/release.yml
---

# Publicar uma release estável

O workflow `.github/workflows/release.yml` roda ao empurrar uma tag `v*` (ou por
`workflow_dispatch`). Ele chama o `build-portable.yml`, que compila um executável por alvo
com `bun build --compile` (`scripts/build.mjs --target <alvo>`, Bun fixado em `.bun-version`):
`hx-linux-x64` e `hx-linux-arm64` num runner Ubuntu e `hx-windows-x64.exe` num runner Windows
(ADR-0027). Os binários levam o runtime do Bun e o piso de perfis/skills embutidos (ADR-0026):
quem baixa não precisa de Bun. O job `create-release` sempre publica a release do GitHub com
esses binários, o pacote do harness e o `CHECKSUMS`. Não há binários macOS nem publicação no
Homebrew. O job
`publish-npm` depende de configuração do operador e **pula com um aviso (`::notice::`)**
quando ela falta, em vez de derrubar o workflow. Uma tag com sufixo semver (`-rc1`,
`-beta`) é prerelease e pula o npm.

## Passo a passo

1. **Secret `NPM_TOKEN`.** Em npmjs.com crie um *Automation token* com permissão de
   publicação em `@robertof1lho/hx`; no GitHub, em *Settings → Secrets and variables →
   Actions → New repository secret*, crie `NPM_TOKEN` com esse valor. Sem o secret,
   `publish-npm` pula (publicar no npm é irreversível, então nada é feito sem ele).
2. **Confira o `main`.** CI verde — inclusive os jobs `binary-linux` (binário num
   `ubuntu:24.04` sem Bun) e `windows` (o `.exe` num `windows-latest`) — e
   `package.json`/`npm-wrapper` coerentes com a versão.
3. **Crie a tag.** `git tag v0.1.0 && git push origin v0.1.0` (ou rode o workflow *Release*
   manualmente informando `0.1.0`).
4. **Acompanhe o workflow.** Em *Actions → Release* leia os avisos: `publish-npm pulado`
   indica secret ausente.

## Verificação

- `gh run view` mostra o job `publish-npm` como *skipped* ou *success*, nunca *failure*
  por falta de secret.
- `npm view @robertof1lho/hx version` devolve a versão publicada.
- `gh release view vX.Y.Z` lista só `hx-linux-*`, `hx-windows-x64.exe`, `hx-harness-*`,
  `CHECKSUMS-*` e `manifest-*`.
- O binário baixado roda sem Bun: `./hx-linux-x64 version` mostra a versão, o commit e
  `target: linux-x64`; `file hx-windows-x64.exe` diz `PE32+`.
- Repo privado: `hx init`/`hx upgrade` precisam de `GITHUB_TOKEN` ou `GH_TOKEN`; sem token, o
  404 da API vem com essa dica.

## Contradições
Nenhuma registrada.

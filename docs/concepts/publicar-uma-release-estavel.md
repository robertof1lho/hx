---
title: Publicar uma release estável
type: concept
status: rascunho
updated: 2026-10-05
confidence: medium
summary: Passo a passo do operador para publicar uma release estável (tag vX.Y.Z) sem o workflow falhar por falta de secret.
sources: .github/workflows/release.yml
---

# Publicar uma release estável

O workflow `.github/workflows/release.yml` roda ao empurrar uma tag `v*` (ou por
`workflow_dispatch`). O job `create-release` sempre publica a release do GitHub com os
binários Linux (`hx-linux-x64`, `hx-linux-arm64`), o pacote do harness e o `CHECKSUMS`.
Só Ubuntu é suportado (ADR-0023): não há binários macOS nem publicação no Homebrew. O job
`publish-npm` depende de configuração do operador e **pula com um aviso (`::notice::`)**
quando ela falta, em vez de derrubar o workflow. Uma tag com sufixo semver (`-rc1`,
`-beta`) é prerelease e pula o npm.

## Passo a passo

1. **Secret `NPM_TOKEN`.** Em npmjs.com crie um *Automation token* com permissão de
   publicação em `@robertof1lho/hx`; no GitHub, em *Settings → Secrets and variables →
   Actions → New repository secret*, crie `NPM_TOKEN` com esse valor. Sem o secret,
   `publish-npm` pula (publicar no npm é irreversível, então nada é feito sem ele).
2. **Confira o `main`.** CI verde e `package.json`/`npm-wrapper` coerentes com a versão.
3. **Crie a tag.** `git tag v0.1.0 && git push origin v0.1.0` (ou rode o workflow *Release*
   manualmente informando `0.1.0`).
4. **Acompanhe o workflow.** Em *Actions → Release* leia os avisos: `publish-npm pulado`
   indica secret ausente.

## Verificação

- `gh run view` mostra o job `publish-npm` como *skipped* ou *success*, nunca *failure*
  por falta de secret.
- `npm view @robertof1lho/hx version` devolve a versão publicada.
- `gh release view vX.Y.Z` lista só `hx-linux-*`, `hx-harness-*`, `CHECKSUMS-*` e
  `manifest-*`.

## Contradições
Nenhuma registrada.

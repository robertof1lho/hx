---
title: Publicar uma release estável
type: concept
status: rascunho
updated: 2026-10-03
confidence: medium
summary: Passo a passo do operador para publicar uma release estável (tag vX.Y.Z) sem o workflow falhar por falta de secret ou de permissão.
sources: .github/workflows/release.yml
---

# Publicar uma release estável

O workflow `.github/workflows/release.yml` roda ao empurrar uma tag `v*` (ou por
`workflow_dispatch`). O job `create-release` sempre publica a release do GitHub com os
binários. Os jobs `publish-npm` e `publish-homebrew` dependem de configuração do
operador e **pulam com um aviso (`::notice::`)** quando ela falta, em vez de derrubar o
workflow. Uma tag com sufixo semver (`-rc1`, `-beta`) é prerelease e pula os dois.

## Passo a passo

1. **Secret `NPM_TOKEN`.** Em npmjs.com crie um *Automation token* com permissão de
   publicação em `@robertof1lho/hx`; no GitHub, em *Settings → Secrets and variables →
   Actions → New repository secret*, crie `NPM_TOKEN` com esse valor. Sem o secret,
   `publish-npm` pula (publicar no npm é irreversível, então nada é feito sem ele).
2. **Permissão para o PR do tap.** O `publish-homebrew` não faz push em `main`: empurra a
   branch `chore/homebrew-formula-vX.Y.Z` e abre um Pull Request com o bump de
   `formula/hx.rb`. Em *Settings → Actions → General → Workflow permissions* marque
   *Read and write permissions* e *Allow GitHub Actions to create and approve pull
   requests*. Sem isso o job pula com aviso e a branch fica empurrada: abra o PR à mão.
   Funciona com `main` protegida; o PR é mesclado por quem tem permissão.
3. **Confira o `main`.** CI verde e `package.json`/`npm-wrapper` coerentes com a versão.
4. **Crie a tag.** `git tag v0.1.0 && git push origin v0.1.0` (ou rode o workflow *Release*
   manualmente informando `0.1.0`).
5. **Acompanhe o workflow.** Em *Actions → Release* leia os avisos: `publish-npm pulado`
   indica secret ausente; `publish-homebrew sem PR` indica permissão do passo 2.
6. **Mescle o PR da formula** para os usuários de `brew install` receberem a versão.

## Verificação

- `gh run view` mostra os jobs `publish-*` como *skipped* ou *success*, nunca *failure*
  por falta de secret.
- `npm view @robertof1lho/hx version` devolve a versão publicada.
- `gh pr list --search "Homebrew formula"` mostra o PR aberto pelo workflow.

## Contradições
Nenhuma registrada.

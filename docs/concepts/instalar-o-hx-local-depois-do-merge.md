---
title: Instalar o hx local depois do merge
type: concept
status: rascunho
updated: 2026-10-12
confidence: medium
summary: Como o binário local `~/.local/bin/hx-exe` é reconstruído e trocado de forma atômica depois de um merge no main (scripts/install-local.mjs e o hook post-merge).
sources: scripts/install-local.mjs, scripts/git-hooks/post-merge, scripts/git-hooks/install.sh
---

# Instalar o hx local depois do merge

O `~/.local/bin/hx-exe` é o binário que o atalho do observatório (Super+Alt+O) e os runs
headless usam na máquina do operador. Ele não vem de release: sai do build do checkout. Em
2026-10-12 a 0.2.0 entrou no main e o `hx-exe` ficou na 0.1.0, porque nada o reconstruía.

## O script

`bun run install:local` (= `bun scripts/install-local.mjs`):

1. compila o alvo da máquina chamando `scripts/build.mjs --target linux-<arch>` (o mesmo build
   da release: versão do `package.json`, commit, piso e TUI do observatório embutidos);
2. copia `dist/hx-linux-<arch>` para um temporário no diretório do destino e exige que ele
   responda `version`; se falhar, nada é trocado e o script sai com erro;
3. copia o binário atual para `<destino>.prev` (um backup só, sobrescrito a cada instalação);
4. troca por `rename` do temporário sobre o destino: o destino nunca some e processos já
   rodando seguem no inode antigo;
5. imprime `versão antiga → versão nova`.

Opções: `--dest <caminho>` (padrão `$HX_INSTALL_DEST`, senão `~/.local/bin/hx-exe`),
`--skip-build` (usa o `dist/` que já existe) e `--from <binário>` (instala outro arquivo; usado
pelos testes). Com `CI` definido, ou fora de Linux x64/arm64, sai 0 com um aviso.

Para voltar à versão anterior: `mv ~/.local/bin/hx-exe.prev ~/.local/bin/hx-exe`.

## O hook post-merge

`scripts/git-hooks/post-merge` roda o script em segundo plano quando o branch atual é `main`
(merge `--no-ff` de um worktree ou `git pull`). A saída vai para
`~/.local/state/hx/install-local.log` (respeita `$XDG_STATE_HOME`); o hook sai 0 sempre, mesmo
sem `bun` ou com o build quebrado, então nunca bloqueia nem reprova o merge. O build leva
alguns minutos: confira o log antes de abrir o observatório logo depois de um merge.

O hook não vem ativo. Ative uma vez por clone com `sh scripts/git-hooks/install.sh`, que faz
`git config --local core.hooksPath scripts/git-hooks` e recusa sobrescrever um `core.hooksPath`
já configurado com outro valor. Como a configuração do clone vale para os worktrees dele, os
worktrees de feature também passam a usar `scripts/git-hooks`; o hook só age no `main`.

## Contradições
Nenhuma registrada.

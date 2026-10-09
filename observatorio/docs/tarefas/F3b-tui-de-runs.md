# Tarefa F3b: TUI dos runs em Ink

## Objetivo
Ver os runs de cada projeto e a linha do tempo de um run direto no terminal (também por `ssh`/`tmux`
num servidor), com uma TUI em Ink + React.

## Contexto
- `ink` 5, `react` 18, `@types/react` e `ink-testing-library` 4 já estão instalados
  (`package.json`); o `tsconfig.json` já compila `.tsx` (`jsx: react-jsx`). Não há rede no
  ambiente do agente: use só o que está instalado.
- Os dados vêm direto do disco, sem passar pela API: `readRun`/`listRuns` em
  `src/sources/runs.ts`, a linha do tempo em `src/sources/timeline.ts` e os projetos de
  `loadConfig` em `src/config.ts` (`observatorio.toml`). Leia esses arquivos antes de começar.
- A interface web da F3 (`public/format.js`) já tem funções de formatação (data, duração, USD,
  tokens, classe do desfecho). Reaproveite-as em vez de reescrever.
- Dados reais para testes em `test/fixtures/runs-reais/` (um run completo e uma pasta vazia).
- O operador lê em português: textos da TUI em pt-BR.

## Escopo
- Altere: crie `src/tui/` (componentes e ponto de entrada), acrescente o comando
  `bun src/cli.ts tui [observatorio.toml]` em `src/cli.ts` e o script `"tui"` em `package.json`;
  testes novos em `test/`.
- Leia: `src/**`, `public/format.js`, `docs/PRODUTO.md`, `test/fixtures/runs-reais/`.
- Permanece: `src/server.ts`, `src/sources/**`, `public/**`, `test/fixtures/**` e os testes atuais.

## Contrato
1. Três telas, navegadas pelo teclado: **projetos** (nome e quantidade de runs) → **runs** do
   projeto (do mais recente para o mais antigo: início, desfecho, USD, tokens, duração, tarefa
   truncada à largura) → **linha do tempo** do run (hora, tipo, `detail`).
2. Teclas: `↑`/`↓` (e `k`/`j`) movem a seleção; `Enter` entra; `Esc` (ou `Backspace`) volta;
   `r` recarrega do disco; `q` sai. Uma linha de ajuda no rodapé mostra as teclas da tela atual.
3. Listas maiores que a altura do terminal rolam mantendo a linha selecionada visível (a linha do
   tempo de um run real tem ~185 eventos).
4. O desfecho aparece com rótulo em texto e cor (concluído, falhou, em andamento, vazio); na linha
   do tempo, `phase_done` com `ok: false`, `review` reprovado e resultados `ERROR:`/`BLOCKED:` ficam
   destacados. Avisos (`warnings`) do run aparecem acima da linha do tempo.
5. Sem `observatorio.toml`, ou sem projetos, a TUI mostra uma mensagem explicando como configurar,
   em vez de uma tela vazia.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | A tela de projetos lista os projetos do config com a quantidade de runs | teste com `ink-testing-library` sobre um config temporário apontando para `test/fixtures/runs-reais` |
| 2 | `Enter` abre os runs do projeto; a linha do run real mostra desfecho `concluído`, USD e tokens do `report.json` | teste com `stdin.write` e `lastFrame()` |
| 3 | `Enter` num run abre a linha do tempo; `Esc` volta uma tela; `q` encerra | teste |
| 4 | Rolagem: com altura pequena, descer até o último evento mantém a seleção visível | teste com altura simulada e a linha do tempo real |
| 5 | Destaques do item 4 do contrato e rótulos de desfecho em texto | teste sobre o quadro renderizado |
| 6 | Mensagem de configuração quando não há projetos | teste |
| 7 | `bun src/cli.ts tui` inicia e sai com `q` | teste que roda o processo com stdin simulado, ou inspeção arquivo:linha do ponto de entrada |
| 8 | Portões verdes | `bun test`, `bun run typecheck` |

## Pronto quando
Os 8 critérios verificados, portões verdes, sem dependência nova além das já instaladas.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados; suposições.

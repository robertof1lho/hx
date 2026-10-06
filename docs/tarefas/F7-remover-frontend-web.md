# Tarefa F7: remover o frontend web — o observatório é só a TUI

## Objetivo
Decisão do operador (2026-10-05): "Teremos apenas o TUI, leve, prático e fácil de usar". O
observatório deixa de ter interface web; o servidor Bun fica só como API (`/api/*`), que é o
backend da TUI.

## Contexto
- Interface web: `public/` (HTML/CSS/JS sem build, da F3) servida por `src/server.ts`
  (`serveStatic`, `DEFAULT_PUBLIC_DIR`, rota que não começa com `/api`).
- A TUI (`tui/`) fala com `/api/*` e sobe o servidor sozinha (`tui/launcher.go`).
- Testes que tocam a web: procure por `public`, `serveStatic`, `index.html`, `text/html` em
  `test/`. Documentação: `docs/PRODUTO.md` (arquitetura e roteiro), `README.md`, `AGENTS.md`.

## Escopo
- Remova: `public/**`, o serviço de arquivos estáticos em `src/server.ts` (rotas fora de
  `/api` passam a responder 404 em JSON) e os testes da interface web.
- Altere: `src/server.ts`, `test/` correspondente, `docs/PRODUTO.md`, `README.md`/`AGENTS.md`
  se mencionarem a web.
- Permanece: toda a API `/api/*`, `tui/**`, `src/sources/**`, `src/vms/**`, `src/proxy/**`,
  `src/sessions/**`, `src/aggregates/**`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | `public/` não existe mais; `src/server.ts` não serve arquivos estáticos | `git ls-files public` vazio; leitura do código |
| 2 | `GET /` e qualquer rota fora de `/api` respondem 404 em JSON; todas as rotas `/api/*` seguem iguais | teste do servidor |
| 3 | A TUI segue funcionando: fixtures geradas do servidor (`tui/testdata/gen`) batem e os testes Go passam | `bun test` (inclui o gerador) e `bun run tui:test` |
| 4 | `docs/PRODUTO.md` descreve o observatório como TUI + API (sem interface web) | leitura |
| 5 | Portões verdes | `bun test`, `bun run typecheck`, `bun run tui:vet`, `bun run tui:test` |

## Pronto quando
Os 5 critérios verificados e os portões verdes.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos removidos/alterados; suposições.

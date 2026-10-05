# Tarefa F3: interface web dos runs

## Objetivo
Uma página local, servida pelo próprio observatório, para ver os runs de cada projeto e a linha do
tempo de um run, sem terminal.

## Contexto
- A API da F2 já existe: `GET /api/projects`, `GET /api/projects/:name/runs` e
  `GET /api/projects/:name/runs/:runId` (`{ summary, timeline }`). Leia `src/server.ts`,
  `src/sources/runs.ts` e `src/sources/timeline.ts` antes de começar.
- `docs/PRODUTO.md`: a interface é HTML/CSS/JS **sem build**, em `public/`; Bun puro, sem
  dependência de runtime.
- O operador lê em português: textos da interface em pt-BR.

## Escopo
- Altere: crie `public/index.html`, `public/app.js`, `public/styles.css`, `public/format.js`; em
  `src/server.ts`, acrescente só o serviço dos arquivos estáticos de `public/`; testes novos em
  `test/`.
- Leia: `src/**`, `docs/PRODUTO.md`, `test/fixtures/runs-reais/`.
- Permanece: as rotas `/api/*` e seus testes, `src/sources/**`, `test/fixtures/**`.

## Contrato
1. `GET /` serve `public/index.html`; `GET /<arquivo>` serve o arquivo de `public/` com o
   `content-type` certo (html, js, css). Caminho que sai de `public/` (`..`, `%2e%2e`, absoluto)
   responde `404`. Rotas `/api/*` continuam como estão.
2. A página mostra os projetos (nome e quantidade de runs); ao escolher um projeto, uma tabela de
   runs, do mais recente para o mais antigo: início (data e hora locais), tarefa, desfecho, fases,
   USD equivalente (4 casas), tokens (com separador de milhar) e duração.
3. O desfecho tem um rótulo e uma cor por classe: concluído (`completed`, `completed_unreviewed`),
   falhou (`halted_*`, `failed_*`), em andamento (`running`), vazio (`empty`). Cor nunca é a única
   pista: o rótulo em texto aparece sempre.
4. Ao escolher um run, a linha do tempo aparece: uma linha por evento com hora, tipo e `detail`;
   `phase_done` com `ok: false`, `review` reprovado e resultados que começam com `ERROR:` ou
   `BLOCKED:` ficam destacados. Avisos do resumo (`warnings`) aparecem no topo do detalhe.
5. As funções de formatação (data, duração, USD, tokens, classe do desfecho) ficam em
   `public/format.js`, um módulo ES sem acesso ao DOM, importado pela página e pelos testes.
6. Acessibilidade básica: navegação por teclado (projetos e runs são botões ou links), foco
   visível, tabela com `<th scope>`, `lang="pt-BR"`.
7. Erro da API (rede ou status ≠ 200) mostra uma mensagem na página em vez de quebrar.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | `/` e os arquivos de `public/` são servidos com o `content-type` certo; `..`, `%2e%2e` e caminho absoluto dão `404`; `/api/projects` continua respondendo | teste chamando o handler de `createServer` |
| 2 | `format.js`: data local, duração (`2 min 5 s`), USD com 4 casas, tokens com separador de milhar e a classe do desfecho para cada valor do item 3 | testes unitários importando `public/format.js` |
| 3 | `index.html` tem `lang="pt-BR"`, carrega `app.js` como módulo e tem regiões para projetos, runs e detalhe | teste que lê o HTML servido |
| 4 | `app.js` usa só as rotas `/api/*` da F2 e trata status ≠ 200 com mensagem na página | teste estático do código (busca das rotas e do tratamento de erro) ou teste com DOM simulado sem dependência nova |
| 5 | Desfecho com rótulo em texto e classe CSS; destaque de falhas na linha do tempo (item 4) | testes de `format.js` + inspeção arquivo:linha de `app.js`/`styles.css` |
| 6 | Foco visível (`:focus-visible`) e cabeçalhos de tabela com `scope` | inspeção arquivo:linha |
| 7 | Portões verdes, sem dependência nova | `bun test`, `bun run typecheck` |

## Pronto quando
Os 7 critérios verificados, portões verdes.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados; suposições.

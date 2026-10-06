# Tarefa F2: API HTTP dos runs

## Objetivo
Servir os resumos de run (F1) e a linha do tempo de um run por HTTP, para a interface da F3.

## Contexto
- `src/sources/runs.ts` já tem `readRun` e `listRuns` (F1/F1b). Leia-o antes de começar.
- `docs/PRODUTO.md`: arquitetura (`Bun.serve`, porta padrão `4317`, `observatorio.toml`) e regras
  (só leitura, nunca servir `.env` nem chave, arquivo malformado vira aviso).
- Dados de teste reais em `test/fixtures/runs-reais/` (um run completo e uma pasta vazia).

## Escopo
- Altere: crie `src/config.ts`, `src/server.ts`, `src/sources/timeline.ts`, testes novos em `test/`,
  e um `observatorio.toml` de exemplo na raiz.
- Leia: `src/sources/runs.ts`, `docs/PRODUTO.md`, as fixtures.
- Permanece: `src/sources/runs.ts` (só leitura; se precisar de algo novo dele, exporte sem mudar o
  comportamento), `test/fixtures/**`.

## Contrato
1. `observatorio.toml` tem `port` e uma lista `[[projects]]` com `name` e `root`. `loadConfig(path)`
   lê o arquivo (TOML via import do Bun ou `Bun.TOML.parse`); sem arquivo, o padrão é porta 4317 e
   nenhum projeto.
2. `createServer(config)` devolve o handler testável (`fetch(req) → Response`) sem abrir porta;
   `src/server.ts` executado diretamente abre a porta.
3. `GET /api/projects` → `[{ name, runs }]` (quantidade de runs de cada projeto).
4. `GET /api/projects/:name/runs` → `RunSummary[]` de `listRuns(root)`.
5. `GET /api/projects/:name/runs/:runId` → `{ summary, timeline }`: `timeline` é a lista de eventos
   em ordem de `seq`, cada um com `seq`, `ts` (ISO), `kind`, `agent` (se houver) e um `detail` curto
   (até 200 caracteres) montado do evento — por exemplo, para `tool_call`: ferramenta e o começo do
   resultado; para `phase_done`: fase e `ok`; para `llm_call`: modelo, tokens e USD. Campos grandes
   (`inputMessages`, `toolCallDetails`, `args` e `result` inteiros) não vão para a resposta.
6. Projeto ou run inexistente → `404` com `{ "error": "<mensagem em português>" }`. Um `runId` só é
   aceito se casar com `^[A-Za-z0-9._-]+$` e não for `.` nem `..`; qualquer outro → `400`.
7. Respostas JSON com `content-type: application/json; charset=utf-8`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | `loadConfig` lê porta e projetos; sem arquivo, o padrão do item 1 | teste com toml temporário e com caminho inexistente |
| 2 | `/api/projects` e `/api/projects/:name/runs` respondem conforme os itens 3 e 4 com o projeto apontando para `test/fixtures/runs-reais` | teste chamando o handler de `createServer` |
| 3 | `/api/projects/:name/runs/:runId` do run real traz `summary` igual ao `readRun` e `timeline` em ordem de `seq`, com `ts` ISO e `detail` ≤ 200 caracteres | teste |
| 4 | A resposta da linha do tempo não contém `inputMessages` nem `toolCallDetails` | teste que busca essas chaves no JSON |
| 5 | `404` para projeto e run inexistentes; `400` para `runId` `..`, `.`, com `/` codificado (`%2F`) ou com caracteres fora do padrão | teste |
| 6 | `src/server.ts` sobe na porta configurada e responde `/api/projects` | teste que sobe em porta 0 (ou porta livre) e faz `fetch` |
| 7 | Portões verdes, sem dependência nova | `bun test`, `bun run typecheck` |

## Pronto quando
Os 7 critérios verificados com teste e os portões verdes.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados; suposições.

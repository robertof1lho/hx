# ADR-0025: MCP do hx como plano de controle assíncrono fora do jail

- **Status:** aceito
- **Data:** 2026-10-05
- **Relacionados:** ADR-0009, ADR-0012, SPEC-0004, SPEC-0011 (F37, substituído), SPEC-0013 (Q31, Q48, Q55, Q56)

## Contexto
Decisão do operador (2026-10-05): "quero seguir sua proposta de asynchronous control interface
para MCP do hx". Uso real no mesmo dia mostrou três defeitos do `hx mcp`:

1. **Síncrono:** cada `hx__<workflow>` segurava a requisição MCP até o fim do run (10–40 min). A
   sessão que chamou ficava presa e, como o servidor stdio é filho dela, o run morria quando a
   sessão reiniciava — e ela reiniciou três vezes naquele dia. Por isso os runs do observatório
   foram lançados por script (`setsid nohup bun src/cli.ts run --agentic …`), não pelo MCP.
2. **Estreito:** só os workflows; sem `--agentic`, sem escolher projeto ou worktree, sem consultar
   estado ou relatório, sem interromper.
3. **No jail errado:** a SPEC-0011 (F37) pôs o servidor inteiro dentro do `ai-jail`. O registro
   do projeto (`ai-jail -- hx mcp`) subia sem rede, chave do proxy nem `~/.bun` e caía com
   `CONNECTION_CLOSED`; o registro do usuário levava `--network --env … --map …` e o `ai-jail`
   gravava essas opções no `.ai-jail` do repositório (árvore suja). E os runs lançados de dentro
   ficariam num jail aninhado.

## Decisão
O servidor MCP é um **plano de controle fino que roda fora do jail** e nunca executa trabalho de
modelo no próprio processo. Ferramentas: `hx_start` (lança `hx run --run-id <id>` **destacado** —
`setsid`, sessão própria, stdio em `.ai/runs/<id>/process.log`, pid em `process.json` — e devolve
o runId na hora), `hx_status`, `hx_wait` (≤ 300 s, lê o disco, não segura o run), `hx_report`,
`hx_runs` (projeto e worktrees git) e `hx_interrupt` (SIGINT → `halted_user`, idempotente). Tudo
o que não é `start` lê o disco do run, então outra instância do servidor enxerga o mesmo estado e
o run sobrevive à morte da sessão. A garantia da F37 ("delegação não executa sem sandbox") passa
para o lugar certo: cada run executa as ferramentas pelo backend do projeto (`jail` por padrão,
falha fechado — Q31), com os próprios tetos (Q48) e modo de permissão (Q55).

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Manter o servidor no jail e só acrescentar ferramentas | O run destacado herdaria um jail sem rede/chave, aninhado ao do próprio run; o `ai-jail` continuaria regravando o `.ai-jail` do repo |
| Tarefas assíncronas do protocolo MCP (task/notification) | O run continuaria filho do servidor e morreria com a sessão; os clientes ainda não dão suporte uniforme |
| Servidor HTTP/daemon permanente | Mais uma peça para subir e vigiar; stdio + estado em disco resolve o caso sem daemon |
| Executar o run no processo do servidor e só não esperar | Morre com a sessão — o defeito 1 de novo |

## Consequências
- Mais fácil: qualquer cliente MCP (Claude Code, outro agente, o observatório) lança e acompanha
  runs longos sem script e sem prender a sessão; reinício da sessão não perde trabalho.
- Os `hx__<workflow>` síncronos continuam, com o aviso "Prefer hx_start" na descrição (A60).
- Registro: `claude mcp add -s user hx -- bun --env-file=<hx>/.env <hx>/src/cli.ts mcp` (sem
  `ai-jail` na frente); o `.mcp.json` do repo faz o mesmo para quem trabalha no hx.
- Revisar se: o protocolo MCP ganhar tarefas longas com suporte amplo nos clientes, ou se um run
  precisar de entrada do operador no meio (hoje não precisa — ADR-0024).

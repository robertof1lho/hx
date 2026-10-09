# Proposta — trace e observabilidade dos runs no observatório

Data: 2026-10-05. **Escopo decidido pelo operador:** só trace e observabilidade dos runs. A gestão
de sessões no estilo Kitaru (fila de atenção/triagem, ações e comandos de retomada, comparação de
runs, revisão com veredito) foi **descartada**. A pesquisa (`kitaru.md`, `panorama.md`) fica como
referência.

## O que entra

1. **Lista de runs** — estado/desfecho com `failureClass`, início, tarefa, modo, modelo(s),
   duração, US$, tokens, cache. (já existe; F3d-1)
2. **Detalhe do run = o trace**:
   - **Linha do tempo** de eventos com símbolos, abas por tipo, `n`/`N` entre erros, erros agrupados
     (F3d-2/F3d-2b, em curso);
   - **Árvore** gerente → filhos → chamadas no `--agentic`, com custo e desfecho por ramo
     (`child_start`/`child_done`, `delegate`/`delegate_done`) e repetições colapsadas
     ("`run_command` 6× com os mesmos argumentos");
   - marcos de fase (`phase_done`, `validation`, `review`, `commit_*`) e **tempo sem evento**
     destacado;
   - evento selecionado com todos os campos; ao vivo enquanto não houver `run_end`.
3. **Link para o trace no Langfuse** (prompts e saídas completos ficam lá) — depende do id do trace
   no run (tarefa #5 do hx).
4. **Custo e tokens** por modelo e por papel, com cache separado (F6).

## O que fica de fora
Fila de atenção, marcar como visto, comandos copiáveis de retomada, comparação de runs, KPIs de
gestão, replay/fork, anotação e veredito.

## Lacunas no dado do hx
| Lacuna | Para quê |
|---|---|
| id do trace do Langfuse no run (#5) | link do detalhe para o trace |
| modelo pedido × servido no `llm_call` quando o fallback troca | mostrar a troca no trace |

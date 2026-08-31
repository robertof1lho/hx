# ADR-0003: O orquestrador é código determinístico

- **Status:** aceito
- **Data:** 2026-08-30

## Contexto
É possível deixar um LLM decidir o próximo passo do workflow ("agente supervisor"). Isso
custa tokens em cada transição, é não-determinístico, difícil de testar e transforma
controle de orçamento em sugestão.

## Decisão
A máquina de estados (`IMPLEMENT → VALIDATE → CORRECT ↺ → REVIEW → DONE`) é Python puro.
Nenhum modelo decide transição, retry, escalonamento ou parada. Modelos são chamados
**dentro** dos estados.

## Alternativas consideradas
| Opção | Qualidade | Custo | Latência | Manutenção |
|---|---|---|---|---|
| Supervisor LLM | variável | +1 chamada por transição | pior | difícil de testar |
| Grafo declarativo (framework) | boa | baixo | boa | dependência + DSL a aprender |
| Máquina de estados em código | previsível | zero | melhor | **testável offline** |

## Consequências
Fácil: testar o fluxo inteiro com um LLM falso; garantir que o orçamento é obedecido.
Difícil: fluxos muito dinâmicos exigem editar código — aceito, é o comportamento desejado.
Reversão: um estado poderia consultar um LLM para roteamento sem alterar o resto.

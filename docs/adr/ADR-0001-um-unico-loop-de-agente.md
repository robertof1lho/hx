# ADR-0001: Um único loop de agente, com perfis como dados

- **Status:** aceito
- **Data:** 2026-08-30

## Contexto
O harness precisa de agente principal, pesquisador e revisor. A tentação é criar uma
classe por papel. As fontes primárias (Anthropic, *Building Effective Agents*; Cognition,
*Don't Build Multi-Agents*) convergem: o ganho não vem de mais agentes, vem de contexto
isolado e verificação externa. Papéis são configuração, não arquitetura.

## Decisão
Existe **um** `AgentLoop`. Um agente é um arquivo markdown com frontmatter (`model`,
`tools`, `max_iterations`) mais o corpo como system prompt. Sub-agente é o mesmo loop com
outro perfil, um `ToolRegistry.subset()` e um `Budget.child()`.

## Alternativas consideradas
| Opção | Prós | Contras | Por que não |
|---|---|---|---|
| Classe por papel | tipos explícitos | duplicação do loop; papel novo = código novo | fere DRY e ortogonalidade |
| LangGraph/CrewAI | pronto | abstração que precisa ser entendida por baixo mesmo assim | dependência grande para um loop de 60 linhas |
| Loop único + perfis | papel novo = 1 arquivo; um só lugar para corrigir bugs | menos type safety no perfil | **escolhida** |

## Consequências
Fácil: adicionar papéis, testar o loop uma vez, trocar modelo por papel.
Difícil: comportamentos radicalmente diferentes por papel — se aparecerem, revisitar.
Reversão: barata; o loop é pequeno e tem teste de ponta a ponta com LLM falso.

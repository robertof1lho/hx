# ADR-0006: Modo agêntico — o orquestrador é o próprio modelo

- **Status:** aceito
- **Data:** 2026-08-31

## Contexto

O ADR-0003 fixou o orquestrador como código determinístico. Este ADR não revoga
aquele — adiciona um segundo modo, porque a pesquisa mostra que a resposta certa
depende da tarefa, não é uma verdade universal.

**Evidência levantada (fontes primárias, ago/2026):**

- **Google Research**, "Towards a Science of Scaling Agent Systems" (arXiv
  2512.08296, jan/2026 — 180 configurações controladas, 5 arquiteturas, 4
  benchmarks): coordenação multi-agente melhora 80,9% em tarefas paralelizáveis
  (raciocínio financeiro decomponível), mas **toda** variante multi-agente testada
  piora 39-70% em tarefas de raciocínio sequencial estrito — a sobrecarga de
  comunicação fragmenta o raciocínio. Identificaram também um "tool-coordination
  trade-off": quanto mais ferramentas uma tarefa exige (ex.: um agente de código com
  16+ ferramentas), maior o imposto de coordenar múltiplos agentes. E o achado mais
  relevante para segurança: sistemas independentes sem supervisão amplificam erro
  17,2×; um orquestrador central contém isso a 4,4× — funciona como "gargalo de
  validação".
- **A própria Anthropic**, sobre o sistema orquestrador-workers de pesquisa deles
  (+90,2% sobre agente único, ~15× mais tokens): "excelem em problemas divisíveis em
  vertentes paralelas de pesquisa, mas são menos eficazes para tarefas fortemente
  interdependentes como programação" — dito pelos próprios autores do padrão.
- **Cognition/Devin**, "Multi-Agents: What's Actually Working" (abr/2026): um Devin
  gerente já orquestra Devins-filho em produção para tarefas grandes, mas exigiu mais
  engenharia de contexto que o esperado para corrigir três falhas recorrentes:
  gerentes treinados para delegação de escopo pequeno tendem a ser prescritivos
  demais quando não têm contexto profundo; agentes assumem que compartilham estado
  com os filhos quando não compartilham; comunicação entre agentes não acontece por
  padrão, porque os modelos não foram treinados para isso. A forma recomendada:
  **map-reduce-and-manage** — um gerente divide, os filhos executam, o gerente
  sintetiza. Enxames não-estruturados (agentes negociando livremente entre si) são,
  nas palavras deles, "majoritariamente uma distração".

**Conclusão da pesquisa aplicada a este harness:** programação é o caso onde a
literatura é mais cética sobre multi-agente ingênuo — edições no mesmo arquivo são
sequenciais e dependentes por natureza. Isso não significa não construir o modo; a
Cognition prova que funciona em produção quando desenhado como map-reduce-and-manage,
com escopo estreito por trabalhador e um gargalo de validação central. É exatamente
esse desenho que foi implementado.

## Decisão

**Modo novo, adicionado ao lado do determinístico — nenhum dos dois substitui o
outro.** `hx run --agentic "tarefa"` roda um perfil `manager` (`.ai/agents/manager.md`)
no mesmo `AgentLoop` de sempre, sem `orchestrator/machine.py` no caminho: quando o
manager para de emitir tool calls, a execução termina — não existe uma sequência de
estados fixa esperando por ele.

Conforme a resposta explícita à pergunta de escopo: **a única garantia que continua
sendo código é validação determinística antes de qualquer commit.** Tudo o mais —
quando validar, se revisar, quem revisa, quantas vezes corrigir — é decisão do
manager, guiada pela skill `orquestracao-de-time` (eager, carregada sempre).

### Como a garantia única é implementada

`harness/tools/agentic.py::commit` roda `run_gates()` internamente e **recusa** o
`git commit` se algo falhar — não existe um caminho de código dentro da ferramenta
que chegue ao commit sem os portões verdes primeiro. Não é uma instrução no prompt
que o modelo pode ignorar; é a única porta de saída que a ferramenta oferece. Testado
em `tests/test_agentic_tools.py`, inclusive com spy confirmando que `run_gates` é
sempre chamado antes de qualquer tentativa de commit.

### O time: map-reduce-and-manage, não enxame

- `manager` — não escreve código. Só lê, delega, valida, commita.
- `implementer` — escopo estreito: implementa a tarefa que recebeu, não decompõe.
- `researcher`, `reviewer` — os mesmos do modo determinístico, reutilizados.
- `spawn_team` (novo tool) — despacha uma lista de `{agent, task}` em paralelo
  de verdade (`ThreadPoolExecutor`) e devolve os relatórios agregados. Os
  trabalhadores não se comunicam entre si — só o manager vê os resultados. Isso é
  deliberado: é o "map-reduce", não o "enxame não-estruturado" que a Cognition
  descarta.
- `delegate` (já existente) continua disponível para trabalho **sequencial** — a
  skill instrui o manager a preferir `delegate` repetido quando um passo depende do
  anterior, e `spawn_team` só quando os passos são genuinamente independentes.

### Orçamento: rede de segurança, não governança

O manager decide a ordem do trabalho; código não força mais um teto por-fase. Mas
"o modelo decide tudo" não significa "sem limite nenhum" — mesmo as cinco
arquiteturas canônicas do estudo do Google Research definem `k = máximo de
iterações por agente` como parte estrutural da arquitetura, não como imposição de
fluxo. `[budget_agentic]` no `config.toml` é esse mesmo tipo de limite: um teto de
último recurso, deliberadamente mais generoso que `[budget]` (US$ 5,00 vs US$ 0,50
por padrão), que só existe para impedir runaway literal — não para ditar quando
validar ou revisar.

## O que ficou de fora deliberadamente

| Não fizemos | Por quê |
|---|---|
| Comunicação direta entre trabalhadores | Cognition chama isso de distração; adiciona complexidade sem benefício demonstrado |
| Reviewer cross-family obrigatório em código | Pergunta explícita do usuário — fica recomendado na skill, não imposto |
| Orçamento por fase / circuit breaker rígido | Pergunta explícita do usuário — vira rede de segurança generosa, não governança |
| `spawn_team` decidir sozinho o que é paralelizável | Risco alto por natureza (edição de arquivo compartilhado); a skill instrui o manager a decidir isso explicitamente e a favorecer sequencial na dúvida |

## Consequências

**Fácil:** trocar entre os dois modos por flag de CLI (`--agentic`), sem duplicar
plumbing — `Orchestrator.run_agentic()` reaproveita `_build_registry`,
`with_eager_skills`, `runner_for`, todos já existentes.

**Difícil:** o modo agêntico não é determinístico o suficiente para testar como o
modo state-machine testa (23 dos 35 testes atuais são do modo antigo, exercitando
ordem fixa). Os testes novos (`test_run_agentic.py`, `test_spawn_team.py`,
`test_agentic_tools.py`) provam a única propriedade estrutural garantida — validação
antes de commit — e a mecânica de paralelismo, não um fluxo específico, porque não
existe fluxo específico para testar.

**Risco assumido conscientemente:** a própria pesquisa que embasa este ADR é cética
sobre multi-agente para código exatamente pela natureza sequencial do trabalho. Se em
uso real o modo agêntico gerar mais trabalho perdido (edições conflitantes, decisões
de decomposição ruins) do que o modo determinístico evita, isso é esperado pela
literatura, não uma falha de implementação — nesse caso, o modo determinístico
continua disponível e é a recomendação por padrão para tarefas onde os passos
dependem uns dos outros.

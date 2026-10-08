# ADR-0032: Como as skills chegam aos agentes dentro do run

- **Status:** aceito
- **Data:** 2026-10-08
- **Relacionados:** ADR-0002 (divulgação progressiva, emendado aqui), ADR-0026 (piso embutido),
  ADR-0021 (memória), SPEC-0013 (Q10, Q41, Q44)

## Contexto

O ADR-0002 pôs no prompt só nome e descrição de cada skill (`<available_skills>`) e deixou o
corpo para `skill_open`. Nos 25 traces locais de runs reais (2026-10-04 a 10-07; kit de skills
`pesquisas/skills/KIT.md`, achado A1), `skill_open` foi chamada **uma** vez, pelo `reviewer`
abrindo a própria skill que já era eager. Os corpos de `main.md` e `implementer.md` nomeiam
`diagnostico-de-bugs` com o gatilho, e mesmo assim ela nunca abriu.

Ao mesmo tempo, o catálogo ia inteiro para todo agente com contexto do projeto, inclusive perfis
sem `skill_open` (o `reviewer` e o `reader` têm lista explícita de ferramentas sem ela), e as
skills de operador (`hx-*`, para Claude Code, Codex e a CLI) ocupariam o prefixo de todo run.

Eager também custa: o eval de skill `tdd` (k=3, 2026-10-08) deu +22 p.p. no Haiku 4.5 (~34% mais
tokens) e nenhum ganho no Sonnet 5 (~12% mais tokens; em k=1 tinham sido ~70%)
(`docs/concepts/fila-de-trabalho.md`, medições de 2026-10-08).

## Decisão

Dentro de um run, uma skill chega por uma de três vias, nesta ordem de garantia:

1. **E — eager** (`eager_skills` no perfil): o corpo entra no system prompt. Só para a skill que
   o perfil usa em quase todo run (`tdd` em `main`/`implementer`, `orquestracao-de-time` no
   `manager`, `revisao-dois-eixos` no `reviewer`, `pesquisa-com-evidencias` no `researcher`,
   `wiki`/`modelo-de-dominio` no `curator`). Nova skill eager só com eval que mostre ganho.
2. **T — nomeada na tarefa**: o texto que o hx gera ou o brief do `manager`/`planner` manda
   `skill_open("<nome>")` no momento em que ela vale. Código: o handoff do CORRECT nomeia
   `diagnostico-de-bugs` quando o mesmo portão falha pela 2ª vez no run
   (`gateFailureFeedback`, contagem em `state.data.gateFailures`); a tarefa do `hx fix-ci`
   (`ciTask`) nomeia `ci-vermelho`; a skill `orquestracao-de-time` e o `planner` mandam escrever
   "follow `refatoracao-ampla`" / `conflitos-de-merge` / `diagnostico-de-bugs` no passo ou na
   tarefa do filho.
3. **C — nomeada no corpo do perfil** com o gatilho, e o **catálogo** `<available_skills>`:
   menor garantia; servem sobretudo ao operador e ao modelo forte.

O catálogo passa a ser **por perfil**:

- `skills: a, b` no frontmatter do perfil (`src/subagents/profiles.ts`): o perfil vê só as
  listadas. Ausente = todas as skills do run menos as de operador; vazio (`skills:`) = nenhuma.
  Não muda `eager_skills` nem o que `skill_open` abre pelo nome.
- `audience: operator` no frontmatter da skill (`src/skills/loader.ts`): fica fora do catálogo de
  quem não a lista. As nove `hx-*` são de operador.
- Perfil do loop do hx com lista explícita de ferramentas sem `skill_open` não recebe catálogo
  (X4): o `reviewer` e o `reader` deixam de ver nomes que não conseguem abrir. Lista vazia (o
  registry inteiro) e runtimes externos seguem como antes.
- O contexto estável do run é montado uma vez com o catálogo padrão (Q41, cache); cada agente do
  workflow, o gerente, a sessão e o worker recebem o seu (`scopeCatalog`, `catalogBlock`). O
  worker vê ainda só as skills que a capacidade concede (Q44).

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Manter o catálogo único para todos | Perfis sem `skill_open` recebem nomes que não abrem; as `hx-*` de operador engordam o prefixo de todo run |
| Só `skills:` no perfil, sem `audience` | Cada perfil com `skill_open` teria de listar à mão todas as skills de desenvolvimento, e uma skill nova ficaria invisível até alguém atualizar todas as listas |
| Pasta própria para skills de operador | Muda as camadas de carga (ADR-0018, ADR-0026) e o empacotamento só para esconder nomes; um campo no frontmatter resolve no mesmo loader |
| Pôr o catálogo no system prompt de cada perfil | Muda a ordem medida da 1ª mensagem (Q41) e o fim da parte em cache; a troca do bloco mantém a posição |
| Tornar `tdd` eager só para modelo fraco (X14) | Exige um campo novo de eager condicionado a modelo; fica para quando o eval da `tdd` consolidada sair (k=3, Haiku e Sonnet) |

## Consequências

- Skill nova diz por qual via chega (E, T ou C); sem E ou T, conta-se com ela só fora do run.
- `perfis-repo.test.ts` confere que toda skill de `skills:`, `eager_skills` e do corpo do perfil
  existe. Hoje listam `skills:` o `planner`, o `researcher` e o `curator`.
- As ferramentas `memory_*` (X3) continuam fora dos perfis: o `run_end` já abre o handoff e o
  ai-memory consolida sozinho; nenhum trace mostrou falta delas. Revisar se um run precisar ler
  memória no meio do trabalho.
- **Gatilho para revisar:** traces com `skill_open` de skills C em ≥ 3 runs (a via C passa a
  valer), ou eval que mostre ganho de uma skill eager só em parte dos modelos.

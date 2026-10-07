# ADR-0020: Integração da wiki ao fluxo autônomo de implementação e de specs

- **Status:** aceito
- **Data:** 2026-10-03
- **Relacionados:** ADR-0002, ADR-0003, ADR-0014, ADR-0017, ADR-0019

## Contexto

O ADR-0019 criou a wiki (`docs/`, `hx wiki`, lint), mas só como ferramenta: um agente usa
a wiki se lembrar, e o gate de lint do `config.toml` só pega erros absolutos. Num fluxo 100%
autônomo isso não basta, por três razões medidas no código:

1. O contexto de cada run (`contextBlock()`) não sabia que a wiki existe; as instruções de
   fluxo ficavam no `CLAUDE.md`, que o `hx run` não injeta (só `AGENTS.md` (até 2026-10-06 em .ai/) e `CONTEXT.md`).
2. Um gate de lint absoluto bloqueia toda run por backlog alheio (hoje 19 avisos antigos) ou
   deixa passar o que a run piorou (avisos não reprovam).
3. A página que cita um arquivo que ainda existe, mas cujo comportamento mudou, é invisível
   para qualquer regra de lint. Só um julgamento a pega.

O orquestrador é determinístico (ADR-0003) e o contexto usa divulgação progressiva
(ADR-0002, ADR-0017). A integração deve seguir os dois: código decide o que dá para decidir;
LLM entra onde há julgamento, sem chamada extra no caminho feliz.

## Decisão

A wiki entra no fluxo em quatro pontos, todos no orquestrador (`src/orchestrator/machine.ts`,
`src/workflows/`), ativos só quando o projeto tem `docs/index.md`, `[wiki].enabled` (padrão) e
ops no mesmo sistema de arquivos (`local` ou `jail`):

1. **Briefing no contexto** (`src/wiki/briefing.ts`). Catálogo compacto (id, status, título,
   caminho), propostas em aberto e as regras de uso. As páginas que a tarefa nomeia por ID, ou
   a spec de `--spec`, entram inteiras, com teto de bytes. Palavras do título que coincidem com a
   tarefa viram só um caminho sugerido. Nenhum LLM escolhe o que entra.
2. **Portão de regressão no VALIDATE** (`src/wiki/gate.ts`). O harness regenera `docs/index.md`
   (derivado, não se cobra do agente), compara o lint com o baseline tirado no início da run e
   reprova só o que a run introduziu: qualquer erro, mais os avisos `caminho-quebrado`,
   `ref-corpo`, `supersessao`, `status-desconhecido` e `pagina-longa`. `orfa` e a idade de
   propostas ficam de fora (punir criar página, ou depender do calendário). Só roda com o código
   verde; o feedback volta pelo CORRECT que já existe.
3. **Fechamento de spec** (`hx run --spec SPEC-NNNN`). No `implement`, a spec alvo não pode
   seguir `proposta` ao fim; o julgamento (`implementada` ou `parcial`) continua do agente, o
   harness só exige que tenha acontecido e registra no log quando a run conclui.
4. **Impacto no revisor** (`src/wiki/impact.ts`). Do `git status`, o harness lista as páginas
   vivas que citam arquivos alterados e não foram editadas, e passa a lista ao revisor que já
   roda. É assim que a defasagem semântica chega a um julgamento sem custo extra.

Além disso, o workflow **`spec`** (`src/workflows/spec.ts`, `hx run --workflow spec "<pedido>"`)
desenvolve uma SPEC com o perfil `curator`: DRAFT → VALIDATE → CORRECT ↺ → REVIEW. O VALIDATE é
código: completude da spec (`src/wiki/spec-check.ts`: seções, critérios com "Como se verifica",
sem texto de template nem `<marcadores>`), escopo (nada fora de `docs/`) e o mesmo portão de
regressão. O revisor recebe a orientação de julgar o mérito de uma spec, não de código.

Toda edição de `docs/` numa run vira entrada automática no `log.md`. Os artefatos do próprio
harness (o diretório de runs, `runsDir` da config) são excluídos da análise de escopo e de impacto.

## Alternativas consideradas

| Alternativa | Por que não |
|---|---|
| Fase DOCS com o curador em toda run | Uma chamada de LLM por run, quase sempre desnecessária. O portão determinístico mais o revisor cobrem o caso comum de graça. |
| Gate de lint absoluto (só o shell gate) | Bloqueia trabalho por backlog alheio; é o motivo do baseline. O gate do `config.toml` continua, para o `hx check`. |
| Pré-carregar páginas por similaridade de palavras | Gasta contexto com palpite. Só o ID explícito carrega corpo; o resto é um caminho sugerido. |
| O orquestrador marcar a spec como `implementada` sozinho | Afirmaria cumprimento de critérios que ele não verificou. Fica com o agente, com revisão. |
| Hook de fim de tarefa que reescreve páginas com LLM | Automação sem gate humano é o modo de falha mais citado do padrão (ADR-0019). |
| Pôr as regras de fluxo só no `CLAUDE.md` | O `hx run` não o injeta. O briefing as leva no contexto. |

## Consequências

- Caminho feliz sem custo de LLM extra no `implement`: o briefing e o gate são código.
  O pior caso é um ciclo de correção a mais quando a run deixa a wiki pior.
- A wiki nunca piora por uma run autônoma sem alguém (gate ou revisor) ver, mas o backlog
  antigo permanece onde está.
- Limites conhecidos: o modo `--agentic` recebe o briefing, mas não o portão (não há fase de
  VALIDATE); backends `ssh` e `container` desligam a wiki (o harness lê `docs/` no próprio
  disco); o impacto depende de o projeto ser um repositório git; defasagem semântica sem
  citação de caminho continua só com o humano.
- Armadilha registrada: o runner de workflows trata `DONE` como sentinela terminal e não
  executa a fase. Qualquer trabalho de fechamento roda na última fase antes dele.
- Gatilho para revisar: se o ruído de `caminho-quebrado` em runs legítimas passar de um ciclo
  de correção por run, afrouxar a regra; se wiki e código divergirem sem o gate pegar, trazer o
  curador como fase condicional.

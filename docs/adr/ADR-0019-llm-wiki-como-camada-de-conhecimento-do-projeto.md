# ADR-0019: LLM wiki como camada de conhecimento do projeto

- **Status:** aceito
- **Data:** 2026-10-03
- **Relacionados:** ADR-0001, ADR-0002, ADR-0003, ADR-0014, ADR-0018

## Contexto

A documentação do `hx` (`docs/adr`, `docs/spec`, `docs/research`) já é, na prática, uma
base de conhecimento lida e escrita por agentes. Mas não tinha operações nem garantias:
nada impedia um link quebrado, uma ADR substituída sem marca, uma spec que cita arquivo que
sumiu, nem duas páginas sobre o mesmo assunto. Um agente que lê uma página desatualizada
recebe contexto confiantemente errado, que é pior que contexto nenhum.

O padrão "LLM wiki" (Karpathy, abr/2026) descreve o remédio: fontes brutas imutáveis, uma
wiki Markdown mantida pelo agente, e um esquema que fixa as convenções; com três operações,
ingerir, consultar e linter. A pesquisa que embasou esta decisão (conversa de 2026-10-03)
separa o que é evidência do que é opinião: o ganho de acumular conhecimento compilado é
plausível, mas as afirmações de eficiência em blogs não têm metodologia, o limite de escala
(~100 a 1.000 páginas) é heurística, e o risco central é a wiki envelhecer sem aviso.

## Decisão

`docs/` passa a ser a wiki do projeto, com três camadas e operações determinísticas:

1. **Fontes brutas** em `docs/raw/`, imutáveis, com `source_url`, `ingested` e `sha256`.
2. **Wiki**: ADRs, SPECs, pesquisas (formato legado, cabeçalho em bullets) e **conceitos** em
   `docs/concepts/` (frontmatter). Não migramos as páginas existentes.
3. **Esquema**: `docs/WIKI.md`, mais a skill `wiki` e o perfil `curator` para os agentes.

Tudo o que dá para decidir sem LLM é código (`src/wiki/`, comando `hx wiki`): numeração e
templates (`new`), ingestão com hash (`ingest`), índice gerado (`index`), log só de
acréscimos (`log`), resumo de sessão (`orient`) e **lint** (`lint`). O lint é portão do
`hx check`: erros reprovam, avisos são a fila de manutenção. O LLM entra só onde há
julgamento: compilar uma fonte num conceito, redigir uma spec, resolver uma contradição.

Regras de consistência fixadas aqui: fonte bruta não muda; contradição é registrada, não
apagada; substituição, não deleção; todo conceito cita fontes que existem; um único
escritor (o `curator`) grava em `docs/`, com o PR como gate humano.

## Alternativas consideradas

| Alternativa | Por que não |
|---|---|
| Só `CLAUDE.md`/`AGENTS.md` | Não escala: a skill do repo manda mantê-lo curto, e ele não guarda decisão, glossário e fontes. |
| RAG sobre `docs/` (embeddings) | Infra e dependência (T1) para um corpus de dezenas de páginas; índice + contexto bastam nessa escala. Gatilho para reabrir: passar de ~200 páginas. |
| Migrar todos os docs para frontmatter | Reescreve 31 documentos de ganho nulo; o parser lê os dois formatos. |
| Lint feito pelo LLM | Caro, não reprodutível e não pode ser portão. Os checks são de regra, não de julgamento. |
| Hook que atualiza a wiki ao fim de cada tarefa | Automação sem gate humano é o modo de falha mais citado do padrão. Fica para depois, atrás do `curator`. |

## Consequências

- Mais fácil: criar e numerar docs, achar o que já existe, detectar link quebrado, página
  órfã, fonte alterada e spec que cita código que sumiu; onboarding de agente em 3 passos.
- Mais difícil: toda página nova de conceito precisa de `summary` e `sources`, senão o lint
  reprova. É intencional: página sem fonte é o que o padrão proíbe.
- O lint não detecta uma premissa que ficou falsa por motivo externo. Só um humano ou o
  `curator`, revalidando, pega isso; o aviso `conceito-parado` (90 dias) é só um lembrete.
- `caminho-quebrado` e `supersessao` já acusaram 19 avisos reais nos docs existentes (ex.:
  SPEC-0008 cita arquivos da TUI que não existem mais). Ficam como backlog; não bloqueiam o
  `hx check`.
- Gatilho para revisar: wiki acima de ~200 páginas (considerar busca híbrida), ou mais de um
  agente precisando escrever em `docs/` ao mesmo tempo (considerar locking).

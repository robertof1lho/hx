# ADR-0035: Curador worker entrega o ADR no relatório e o harness o grava

- **Status:** proposta
- **Data:** 2026-10-08
- **Relacionados:** ADR-0016 (worker sob jail), ADR-0019 (wiki: ADR é a autoridade, substituir e não apagar), ADR-0020 (workflow `spec`)

## Contexto

No workflow `spec`, o curador roda como o worker `wiki-curator` (escrita só em `docs/**`). O
`adrStep` de `src/workflows/spec.ts` reservava um número e mandava o worker gravar
`docs/adr/ADR-NNNN-<slug>.md` com `write_file`, mas `docs/adr/**` é caminho protegido
(`src/permissions/paths.ts`, hook `.ai/hooks/protected_paths.ts`): a escrita voltava `BLOCKED`.
No run `20261007T105559-261b5e` o curador gastou iterações no ADR bloqueado, a spec citou um
ADR-0029 que não existia (`ref-corpo` no `wiki-regressao`) e o rascunho do ADR saiu `aceito`.

A proteção existe porque ADR é a autoridade do projeto (ADR-0019): nenhum agente reescreve um ADR
já gravado; muda-se por supersessão.

## Decisão

O worker não ganha escrita em `docs/adr/`. Ele devolve o ADR no relatório final, sob `ADR
proposta`, num único bloco cercado que abre com `# ADR-NNNN: <título>` no número reservado. Depois
que o worker termina (`completed`), o orquestrador (`src/wiki/proposed-adr.ts`, chamado por
`runCurator`) grava o arquivo em `docs/adr/ADR-NNNN-<slug>.md`:

- só no número reservado da run, fixo do DRAFT ao CORRECT (`state.data.adrReserved`);
- com `Status: proposta` forçado, qualquer que seja o status escrito pelo curador;
- só se nenhum outro arquivo usa o número; o arquivo que a própria run gravou pode ser regravado
  num CORRECT. Número ocupado reprova o portão `adr-proposta`;
- um bloco de outro número é ignorado.

A spec cita o número reservado. Se o ADR não for entregue, a citação cai no `ref-corpo` do
`wiki-regressao` e a run volta ao CORRECT; o índice e o log seguem pelo fechamento da wiki.

## Alternativas consideradas

| Alternativa | Por que não |
|---|---|
| Liberar ao worker a criação só do arquivo no número reservado | Abre um caminho protegido a um agente LLM e exige estado da run dentro do hook e do classificador; "só criar" quebra o CORRECT (o worker não poderia corrigir o próprio ADR) e o status `proposta` ficaria a cargo do modelo. |
| Não reservar número e deixar o ADR só no relatório | Deixa a decisão fora da wiki e a spec sem ID para citar; um humano teria de transcrever. |

## Consequências

- `docs/adr/**` continua protegido para todo agente; só código determinístico do harness cria o
  ADR, sem sobrescrever página alheia.
- O curador redige o ADR como texto, sem ferramenta de escrita: um bloco malformado (sem o H1 do
  número) simplesmente não é gravado, e a citação na spec reprova a validação.
- No modo em processo (sem o worker), o curador segue criando com `hx wiki new adr`.
- Revisar se uma run precisar de mais de um ADR: hoje só um número é reservado.

# WIKI — esquema do conhecimento do projeto

Este arquivo é o **esquema** da wiki: as regras que todo agente e todo humano seguem ao
ler ou escrever documentação em `docs/`. Ele é curto de propósito; mude-o por PR.

A wiki segue o padrão "LLM wiki": o conhecimento é **compilado uma vez** em páginas
Markdown interligadas e mantido, em vez de redescoberto a cada sessão. Três camadas:

| Camada | Onde | Quem escreve |
|---|---|---|
| Fontes brutas | `docs/raw/` | `hx wiki ingest`. **Imutáveis** depois de gravadas. |
| Wiki | `docs/adr`, `docs/spec`, `docs/research`, `docs/concepts`, `docs/domain` | Humanos e o agente curador. |
| Esquema | este arquivo e o `CLAUDE.md` | Humanos, por PR. |

`docs/index.md` (catálogo) e `docs/log.md` (histórico) são gerados por `hx wiki`; não os edite à mão.

## Tipos de página

| Tipo | Pasta | Cabeçalho | Quando criar |
|---|---|---|---|
| ADR | `docs/adr/ADR-NNNN-slug.md` | bullets `- **Status:**`, `- **Data:**` | Decisão cara de reverter. |
| SPEC | `docs/spec/SPEC-NNNN-slug.md` | idem | Trabalho a construir, com critérios verificáveis. |
| Pesquisa | `docs/research/RESEARCH-NNNN-slug.md` | idem | Uma pergunta respondida com fontes; não obriga a nada. |
| Conceito | `docs/concepts/slug.md` | frontmatter (`title type status updated summary sources`) | Síntese de 2 ou mais fontes, ou central a uma. |
| Fonte bruta | `docs/raw/slug.md` | frontmatter (`source_url ingested sha256`) | Via `hx wiki ingest`. |
| Feature | `docs/features/SPEC-NNNN-slug.md` | blocos `<!-- hx:gerado:<bloco> -->` gerados pelo código + Resumo, Entrada de changelog, Pendências | Gerada no fechamento de uma spec (`hx run --spec`, fases DOCUMENT e ARCHIVE) ou por `hx wiki feature SPEC-NNNN`; o status da spec aponta para ela (SPEC-0016). |
| Mapa de contextos | `docs/domain/mapa-de-contextos.md` | tabela com as colunas Contexto, Propósito, Glossário e, opcional, `## Relações` | Quando o projeto tem mais de um contexto delimitado; nunca vazio. |

Crie com `hx wiki new <adr|spec|research|concept> "<título>"`: numera, preenche e registra no log.

## Status

`proposta` → `aceito` / `implementada` → `substituído por <ID>`. Pesquisas: `rascunho` →
`concluída`. Conceitos: `vigente` / `contestado` / `rascunho`. Mantenha o ID do substituto no
texto do status; o lint confere que ele existe.

## Orientação (primeiro passo de toda sessão)

1. `hx wiki orient`: contagem por tipo, propostas em aberto, saúde do lint e as últimas
   entradas do log.
2. Leia `docs/index.md` e abra só as páginas relevantes à tarefa.
3. Antes de criar página nova, procure no índice: duplicar é o erro mais comum.

## Operações

**Ingerir.** `hx wiki ingest <arquivo> --url <origem>` copia a fonte para `docs/raw/` com
hash. Depois compile: crie ou atualize os conceitos afetados, cite a fonte em `sources`,
rode `hx wiki index`.

**Ingerir do ai-memory.** Conhecimento que só ficou no ai-memory chega à wiki por fonte
bruta, nunca sozinho (ADR-0021). Exporte a página com `memory_read_page` (ou as observações de
uma sessão com `memory_read_session_observations`), salve o JSON devolvido num arquivo (a página
`.md` do disco também serve) e rode `hx wiki ingest <arquivo> --from-ai-memory --workspace W
--project P` (ou `--url ai-memory://W/P/<página>`; o escopo nunca é adivinhado). A fonte vai
para `docs/raw/ai-memory-<página>.md` com `source_url: ai-memory://...`, `trust: untrusted`,
o conteúdo literal cercado e segredos redigidos; reingerir o mesmo conteúdo não muda nada. O
texto é histórico não confiável: o curador o destila **à mão** numa página, confere cada
afirmação no código, nos ADRs e nas specs, e cita a fonte em `sources`.

**Consultar.** Parta do índice, leia as páginas, responda citando-as. Se a resposta valer a
pena guardar, ela vira conceito ou pesquisa; consulta trivial não vira página.

**Especificar.** `hx wiki new spec` → preencher problema, decisões e **critérios com "Como
se verifica"** (§Domínio obrigatória; §Modelo e §Plano só quando servem) → status `proposta` → implementar (em worktree) → status `implementada` com o
commit ou PR como evidência → `hx wiki log spec "<ID> implementada"`.

**Linter.** `hx wiki lint` (portão do `hx check`): erros reprovam, avisos orientam
(`--strict` reprova avisos). Rode após mudar código citado por uma página. A regra
`dominio-coerente` confere a spec contra o mapa de contextos e o glossário (`.ai/CONTEXT.md`,
`.ai/contexts/*.md`) e, quando existem, §Modelo (invariante cita critério) e §Plano.

## Regras de consistência

1. **Fonte bruta não muda.** Correção vai na página compilada. O lint compara o sha256.
2. **Contradição não se apaga.** Registre as duas posições com data e fonte e marque o
   conceito como `contestado`.
3. **Substituição, não deleção.** A página nova diz `- **Supersede:** ID`; a antiga passa a
   `substituído por ID` e fica no repositório.
4. **Proveniência.** Todo conceito lista `sources` que existem; o lint reprova fonte ausente.
5. **Um escritor por vez.** Só o curador (ou o humano) grava em `docs/`; os demais agentes
   propõem. O gate humano é a revisão do PR.
6. **Páginas de conceito até 200 linhas.** Acima disso, divida por subtema.
7. **Decisão e porquê, não implementação.** Contratos, tipos e lógica ficam no código e nos
   testes. Se você explica código na wiki, o código precisa de docstring, não a wiki de página.
8. **Registre no log** toda ingestão, decisão e spec: `hx wiki log <operação> "<mensagem>"`
   (operações: ingest, query, lint, edit, decision, spec).

## No fluxo autônomo (`hx run`)

Quando o projeto tem `docs/index.md`, o harness integra a wiki sozinho; o agente não precisa
lembrar de nada disso, só obedecer ao que o portão cobrar (ADR-0020):

| Etapa | O que o harness faz |
|---|---|
| Contexto | Injeta o catálogo da wiki, as propostas em aberto e as páginas que a tarefa nomeia por ID (ou `--spec`), inteiras. |
| VALIDATE | Regenera `docs/index.md` e reprova só o que **esta run** piorou: link ou caminho quebrado, referência a ID inexistente, supersessão sem marca. O backlog antigo não bloqueia. |
| `--spec SPEC-NNNN` | A spec alvo não pode terminar `proposta`: marque `implementada` (ou `parcial`) com a evidência no status. |
| REVIEW | O revisor recebe as páginas que citam arquivos alterados e que você não editou. |
| Fim | `docs/log.md` ganha as entradas da run (spec fechada, páginas editadas). |

`hx run --workflow spec "<pedido>"` desenvolve uma spec de ponta a ponta com o curador: ele
escreve só em `docs/`, o harness confere completude, escopo e regressão, e um revisor julga o mérito.

## Comandos

```
hx wiki init                      cria o esqueleto (não sobrescreve)
hx wiki orient                    resumo de sessão
hx wiki new <tipo> "<título>"     nova página numerada, a partir do template
hx wiki ingest <arq> [--url U]    fonte bruta imutável com sha256
hx wiki ingest <arq> --from-ai-memory --workspace W --project P   exportação do ai-memory
hx wiki index [--check]           regenera (ou confere) docs/index.md
hx wiki log <op> "<mensagem>"     acrescenta ao log
hx wiki lint [--strict] [--json]  saúde da wiki
hx wiki feature SPEC-NNNN [--check]  gera (ou confere) a página da feature
```

# SPEC-0016 — Ciclo de vida DDD que fecha com a documentação da feature

- **Status:** implementada (2026-10-06, branch `worktree-perfis-padrao-skill-hx`): frentes L (`1e8dce7`) e D (`366a118`); §Domínio exigida em specs com Data ≥ 2026-10-07; DOCUMENT/ARCHIVE testados só com LLM falso
- **Data:** 2026-10-06
- **Depende de:** ADR-0019, ADR-0020, ADR-0026, SPEC-0015
- **Fontes:** pesquisa da sessão de 2026-10-06 (Evans, DDD Reference; Vernon; ddd-crew: bounded context canvas, aggregate design canvas, context mapping; Matt Pocock `domain-modeling`; GitHub spec-kit; Kiro; OpenSpec; Martraire, Living Documentation; Keep a Changelog), resumida na RESEARCH-0004 e no relatório da sessão; pedido do operador: o ciclo de implementação com DDD termina gerando a documentação da feature com os artefatos

## 1. Problema

O hx cobre especificar (workflow `spec`), implementar e verificar (`implement`, portões, revisor),
mas o ciclo não começa no domínio nem termina num registro da feature:
- **Começo:** o glossário é um `.ai/CONTEXT.md` plano, sem contextos delimitados nem mapa de
  contextos; a spec não tem seção de domínio, de modelo (agregados, invariantes, eventos) nem de
  plano de tarefas (`docs/templates/SPEC.md`, `src/wiki/spec-check.ts`).
- **Fechamento:** `--spec` só exige que o status saia de `proposta`/`rascunho`
  (`src/wiki/gate.ts`, conjunto `OPEN`); não confere que cada critério tem estado e evidência.
- **Registro:** não existe página da feature, changelog nem arquivamento. .ai/runs/ fica fora do
  git, então a evidência de cada run se perde se nada a destilar para `docs/`. O `report.json` não
  guarda a spec alvo nem o commit de base (`src/orchestrator/machine.ts`).

## 2. Decisões

- **D1 — Spec ancorada, cerimônia opcional.** As fases de domínio, desenho e plano são
  habilitadoras, não portões, para um bug pequeno não passar por tudo (crítica de Böckeler ao
  spec-first). Os portões só cobram uma seção quando ela existe.
- **D2 — Report com rastreio.** `report.json` ganha `spec` (o `--spec` do run) e `baseCommit`
  (HEAD no início do run).
- **D3 — Fechar exige evidência.** Com `--spec`, o portão `spec-evidencia` exige que a tabela de
  critérios tenha as colunas `Estado` e `Evidência` preenchidas em toda linha, e que evidência no
  formato `test/...` ou `arquivo:linha` aponte para um caminho existente.
- **D4 — Página da feature gerada.** Tipo novo `feature` em `docs/features/SPEC-NNNN-<slug>.md`.
  Blocos entre marcadores `<!-- hx:gerado:<bloco> -->` são gerados por código a partir dos runs da
  spec (`report.json.spec`) e do git: critérios × evidência, runs (desfecho, fases, correções,
  revisão, custo), portões, diff (`git diff --stat <baseCommit>..HEAD`), testes adicionados, ADRs
  criados ou citados, mudanças de glossário e páginas afetadas. O agente escreve só **Resumo**,
  **Entrada de changelog** e **Pendências**. `hx wiki feature SPEC-NNNN` gera; `--check` confere
  que os blocos gerados batem com uma renderização nova (como `index --check`).
- **D5 — DOCUMENT e ARCHIVE no `implement`.** Com `--spec`, depois do REVIEW aprovado e antes do
  DONE: DOCUMENT gera a página da feature e pede ao agente as três seções; ARCHIVE marca a spec
  `implementada (feature: docs/features/…; commit X)`, acrescenta a entrada em `CHANGELOG.md`
  (`## [Unreleased]`, categorias do Keep a Changelog) e registra no log da wiki.
- **D6 — Domínio na spec.** O modelo de spec ganha **§Domínio** (contexto, termos, história de
  domínio opcional em frases numeradas), **§Modelo** opcional (tabela por agregado:
  `Invariante | Comando | Evento | Estados`) e **§Plano** opcional
  (`| T# | Critérios | Altere | Depende |`). Critérios podem usar a forma EARS
  ("QUANDO … O SISTEMA DEVE …").
- **D7 — Contextos delimitados, criados sob demanda.** docs/domain/mapa-de-contextos.md (criado sob demanda)
  (contexto, propósito, relação e direção, segundo os padrões de context mapping) e glossário por
  contexto: seções `## <Contexto>` no `.ai/CONTEXT.md`, separadas em `.ai/contexts/<ctx>.md` só
  quando houver mais de um contexto. Nada é criado vazio.
- **D8 — Coerência de domínio no lint.** Regra `dominio-coerente`: todo contexto citado na §Domínio
  de uma spec existe no mapa, e todo termo listado existe no glossário; cada invariante da §Modelo
  cita pelo menos um ID de critério; com §Plano, todo critério é coberto por uma tarefa e nenhum
  arquivo aparece em duas tarefas da mesma onda.

## 3. Critérios de aceite

| # | Critério | Como se verifica |
|---|---|---|
| L1 | `report.json` de um run com `--spec SPEC-0001` traz `spec` e `baseCommit` | teste em `test/orchestrator/` |
| L2 | Com `--spec`, o portão falha enquanto alguma linha de critério não tem `Estado` e `Evidência`, ou cita test/x.test.ts/`arquivo:linha` inexistente; passa com tudo preenchido | testes em `test/wiki/gate*.test.ts` |
| L3 | `hx wiki feature SPEC-NNNN` cria `docs/features/SPEC-NNNN-<slug>.md` com os blocos gerados a partir de runs e git falsos; `--check` reprova bloco gerado editado à mão e aprova o recém-gerado | testes em `test/wiki/feature*.test.ts` |
| L4 | `implement --spec` com revisão aprovada passa por DOCUMENT e ARCHIVE: página da feature com as três seções do agente, spec `implementada (feature: …)`, entrada em `CHANGELOG.md` sob `[Unreleased]`, log da wiki | teste de workflow com LLM falso |
| L5 | `docs/index.md` lista a seção Features; o lint cobra o vínculo spec ↔ feature | teste em `test/wiki/` |
| D1 | O modelo de spec tem §Domínio, §Modelo (opcional) e §Plano (opcional); `spec-completa` exige §Domínio e aceita spec sem §Modelo/§Plano | testes em `test/wiki/spec-check*.test.ts` |
| D2 | `dominio-coerente` aponta contexto ou termo da §Domínio ausente do mapa/glossário, invariante sem ID de critério, critério sem tarefa e arquivo repetido na mesma onda | testes em `test/wiki/lint*.test.ts` |
| D3 | A skill `modelo-de-dominio` cria o mapa de contextos e o glossário por contexto só com conteúdo; as skills `planejamento` e `wiki` usam §Domínio/§Modelo/§Plano | inspeção das skills; `hx doctor` lista as skills sem erro |
| T1 | `bun run check` verde | `bun run check` |

## 4. Fora de escopo

- Canvas completos do ddd-crew (throughput, tamanho), quadros de EventStorming e diagramas C4.
- Spec como código gerado (estilo Tessl).
- Changelog gerado automaticamente a partir de commits.

## 5. Riscos e perguntas abertas

**Execução em paralelo (decisão do operador, 2026-10-06), junto com as seis frentes da SPEC-0015.**
Duas frentes: **L** (fechamento: L1–L5, dona de `src/workflows/implement.ts`, `src/workflows/wiki.ts`,
`src/wiki/gate.ts`, `src/wiki/feature.ts`, `src/wiki/docs.ts`, `src/wiki/index-gen.ts`,
`src/wiki/command.ts`) e **D** (começo: D1–D3, dona de `src/wiki/templates.ts`,
`src/wiki/spec-check.ts`, `src/wiki/lint.ts`, `docs/templates/*`, `.ai/skills/{modelo-de-dominio,planejamento,wiki}`).

- Tarefas que não fecham uma spec continuam com o fluxo atual, sem DOCUMENT/ARCHIVE.
- A página da feature cresce com muitos runs; o bloco de runs resume (últimos N e totais).

---
title: Estado atual do observatório e da medição
type: concept
status: vigente
updated: 2026-10-13
confidence: high
summary: O que o observatório e a medição do hx fazem hoje (main @ 88ef982): mudanças do observatório em 2026-10-12, suítes de eval, baselines e pendências medidas.
sources: docs/concepts/estado-atual-do-hx.md, docs/adr/ADR-0039-observatorio-vive-no-repositorio-do-hx-pausar-continuar-e-apagar-runs.md, docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, observatorio/src/sources/run-cache.ts
---

# Estado atual do observatório e da medição

Subpágina de [Estado atual do hx](estado-atual-do-hx.md), separada para a página principal caber no limite
de tamanho da wiki. Base: `main` @ `88ef982`, conferido em 2026-10-12.

## Observatório

- **Observatório, mudanças de 2026-10-12** (`observatorio/`):
  - **Payload de `tool_call`**: em run vivo aparece como "pendente" e se completa sozinho quando a próxima
    `llm_call` chega. Só diz "não pôde ser recuperado" quando o agente ou o run terminou.
  - **Linha do tempo e detalhe do run**:
    - o esforço de cada chamada;
    - "⏳ LLM em voo há N s · agente · modelo";
    - ⏱ nas chamadas acima do p95 do run (≥ 10 chamadas);
    - custo por fase no Gantt, com a razão revisão/implementação.
  - **Alertas novos**: `revisao_degradada` (revisão sem independência de família, com o reset de cada modelo
    sem cota) e `correcao_sem_progresso` (CORRECT com `changed=0`, `escalation_skipped` ou duas
    reprovações seguidas).
  - **A API não trava em projetos com logs grandes**: resumos e linhas do tempo por run ficam em cache
    (`observatorio/src/sources/run-cache.ts`). Arquivo igual não é relido, e arquivo que cresce lê só os bytes novos.
    Medido sobre o finance-plan (175 MB de runs) sob polling de 2 s: cada endpoint caiu de 3–7 s para
    20–60 ms.

## Medição

- **Suíte `observatorio`** (Q59, Q61): 6 casos reais em `evals/observatorio/` (F1b, F2,
  F3d-3, F4, F6, F5c — só API), cada um com `repo/`, `oracle/` oculto e `reference/`;
  `hx eval observatorio --check-oracles` prova que o oráculo falha no início e passa na
  referência. Toda tentativa grava `reviewApproved`/`falseApproval`.
- **Portão do eval vê teste vermelho** (Q61, A77) e o **revisor sempre dá veredito**:
  `final_verdict: true` em `.ai/agents/reviewer.md` dá um turno final sem ferramentas.
  `hx eval` recusa caso com `reference/` em sala com backend `local` (A79).
- **Baselines** em `evals/baselines/`: `baseline-observatorio-50b2f1b.json` (3 casos, k=1,
  3/3, 0 aprovações falsas). O baseline k=3 dos 6 casos (Q61.5) está sendo medido com
  `claude-sonnet-5` (o `sonnet-5-5` saiu do CLIProxy em 2026-10-06).
- **Evals por skill** (`hx eval skills`, RESEARCH-0004): cada cenário roda com e sem a skill no
  catálogo e em modelo barato e forte; `tdd` e `conflitos-de-merge` com 3 cenários cada
  (`evals/skills/`), oráculos provados, primeira medição real pendente.
  A suíte `smoke` está congelada (A71), com `baseline-df34c2d.json` como referência.
- **Pendências medidas** (Q62, A80): nenhum gatilho disparou em 28 runs reais; Q26
  cascata, Q29, Q33 e Q46 fechados com dado; reproduza com
  `python3 evals/tools/gatilhos-q62/medir.py`.

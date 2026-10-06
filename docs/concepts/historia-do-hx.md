---
title: História do hx
type: concept
status: vigente
updated: 2026-10-06
confidence: medium
summary: Cronologia condensada do hx — da pesquisa inicial à Fase 9 (SPEC-0013, até Q62) — com o ADR ou spec que registra cada virada.
sources: docs/spec/SPEC-0001-fiacao-inicial.md, docs/adr/ADR-0004-claude-por-assinatura-e-agente-nao-modelo.md, docs/adr/ADR-0006-modo-agentic-orquestrador-e-o-modelo.md, docs/adr/ADR-0009-abstracao-de-operacoes.md, docs/adr/ADR-0015-reescrita-typescript.md, docs/spec/SPEC-0010-pilha-cc-hx-observabilidade.md, docs/spec/SPEC-0011-workers-declarativos-e-delegacao-segura.md, docs/adr/ADR-0018-hx-como-executavel-portatil.md, docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, docs/spec/ROADMAP-lacunas-conhecidas.md
---

# História do hx

Ordem cronológica real, condensada do antigo `HANDOFF.md` e do `git log --first-parent
main`. O detalhe e o "por quê" completo estão nos ADRs citados; esta página só dá o fio.

## 1. Pesquisa e fiação inicial (Python)

- **Pesquisa arquitetural** com fontes primárias (Anthropic "Building Effective Agents",
  Cognition "Don't Build Multi-Agents", SWE-bench Verified × Pro). O relatório completo
  ficou na conversa original e **não está no repositório**.
- **MVP rodável** (SPEC-0001) e os três ADRs fundacionais: um único `AgentLoop` com papéis
  como perfis (ADR-0001), skills com divulgação progressiva (ADR-0002) e orquestrador
  determinístico, máquina `IMPLEMENT → VALIDATE → CORRECT ↺ → REVIEW → DONE` (ADR-0003).

## 2. Assinatura, skills e modo agêntico

- **Claude por assinatura não expõe completion**; o caminho sancionado era `claude -p`
  (sem `--bare`), um agente inteiro, não um modelo. Nasceu o campo `runtime` do perfil e
  dois orçamentos (`max_usd` × cota de assinatura) — ADR-0004, depois substituído pelo
  ADR-0013 quando o CLIProxy passou a expor Claude como modelo (ADR-0010).
- **Skills reescritas** a partir de `mattpocock/skills`, com `eager_skills` para runtime
  sem `skill_open` (ADR-0005).
- **Pivô agêntico:** benchmarks mostravam multi-agente ingênuo piorando código sequencial,
  mas o formato *map-reduce-and-manage* funciona em produção. Decisão: modo novo **ao lado**
  do determinístico (`hx run --agentic`, perfil `manager`, `spawn_team`); o `commit` sempre
  roda os portões antes (ADR-0006).

## 3. Lacunas fechadas pela comparação com o Pi

Compactação de contexto com gatilho determinístico e corte só em fronteira de turno
(ADR-0007); hooks interceptivos, filtro e portão, ferramenta vetada nunca executa
(ADR-0008); `Operations` plugável — local, ssh, container (ADR-0009). O mapeamento do blog
decodingai.com reforçou o ADR-0009 e virou `docs/spec/ROADMAP-lacunas-conhecidas.md`.

## 4. Reescrita em TypeScript sobre Bun

ADR-0015, SPEC-0005..0009, cinco fases (núcleo, ferramentas, hooks/operations/agêntico,
TUI em React Ink, compactação), concluída em 2026-09-05. Ficaram as regras T1–T3 do
`CLAUDE.md`: zero dependência de runtime no núcleo, TS estrito, `// paridade:`.

## 5. Fases 6–8: pilha Claude Code ↔ hx, workers, executável portátil

- **Fase 6 (SPEC-0010):** registry de workflows, `hx mcp`, `ai-jail` + `hx doctor`,
  memória opt-in via `ai-memory` (PRs #3–#9).
- **Fase 7 (SPEC-0011, ADR-0016):** workers declarativos, capacidade efetiva
  `vanilla ∩ projeto ∩ grant`; implementada em 2026-10-01.
- **Fase 8 (ADR-0017, ADR-0018):** contrato de design web (SPEC-0012, 8a.1–8a.3); build
  portátil, `hx init`/`upgrade`/`version`; integração por `.hx/`; distribuição por
  GitHub Releases (`v0.1.0-rc1` publicada e instalada). Desde 2026-10-05 só Ubuntu
  (ADR-0023).
- **Observabilidade e resiliência (2026-10-01):** Langfuse no SDK v5 com correlação pelo
  trace id (emenda ao ADR-0011); fallback de modelo em 429 por `[fallback_models]`.

## 6. Fase 9 — veracidade, medição e robustez (SPEC-0013)

| Período | Entregas (itens da SPEC-0013) |
|---|---|
| Ondas 1–5 | desfecho honesto, custo equivalente de API, redação central, shell por token, `hx eval` com baseline, `hx resume`, snapshot/revert |
| Onda 6 | coexistência wiki × ai-memory × compactação × cache × ai-jail; curador da wiki como worker (Q44); `jail` vira o backend padrão (Q31, adendo ao ADR-0009) |
| Auditoria | revisão cética das ondas 1–5 achou bugs que passavam em todos os testes; R1–R8 e S1–S6 corrigiram cada um com teste que falha sem a correção (§12) |
| Ondas 7–8 | teto de memória/CPU e um run pesado por máquina (Q48); fim da run fecha a memória (Q49, ADR-0022) |
| Ondas 9–11 | rede como permissão do perfil (Q50); 3 h de parede e 1 h ociosa (Q51); modo agêntico honesto (Q52) |
| Ondas 12–15 | filtro de comandos fiel ao bash (Q53); medição por chamada e ruído do proxy (Q54); modo de permissão `auto` (Q55, ADR-0024); MCP assíncrono fora do jail (Q56, ADR-0025) |
| Ondas 16–19 | lições dos runs do observatório (Q57); `stream_options` recusado (Q58); suíte de eval `observatorio` (Q59); 429 de cota esgotada lembrado (Q60) |
| Onda 20 | suíte `observatorio` com 6 casos, portão que vê teste vermelho, revisor que sempre dá veredito (Q61); pendências condicionadas medidas com dado real (Q62) |

Em paralelo, `docs/` virou uma LLM wiki mantida por agentes (ADR-0019 a ADR-0021), e em
2026-10-06 o `HANDOFF.md` foi substituído pelas páginas de conceito.

## Lições que atravessam a história

- **Teste verde não é prova.** A auditoria e a validação real acharam defeitos que nenhum
  teste via (ai-jail sem `cwd = root`, `find -printf` ausente no busybox, eval sem
  `node_modules` no jail, `hx eval` que desde a Q48 não rodava o agente real — A70).
- **Medir antes de implementar.** A Q62 fechou quatro itens condicionados com dado em vez
  de construí-los por garantia (A80).

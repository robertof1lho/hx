# ADR-0007: Compactação de contexto

- **Status:** aceito
- **Data:** 2026-08-31

## Contexto

Comparando o `hx` com o Pi (pi.dev, Earendil Inc./Mario Zechner) — outro harness de
filosofia minimalista, com uma tabela de "o que não construímos e por quê" quase
idêntica à nossa SPEC-0001 §7 — apareceu uma lacuna real: o Pi trata compactação de
contexto como primitivo de primeira classe ("auto-summarizes older messages when
approaching the context limit"). O `AgentLoop` do `hx` não tinha nada equivalente —
uma tarefa longa o suficiente simplesmente quebraria contra o limite de contexto do
modelo, sem aviso.

Isso afeta os dois modos igualmente, porque os dois passam pelo mesmo `AgentLoop`
(ADR-0001): uma sessão longa do modo determinístico com muitos ciclos de correção, ou
o `manager` do modo agêntico coordenando várias rodadas de `delegate`/`spawn_team`,
sofrem do mesmo jeito.

## Decisão

**O gatilho é determinístico; o que fazer com o excesso usa um LLM.** Isso não é
inconsistência com "máximo de validação determinística" — é a aplicação correta do
princípio "LLM só quando agrega valor" (SPEC-0001): decidir *quando* compactar é
comparação de número, mas decidir *o que descartar sem perder informação relevante*
exige compreensão semântica que só um modelo tem.

**O gatilho reaproveita dado que já vem de graça.** `LLMReply.usage.input_tokens` já
é o tamanho real da última requisição — não precisamos de nenhuma biblioteca de
contagem de tokens. Quando esse número ultrapassa `[context].threshold_tokens`,
compacta antes da próxima chamada.

**O corte só acontece em fronteira de turno completo.** Cada turno é uma mensagem do
assistente (com ou sem `tool_calls`) mais os `tool_result`s dela. Cortar no meio
separaria um `tool_call` do seu resultado, e a próxima chamada à API rejeitaria a
requisição. `turn_boundaries()` identifica esses pontos; `compact()` nunca corta fora
deles. Testado estruturalmente em `test_compaction.py` com um validador que
percorre a lista de saída e confirma que todo `tool_call` tem seu `tool_result` — não
só que o teste "parece certo" num caso específico.

**Cabeça e cauda são preservadas verbatim.** `messages[0]` (system) e `messages[1]`
(tarefa original) nunca são tocados. Os últimos `keep_last_turns` turnos (padrão: 6)
também ficam intactos — é onde normalmente mora o que é mais relevante para o passo
seguinte. Só o meio vira resumo.

**A chamada de resumo é contabilizada como qualquer outra.** `spend.add_llm(reply.usage)`
roda dentro de `compact()` — o custo do resumo aparece no relatório final, não é
invisível.

## O que isto NÃO é

**Não é uma medida de economia.** `[budget].max_usd`/`max_tokens` continuam
cumulativos ao longo de toda a execução; compactar reduz o tamanho de uma
requisição individual, não o gasto total — na verdade adiciona uma chamada extra.
O objetivo é robustez (não quebrar contra o limite do modelo), não custo.

**Não substitui `note_append`.** O scratchpad (`.ai/runs/<id>/NOTES.md`) é a forma
mais barata de preservar uma decisão: sobrevive à compactação sem gastar tokens de
resumo, porque vive fora da janela de mensagens desde o início. Compactação é a rede
de segurança para o que não foi anotado, não um substituto de bom hábito — vale
reforçar isso nas skills que orientam o `main`/`manager` a anotar decisões.

## Alternativas consideradas

| Opção | Prós | Contras | Por que não |
|---|---|---|---|
| Truncar as mensagens mais antigas sem resumir | Custo zero, determinístico | Perde informação sem critério — pode descartar uma decisão importante | Viola "não perder trabalho" sem necessidade |
| Bibilioteca de contagem de tokens (tiktoken etc.) | Contagem exata antes de enviar | Mais uma dependência; `usage.input_tokens` já dá o número real, só um passo depois | Peso sem benefício — SPEC-0001 pede poucas dependências |
| Compactação por tópico / RAG sobre o histórico | Mais precisa | Complexidade bem maior, exige indexação | Gatilho da §7: só construir quando a compactação simples se mostrar insuficiente |

## Consequências

**Fácil:** afeta todo o harness de uma vez, porque só existe um `AgentLoop`
(ADR-0001) — nenhum modo, nenhum perfil, precisou de código especial.

**Difícil:** ajustar `threshold_tokens` exige saber a janela real do
`models.main` configurado — o padrão (200k) é conservador e genérico; DeepSeek V4
Flash com 1M de contexto, por exemplo, pode compactar cedo demais com o padrão.
Detectar a janela real por modelo (via LiteLLM) fica como gatilho futuro, não
implementado agora.

**Risco assumido:** o resumo é gerado por um LLM e pode, em tese, descartar algo
relevante que não foi capturado pelo prompt de resumo. Mitigação: a skill de TDD e a
disciplina de `note_append` já orientam o agente a externalizar decisões importantes
antes que dependam de sobreviver a uma compactação.

> **Atualização (2026-09-05):** portado para TypeScript na SPEC-0009 (Fase 5 da
> reescrita TS). `src/kernel/compaction.ts` + wiring no `AgentLoop`. Gatilho,
> corte em fronteira de turno e contabilização no `Spend` idênticos ao Python.

> **Emenda (2026-10-03) — limite de exploração.** Na demo os-study-planner
> (`hx run --ui`), as salas 02 e 05 fizeram 24–30 chamadas só de leitura e zero
> escritas, apesar de tarefa com arquivo:linha e perfil mandando parar. Instrução
> em texto não bastou; o `AgentLoop` passa a impor em código: leitura = ferramenta
> executada sem `mutates`; escrita = `mutates` (zera a sequência e rearma o aviso);
> `note_append` é neutro. Após `[context] exploration_nudge_after` (12; 8 desde SPEC-0013 Q57.4) leituras
> seguidas, injeta UMA mensagem `[exploração] …` e emite `exploration_nudge`; após
> `exploration_stop_after` (20), encerra com `reason: "exploration_limit"`
> (ok=false, sem lançar) e emite `exploration_limit`. 0 desliga cada um; registry
> sem nenhuma ferramenta `mutates` (reviewer, researcher) nunca é afetado. As
> chaves vivem em `CompactionConfig` porque já chegam ao loop por `cfg.compaction`.
> No modo determinístico o orchestrator trata o encerramento como qualquer fim
> não-budget: segue para VALIDATE (portões decidem).

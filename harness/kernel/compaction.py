"""Compactação de contexto: a lacuna que o Pi (pi.dev) expôs no hx.

Gatilho determinístico (comparamos o `input_tokens` que a própria API já devolve
contra um teto configurável — sem dependência de contador de tokens). O que fazer
com o excesso é o único ponto onde um LLM agrega valor: resumir com critério exige
compreensão semântica, ao contrário de truncar. O corte só acontece em fronteiras de
turno completo (mensagem do assistente + todos os `tool_result` dela) — nunca no
meio de um par, ou a próxima chamada à API quebra com tool_call órfão.

`note_append` já é uma mitigação mais barata que esta: um agente que registra
decisões no scratchpad não depende de a compactação preservá-las. Compactação é a
rede de segurança para o que não foi anotado, não substituto de bom hábito."""
from __future__ import annotations

from dataclasses import dataclass

MAX_RENDER_CHARS_PER_MSG = 500
MAX_SUMMARY_CHARS = 4_000


@dataclass(frozen=True)
class CompactionConfig:
    enabled: bool = True
    threshold_tokens: int = 200_000
    keep_last_turns: int = 6
    summarizer_model: str | None = None  # None = usa o modelo do próprio agente


def needs_compaction(last_input_tokens: int, cfg: CompactionConfig) -> bool:
    return cfg.enabled and last_input_tokens >= cfg.threshold_tokens


def turn_boundaries(messages: list[dict]) -> list[int]:
    """Índices onde começa cada 'turno' (uma mensagem do assistente, com ou sem
    tool_calls). Cortar exatamente nesses pontos nunca separa um tool_call do seu
    tool_result, porque todo tool_result vem sempre depois do assistant que o pediu
    e antes do próximo assistant."""
    return [i for i, m in enumerate(messages) if m.get("role") == "assistant"]


def _render(messages: list[dict]) -> str:
    lines = []
    for m in messages:
        role = m.get("role", "?")
        if role == "assistant" and m.get("tool_calls"):
            names = [c["function"]["name"] for c in m["tool_calls"]]
            lines.append(f"[assistant chamou ferramentas: {', '.join(names)}]")
            if m.get("content"):
                lines.append(f"assistant: {str(m['content'])[:MAX_RENDER_CHARS_PER_MSG]}")
        elif role == "tool":
            content = str(m.get("content", ""))[:MAX_RENDER_CHARS_PER_MSG]
            lines.append(f"[resultado de {m.get('name', '?')}]: {content}")
        else:
            content = str(m.get("content", ""))[:MAX_RENDER_CHARS_PER_MSG]
            lines.append(f"{role}: {content}")
    return "\n".join(lines)


_SUMMARIZER_SYSTEM = (
    "Você resume o histórico de uma execução de agente de engenharia de software "
    "para SUBSTITUIR o histórico bruto — não é um resumo para humano ler por "
    "prazer, é a memória de trabalho que o próprio agente vai usar para continuar "
    "a tarefa. Preserve: decisões tomadas e por quê, erros encontrados e como "
    "foram resolvidos (ou não), arquivos/módulos já tocados, e qualquer fato "
    "necessário para não repetir trabalho. Descarte: saídas de ferramenta que já "
    "cumpriram seu papel, exploração que não levou a nada. Seja denso. Responda só "
    "com o resumo, sem preâmbulo."
)


def compact(messages: list[dict], llm, spend, cfg: CompactionConfig, log,
            default_model: str | None) -> list[dict]:
    """Substitui o meio do histórico por um resumo, preservando cabeça (system +
    tarefa original) e cauda (os `keep_last_turns` turnos mais recentes) intactos.
    Se não houver meio suficiente para valer a pena, não faz nada."""
    if len(messages) < 2:
        return messages
    head = messages[:2]  # system + tarefa original — nunca compactados
    rest = messages[2:]
    boundaries = turn_boundaries(rest)
    if len(boundaries) <= cfg.keep_last_turns:
        log.emit("compaction_skipped", reason="poucos_turnos", turns=len(boundaries))
        return messages

    cut = boundaries[-cfg.keep_last_turns]
    middle, tail = rest[:cut], rest[cut:]
    if not middle:
        return messages

    reply = llm.complete(
        [{"role": "system", "content": _SUMMARIZER_SYSTEM},
         {"role": "user", "content": _render(middle)}],
        tools=None, model=cfg.summarizer_model or default_model,
    )
    spend.add_llm(reply.usage)
    summary_text = (reply.content or "").strip()[:MAX_SUMMARY_CHARS]
    summary_msg = {
        "role": "user",
        "content": (f"[resumo de {len(middle)} mensagens anteriores, "
                    f"compactadas automaticamente]\n{summary_text}"),
    }
    log.emit("compaction", dropped_messages=len(middle), kept_turns=cfg.keep_last_turns,
             summary_tokens=reply.usage.output_tokens)
    return [*head, summary_msg, *tail]

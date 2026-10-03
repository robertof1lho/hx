# ADR-0010: CLIProxyAPI no lugar do litellm

- **Status:** aceito
- **Data:** 2026-08-31
- **Emenda:** revê uma linha da tabela de alternativas do ADR-0004.
- **Emendado por:** ADR-0013 (a ressalva "para julgamento, `claude -p` ganha" deixou de valer; o resto segue vigente).

## Contexto

O ADR-0004 rejeitou "token OAuth para alimentar o loop" com *"não é caminho
suportado; quebra a qualquer atualização"*, e concluiu que a assinatura Claude só
entra como agente inteiro (`claude -p`), nunca como modelo plugável.

Desde então: (1) o [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)
empacota exatamente esse caminho — login OAuth das assinaturas Claude, ChatGPT e
Gemini, exposto como endpoint OpenAI-compatible local — mantido por terceiros, em
Go, com tradução de dialeto testada. (2) Uma spike (2026-08-31) confirmou que o
endpoint devolve `tool_calls` e `usage` no formato que o nosso `AgentLoop` já
consome, sem adaptação. (3) O litellm é a única dependência não-stdlib do núcleo.

## Decisão

`kernel/llm.py` deixa de usar `litellm` e passa a falar HTTP (`urllib.request`,
stdlib) com o CLIProxy em `http://127.0.0.1:8317/v1`. `runtime = "model"` passa a
cobrir tudo que vem pelo proxy, incluindo Claude-como-completion.

**O `reviewer` continua em `claude -p` (`runtime = "claude_agent"`).** O proxy dá
Claude-como-completion; `claude -p` dá Claude-como-agente, com as ferramentas e a
compactação do Claude Code. Para julgamento, o segundo ganha — a ADR-0004 segue
valendo para esse papel.

**Custo em dólar passa a ser estimado localmente** a partir de `[prices]` no
`config.toml` (tabela parcial: só os modelos usados). O proxy não devolve custo. O
número oficial de custo vive no Langfuse (ADR-0011), que deriva de `model +
tokens`. `max_usd` vira backstop; os tetos que mordem no caminho do proxy são
`max_tokens` e `max_llm_calls`.

**Cota de assinatura vira per-provedor.** Com ChatGPT/Gemini/Claude atrás do mesmo
proxy, cada assinatura tem sua janela de uso. `max_subscription_calls` e
`Spend.subscription_calls` viram `dict[str, int]`; o provedor de um modelo sai de
um glob em `[quota]`. Formato `int` antigo ainda é aceito (vira `{"_default": n}`).

## Alternativas consideradas

| Opção | Prós | Contras | Por que não |
|---|---|---|---|
| Manter litellm | já funciona | dependência não-stdlib; não resolve assinatura como modelo | o CLIProxy cobre os dois |
| litellm + CLIProxy lado a lado | transição gradual | duas camadas de roteamento | sem benefício — os dois falam OpenAI |
| Só `claude -p`, sem proxy para Claude | caminho 100% sancionado | perde Claude barato como coder; não resolve ChatGPT/Gemini | proxy destrava os três de uma vez |

## Consequências

**Fácil:** núcleo vira stdlib pura; trocar de provedor é editar `[models]` +
`[quota]`; `runtime: claude_api` continua sendo o plano B se o OAuth do proxy
quebrar numa atualização da OpenAI/Anthropic.

**Difícil:** o caminho do proxy depende de um projeto de terceiros e de fluxos
OAuth não-oficiais — risco de ToS e de quebra em atualização, aceito
conscientemente aqui. `max_usd` deixa de ser um teto real para o caminho do proxy.

**Risco operacional:** proxy fora do ar = `LLMError` em toda chamada. `hx doctor`
faz um ping em `/v1/models` e avisa. Subir o proxy como serviço supervisionado é
responsabilidade do operador, fora do harness.

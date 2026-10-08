# ADR-0030: Juízes nunca caem na família do implementador

- **Status:** aceito
- **Data:** 2026-10-08
- **Relacionados:** [ADR-0013](ADR-0013-reviewer-via-cliproxy-nao-claude-p.md) (diversidade de
  família entre implementação e revisão), ADR-0010 (CLIProxy), SPEC-0013 Q54 (cadeias de fallback)

## Contexto
O ADR-0013 fixa como invariante que quem julga a mudança é de outra família de modelo que quem a
implementou, para não reintroduzir auto-preferência. Os perfis escolhem o modelo pelo `model:`
do frontmatter (o `reviewer` usa `gpt-5.6-terra`), e o `LLMClient` troca de modelo em 429/5xx
pela cadeia de `[fallback_models]`. A cadeia era `"gpt-5.6-terra" = ["claude-sonnet-5"]`, e o
implementador e o planner rodam em Claude. Com a cota Codex esgotada (vista em 2026-10-08:
`usage_limit_reached` no `gpt-5.5` e no `gpt-5.6-luna`), o revisor "independente" virava um
Claude revisando Claude, sem nenhum sinal no run. A cadeia é por modelo, não por papel, então
corrigir só a configuração não impede que outra cadeia, de outro projeto, faça o mesmo.

## Decisão
O perfil declara a restrição no frontmatter, `avoid_family: implementer`, e o `LLMClient` a
aplica em toda chamada desse agente (`trace.agent`). Regras:

1. **Família de um modelo.** `[model_families]` (glob no id → família, primeiro que casa vence)
   e, sem casamento, o prefixo do id: `claude-*` anthropic; `gpt-*`, `chatgpt-*`, `codex-*`,
   `o<N>*` openai; `gemini-*`, `gemma-*` google; além de deepseek, qwen, meta, mistral, xai,
   moonshot e zhipu. Ids `provedor/modelo` usam o trecho depois da última `/`. O `gpt-oss-*` é
   openai mesmo servido pelo antigravity: família é quem treinou os pesos, não por onde passa.
2. **Família do implementador.** A do modelo default no momento da chamada (`models.main`, ou o
   que a TUI trocou) somada à de cada modelo que de fato respondeu a `main` ou `implementer`
   neste run, fallback incluso. Se o main caiu do Claude para o Gemini, o juiz evita os dois.
3. **O que é recusado.** Modelo da família do implementador, modelo de família desconhecida e,
   se a família do implementador for desconhecida, qualquer modelo: nada disso prova
   diversidade. Vale para o modelo pedido e para cada fallback. Recusado não é chamado.
4. **Falha fechado.** Sem alternativa permitida, a chamada lança `LLMError` não-fallbackable com
   `BLOCKED:` e `avoid_family` na mensagem e o status do último erro. Os chamadores já tratam
   `LLMError` como `halted_llm_error`: o run não é aprovado nem concluído.
5. **Eventos.** `model_family_blocked` (`agent`, `requested`, `model`, `family`,
   `implementerFamilies`, `reason`) para cada modelo recusado; `model_family_exhausted`
   (`agent`, `requested`, `blocked`, `implementerFamilies`, `status`) antes da falha; e o
   `model_fallback` passa a levar `agent`, `fromFamily` e `toFamily`.
6. **Cadeia padrão do revisor.** `"gpt-5.6-terra" = ["gemini-3.1-pro-low"]` (ampliada na nota de
   2026-10-08 abaixo), no piso
   (`DEFAULT_FALLBACK_MODELS`) e no `.hx/config.toml`. O `gpt-5.5` não entra: divide a cota
   Codex com o terra.

Campo do perfil: `avoid_family: implementer` (único valor aceito; ausente ou vazio = sem
restrição; outro valor recusa o perfil no carregamento). Destina-se ao `reviewer`, aos juízes,
ao oráculo e às passadas de segurança e de falha silenciosa. Perfil sem o campo segue a cadeia
como antes.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Só trocar a cadeia do `gpt-5.6-terra` no config | Outra cadeia (de outro projeto, do usuário, um `[models.profiles]`) reintroduz o problema em silêncio; não há evento nem falha. |
| Regra fixa pelo nome do papel (`reviewer`, `judge*`) | Juízes novos teriam de entrar no código; o perfil é dado (AGENTS.md) e deve carregar a própria restrição. |
| `model_family: different` | "Diferente de quê" fica implícito; `avoid_family: implementer` diz a referência e deixa espaço para outra (ex.: `planner`) sem mudar o formato. |
| Família só por mapa explícito no config | Todo projeto teria de declarar o óbvio; o prefixo cobre os ids do CLIProxy e o mapa fica para exceções (aliases como `claude-gateway-gemini-*`). |
| Usar o `[quota]` como família | Cota é a assinatura que paga, não quem treinou o modelo (`gpt-oss` passa pelo antigravity). |
| Família do implementador só pelo `models.main` configurado | Ignora o fallback real do main: um juiz Gemini julgaria um main que caiu para Gemini. |
| Cair num modelo da mesma família com aviso | Contradiz o ADR-0013; um aviso no `events.jsonl` não impede uma aprovação viciada. |

## Consequências
Fica fácil marcar qualquer perfil juiz com uma linha e contar, no observatório e nos evals,
quantas vezes a guarda recusou ou derrubou uma chamada. Fica mais difícil manter a revisão de pé
com as cotas não-Claude esgotadas ao mesmo tempo: o run para em `halted_llm_error` em vez de
seguir com um juiz da mesma família. Família desconhecida também bloqueia, então um modelo novo
com id fora dos prefixos precisa de `[model_families]` antes de servir um juiz. Revisar se o
hx passar a ter um implementador de várias famílias no mesmo run por desenho, ou se o CLIProxy
expuser a família no `/models` (o `owned_by` hoje diz o canal, ex.: `antigravity`, não a família).

## Nota (2026-10-08): modelos padrão resilientes

A cota Codex esgotou (429 `usage_limit_reached`, volta em ~22 dias) e um projeto novo, com
`main = gpt-5.5` e sem cadeia, não rodava. Sem decisão nova: aplica-se a regra do item 2 (a
família que serviu o main entra na guarda) aos padrões.

- **Main padrão `claude-sonnet-5-5`** (`DEFAULT_MAIN_MODEL`, no código e no template do
  `hx init`), cadeia `["claude-sonnet-5", "claude-haiku-4-5-20251001"]`, **toda na família do
  main**: um fallback do main em outra família somaria essa família à guarda e bloquearia a
  reserva dos juízes. Por isso o haiku deixou de ter cadeia própria (ia ao Gemini).
- **Juízes:** `"gpt-5.6-terra" = ["gemini-3.1-pro-low", "gemini-pro-agent"]`, nunca Claude.
  **Leitor** (sem guarda): `"gpt-oss-120b-medium" = ["gemini-3-flash", "claude-haiku-4-5-20251001"]`.
- **Ordem da cadeia** (`src/kernel/fallback.ts`, `fallbackOrder`): a lista do modelo pedido, em
  ordem; esgotada, a cadeia própria do último que falhou. Antes só a cadeia do que falhou valia,
  e a 2ª alternativa de uma lista nunca era tentada. O `hx doctor` e o preflight usam a mesma
  ordem.
- **`hx doctor` sonda os modelos** (`src/kernel/model-probe.ts`): uma chamada mínima por modelo
  em uso, em paralelo; diz `ok`, `sem cota` (com a data de volta), `não servido` ou `erro`, e qual
  reserva o hx vai usar (respeitando esta guarda). Cadeia sem nenhum modelo utilizável reprova.
  `--no-probe`/`--offline` pulam.

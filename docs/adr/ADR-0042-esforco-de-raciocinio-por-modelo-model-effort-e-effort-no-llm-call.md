# ADR-0042: Esforço de raciocínio por modelo: [model_effort] e effort no llm_call

- **Status:** aceita
- **Data:** 2026-10-12
- **Relacionados:** ADR-0011, ADR-0030, ADR-0039

## Contexto
O hx nunca enviou esforço de raciocínio ao modelo: cada `llm_call` rodava no padrão do CLIProxy ou
do provedor, e o evento não dizia qual era. O operador pediu para ver no observatório o esforço de
cada chamada. Como não havia valor para mostrar, era preciso primeiro escolher e enviar um. O
esforço muda custo (mais tokens de saída), latência e qualidade, e por isso tem de ser explícito e
registrado. O raciocínio estendido do Claude recusa `temperature` diferente de 1, e o hx envia
`temperature: 0` por padrão.

## Decisão
O esforço é configurado por modelo na tabela `[model_effort]` do `config.toml`, que liga um glob no
id do modelo a um `reasoning_effort` do formato OpenAI (`none|minimal|low|medium|high|xhigh`). O
primeiro glob que casa vence, na ordem do arquivo, como em `[quota]`.

```toml
[model_effort]
"claude-opus-*" = "high"
"gpt-*"         = "medium"
```

- O `LLMClient` resolve o esforço para o modelo de fato chamado em cada tentativa. Por isso uma
  fallback leva o esforço do próprio modelo, não o do pedido.
- Com esforço, o corpo leva `reasoning_effort` e omite `temperature`. Sem esforço, o corpo fica
  exatamente como antes.
- O `llm_call` sempre grava `effort`: o valor enviado ao modelo que respondeu, ou `null`, que
  significa o padrão do provedor. Runs antigos não têm o campo, e o observatório os lê como `null`.
  Isso é verdadeiro, porque o hx não enviava esforço antes.
- Um valor fora da lista falha ao carregar a config. Um esforço errado mudaria custo sem aviso.
- O observatório mostra `effort=<valor>` na linha do tempo e `esforço <valor|padrão>` no cabeçalho
  da tela de payload.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Esforço por perfil (frontmatter do agente) | O esforço válido depende do modelo, e uma fallback troca o modelo no meio da cadeia. Por modelo, o valor enviado sempre combina com quem recebe. |
| Só registrar o esforço inferido do nome (`-low`, `-medium`) | Dado parcial. Não mostra o padrão real e não deixa o operador escolher. |
| Sufixo no id do modelo, como `modelo(high)` | Depende de uma convenção de um proxy específico e quebra preço, cota e família, que casam pelo id. |

## Consequências
- Fica possível pedir mais raciocínio só onde compensa, por exemplo para juízes, e ver no trace
  com qual esforço cada chamada rodou.
- Com esforço, o hx deixa de fixar `temperature: 0` naquele modelo, o que dá menos
  determinismo. As fitas de replay de um modelo com esforço precisam ser regravadas.
- Depende de o CLIProxy repassar `reasoning_effort` para cada provedor. Um provedor que ignore o
  campo roda no padrão, e o `llm_call` mostra o esforço que foi pedido, não o efetivo.
- Revisar esta decisão se o proxy passar a devolver o esforço efetivo na resposta, caso em que o
  evento deve gravar esse valor, ou se um modelo exigir esforço por perfil.

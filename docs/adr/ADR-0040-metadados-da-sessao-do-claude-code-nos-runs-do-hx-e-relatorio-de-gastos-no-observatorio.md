# ADR-0040: Metadados da sessão do Claude Code nos runs do hx e relatório de gastos no observatório

- **Status:** proposta
- **Data:** 2026-10-09
- **Relacionados:** ADR-0025 (MCP como plano de controle), ADR-0037 (onboarding e entrega ao Claude Code), ADR-0039 (observatório no repositório do hx)

## Contexto
O Claude Code (CC) orquestra o hx pelas ferramentas MCP (`hx_start`, `hx_wait`…), mas um run não
sabia de qual sessão do CC veio, nem quanto a sessão gastou enquanto ele rodava. O custo real de
uma entrega é o do CC mais o dos runs do hx (o hx paga o proxy à parte; o custo do CC não o
inclui). O servidor MCP stdio não recebe o id da sessão (só `CLAUDE_PROJECT_DIR`), e o formato
do transcrito JSONL é interno e instável. Quem vê a sessão são a **statusline** (JSON com
`session_id`, modelo, effort, `cost.*`, `context_window.*`, `prompt_cache.*`, `permission_mode`,
`rate_limits.*`, a cada evento e a cada `refreshInterval`) e os **hooks** (`session_id`,
`permission_mode`, effort; `PostToolUse` com `tool_name`, `tool_input`, `tool_use_id` e o
resultado). O operador já tem uma statusline de usuário que não pode ser tocada.

## Decisão
O hx grava um retrato da sessão do CC pela statusline e liga cada run à sessão pelo hook
`PostToolUse`; o observatório soma as duas pontas num relatório de gastos com um resumo por um
modelo barato que só recebe números agregados.

- **Retrato (`hx cc statusline`).** Lê o JSON da statusline e grava, de forma atômica,
  `$HX_HOME/cc-sessions/<sessionId>.json` (`v: 1`): nome, `transcriptPath` (só o caminho), cwd,
  `projectDir`, versão, modelo, effort, thinking, permission mode, `cost` (US$, duração total e de
  API, linhas), `tokens` (totais, uso atual, cache), escalares de `prompt_cache` e `rate_limits`,
  `firstSeenAt`/`lastSeenAt`/`updatedAt`, `startedAt`/`endedAt`/`endReason` e uma série de custo e
  tokens (ponto novo só quando mudam; teto de 200). Depois chama a statusline **do usuário**
  (`statusLine.command` de `~/.claude/settings.json`, nunca a do projeto, e nunca uma que seja do
  hx: recursão) com o mesmo stdin e devolve a saída sem mudar nada; sem ela, uma linha curta
  (`hx · modelo · effort · US$`). Nunca lança e nunca imprime erro na statusline.
- **Ligação (`hx cc hook`).** `SessionStart`/`SessionEnd` atualizam o retrato (início, fim,
  motivo, modelo, effort). No `PostToolUse` de `mcp__<servidor>__hx_start` ou `…__hx__<workflow>`,
  o run sai do resultado da ferramenta (`runId`/`runDir`, também dentro do `content[].text` do
  MCP); `ok: false` não liga. Grava `<runDir>/cc-session.json` (`sessionId`, `toolUseId`,
  `linkedAt`, `atLink` = o retrato naquele instante) e acrescenta uma linha `cc_session` ao
  registro central (`readRunIndex` ganha `ccSessionId`; quem não conhece o evento o ignora). Sai 0
  sempre.
- **Antes e depois.** No fim do run, o próprio run grava `atEnd` (o retrato da sessão naquele
  momento) em `cc-session.json`. Quem lê o run monta o bloco `ccSession` (`atLink`, `atEnd`,
  `deltaUsd` = custo do CC durante o run, `live` enquanto roda; sem `atEnd` gravado, o fim sai da
  série pelo mtime do `report.json`). Ele aparece em `hx_status`, `hx_report` e `hx_inspect` do
  MCP e no detalhe do run da API do observatório. Arquivo ausente ou quebrado: sem bloco, nunca
  falha.
- **Instalação.** `hx onboard --handoff` e `hx cc install [--root]` mesclam no
  `.claude/settings.json` do projeto a `statusLine` (`<hx absoluto> cc statusline`, com o
  `refreshInterval` do usuário ou 5) e os hooks `SessionStart`, `SessionEnd` e `PostToolUse`
  (matcher `mcp__hx__.*`) → `<hx absoluto> cc hook`. Hooks do hx antigos são trocados, os de outros
  donos ficam; JSON ilegível fica intacto. As configurações do usuário só são lidas.
- **Observatório.** `GET /api/cc-sessions[/<id>]` lista as sessões com modelo, effort, custo,
  duração, tokens, linhas, os runs do hx ligados (com o custo de cada um e o do CC durante ele) e o
  total CC + hx; a TUI mostra isso na tela `C` e numa caixa "Sessão do Claude Code" no detalhe do
  run. O hub de sessões ativas passa a usar a mesma lista dinâmica de projetos da API
  (configurados + descobertos no registro central), recalculada a cada coleta.
- **Gastos.** `GET /api/gastos?period=today|24h|7d|all` calcula dos dados: total (CC + hx), delta
  desde a mudança anterior (estado em `$HX_HOME/observatorio/gastos-estado.json`), bloco do CC
  (sessões, modelos, efforts, tempo de API), bloco do hx (runs por desfecho, pausados incluídos),
  tabela por modelo (US$, tokens, cache, série horária; o CC entra como uma linha por modelo da
  sessão, rotulada, porque não há tokens por modelo sem OpenTelemetry), os 3 runs mais caros e o
  desperdício (custo dos runs que terminaram sem `completed`).
- **Resumo.** `GET|POST /api/gastos/resumo` chama um modelo barato (`claude-haiku-4-5-20251001`
  por padrão, reservas de `[fallback_models]` do hx; `[gastos]` do `observatorio.toml`) pelo proxy
  do hx (`[llm]` do `.hx/config.toml`, chave só da variável `api_key_env`). O modelo recebe só
  números agregados, ids curtos de run, desfechos, nomes de projeto e os textos dos resumos
  anteriores; responde `{resumo, sugestoes: [{texto, porque}]}` em pt-BR (≤ 3 frases, ≤ 3
  sugestões, cada `porque` citando o número), validado, com uma segunda tentativa e corte quando
  passa do limite. Histórico append-only em `$HX_HOME/observatorio/resumos.jsonl`; o resumo novo
  recebe o anterior e o delta dos totais; os 3 últimos vão na íntegra e os mais antigos viram uma
  "memória" (≤ 80 palavras) feita da memória anterior mais os que saem da janela. Um orçamento
  (~3 mil tokens, chars/4) corta, nesta ordem: resumo literal antigo → memória, modelos além dos 5
  maiores, série horária, e registra os cortes. Mesmo hash dos dados devolve o guardado sem chamar
  o modelo (salvo `force`); o GET automático só refaz quando o total andou mais que `limiar_usd`
  (US$ 1). Falha (sem cota, JSON inválido, proxy fora) devolve os números com `resumo: null` e o
  motivo. A TUI (`g`) mostra tudo, com o botão `[ ✦ Gerar resumo ]` clicável (mouse ligado no
  Bubble Tea), `r`/`R`, `←/→` no período, `h` para o histórico e Enter num run caro.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Ler o transcrito JSONL do CC | Formato interno e instável; traz conteúdo da conversa, que não pode sair da sessão. |
| Passar o id da sessão ao servidor MCP | O CC não manda o id a servidores stdio; só `CLAUDE_PROJECT_DIR`. |
| Tokens por modelo do CC via OpenTelemetry (`claude_code.token.usage`, `cost.usage`) | Exige ligar e receber OTel; fica como fonte futura. Por ora o CC entra como uma linha por modelo da sessão, rotulada. |
| Gravar a statusline do hx nas configurações do usuário | O operador tem a dele e ela não pode mudar; a do projeto chama a do usuário e repassa a saída. |
| Mandar ao modelo do resumo o relatório inteiro | Levaria nomes de tarefa e caminhos; só números agregados e ids curtos saem da máquina. |
| Resumo sempre do zero | Perde a evolução ("o desperdício caiu de… para…"); com memória compactada o contexto fica limitado e incremental. |

## Consequências
O operador vê numa tela quanto cada sessão do CC gastou somada aos runs do hx que ela começou, e
quanto o CC custou durante cada run. Um projeto sem `hx cc install` (ou sem `hx onboard
--handoff` depois desta mudança) não liga nada: a lista fica vazia e o run sem bloco. O retrato
depende de a statusline rodar: com o CC fechado, o fim do run usa o último ponto da série. Rodar a
statusline do usuário dentro da do hx soma um processo por atualização. O resumo custa uma chamada
barata por pedido e só usa a rede do proxy local. Revisar quando o CC passar o id da sessão ao MCP,
quando o OTel do CC for ligado (tokens por modelo) ou se a statusline do CC mudar de formato.

## Emenda de 2026-10-09: tokens por modelo via OpenTelemetry e referência do delta
O OpenTelemetry do Claude Code, que a tabela de alternativas deixou como fonte futura, entra como
fonte opcional; a decisão acima continua valendo sem ele.

- **Nomes conferidos** em code.claude.com (monitoring-usage): métricas `claude_code.token.usage`
  (atributo `type` = `input`|`output`|`cacheRead`|`cacheCreation`) e `claude_code.cost.usage`, ambas
  com `session.id`, `model`, `query_source`, `effort`; evento `claude_code.api_request`
  (`event.name` = `api_request`, `cost_usd`, `input_tokens`, `output_tokens`, `cache_read_tokens`,
  `cache_creation_tokens`, `model`, `query_source`, `effort`, `session.id`). Diferenças do que se
  supunha: o `query_source` das métricas é `main`|`subagent`|`auxiliary`, mas o do evento é livre
  (`repl_main_thread`, `compact`, nome do subagente) e o receptor o normaliza; a temporalidade padrão
  do exportador é **delta** (cumulativa só por `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE`),
  e os intervalos padrão são 60 s (métricas) e 5 s (eventos).
- **Receptor.** A API do observatório sobe também um receptor OTLP/HTTP-JSON sem dependências
  (`POST /v1/metrics` e `/v1/logs`) em `127.0.0.1:4318` (`[otel] port`): recusa quem não é loopback,
  corpo maior que 1 MB (também depois de gunzip) e tipo que não seja JSON; responde `{}`. Grava
  `$HX_HOME/cc-otel/<sessionId>.json` de forma atômica: contadores por modelo, `query_source` e
  effort (teto de 200 linhas por sessão), mais o último valor cumulativo por série para somar só o
  incremento (série reiniciada ou valor menor soma de novo). Só uma lista de permissão de atributos
  é lida; prompt, conteúdo de ferramenta, e-mail e ids de conta nunca chegam ao disco. Os eventos
  `api_request` ficam em contadores à parte e só valem quando as métricas não chegaram (sem somar
  duas vezes).
- **Uso.** `cc-sessions` e `gastos` usam o OTel por sessão quando existe (`fonte: "otel"`: tokens,
  taxa de acerto do cache, divisão principal × subagentes × auxiliares) e a statusline senão
  (`fonte: "statusline"`, uma linha com o modelo da sessão). O total em dólares do CC segue sendo o
  da statusline; em janela parcial as parcelas do OTel seguem a fração do custo da sessão.
- **Instalação opt-in.** `hx cc install --otel [--otel-port N]` mescla no `env` do
  `.claude/settings.json` do projeto (nunca no do usuário) `CLAUDE_CODE_ENABLE_TELEMETRY=1`,
  exportadores `otlp`, protocolo `http/json`, endpoint `http://127.0.0.1:<porta>`, sem cabeçalhos,
  métricas a cada 10 s. Sem a opção nada muda. Precisa do observatório rodando.
- **Referência do delta.** `GET /api/gastos?since=change|period|yesterday|visit`: última mudança do
  total (o comportamento anterior, padrão), início do período, ontem 00:00 (hora local) ou a última
  visita, cujo total por período a TUI grava ao sair (`POST /api/gastos/visita` →
  `$HX_HOME/observatorio/ultima-visita.json`). Na TUI `b` alterna e o cabeçalho mostra a ativa.

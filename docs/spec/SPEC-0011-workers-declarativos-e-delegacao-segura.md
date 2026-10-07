# SPEC-0011 — Fase 7: workers declarativos e delegação segura

- **Status:** implementada (2026-10-01) — critérios F28–F37 cobertos em `test/workers/acceptance.test.ts` e testes vizinhos
- **Data:** 2026-09-12
- **Depende de:** SPEC-0010 Fases 6a–6d; ADR-0007, ADR-0009, ADR-0011, ADR-0016
- **Implementação prevista:** TypeScript estrito, zero dependência de runtime no núcleo

## 1. Problema

O Orchestrator já cria agentes por perfil, mas perfil, capacidade do processo e política
do projeto não são o mesmo contrato. Um prompt pedindo para um worker “só ler” não
o impede de receber ferramentas de escrita; uma tarefa “implemente X” não declara
quais diretórios, comandos ou conexões são necessários. Para delegar via `hx mcp`
sob `ai-jail`, o `hx` precisa calcular e aplicar capacidades mínimas antes de iniciar
um worker.

O projeto também precisa enxergar e editar a política sem duplicar os perfis mantidos
pelo produto.

## 2. Objetivo e não objetivos

### Objetivo

Entregar workers com perfis vanilla, restrições declaradas por projeto e grants
efêmeros por tarefa. O Orchestrator media pedidos de contexto/capacidade e cada ação
relevante aparece no `EventLog` do run.

### Não objetivos

- Não criar um novo runtime de modelo, protocolo MCP ou scheduler distribuído.
- Não permitir que um worker eleve as próprias capacidades.
- Não implementar replay após crash, retomada, árvore navegável de sessões ou fila
durável de mensagens.
- Não implementar streaming bidirecional de `claude -p`, Control Center ou leitura do
Langfuse. Esses itens exigem uma fonte consultável de sessões e são uma fase posterior.
- Não expor internet aberta, credenciais ou `$HOME` real por default.

## 3. Linguagem ubíqua

| Termo | Significado |
|---|---|
| **Perfil vanilla** | Perfil distribuído com o `hx`; define o teto imutável de capacidade de um papel. |
| **Política do projeto** | Configuração `.hx/workers.toml` (ou, em projetos anteriores, o `workers.toml` em `.ai/`) que habilita perfil e somente o restringe. |
| **Grant** | Escopo efêmero fornecido pelo Orchestrator ao criar uma instância de worker; somente restringe ou especializa campos declarados delegáveis. |
| **Capacidade efetiva** | Interseção de vanilla, projeto e grant. É a única entrada para tools, ambiente e sandbox. |
| **Worker** | Instância de agente de uma tarefa, identificada por `workerId`, com uma capacidade efetiva e orçamento próprio. |
| **Pedido** | Mensagem tipada worker → Orchestrator pedindo contexto ou capacidade adicional; não altera privilégio sozinha. |
| **Resposta** | Mensagem Orchestrator → worker com conteúdo limitado, negação ou referência a outro worker. |

## 4. Configuração

### 4.1 Perfis vanilla

O `hx` fornece uma coleção versionada de perfis, inicialmente:

| Perfil | Finalidade | Escrita default |
|---|---|---|
| `reader` | leitura/localização de contexto | nenhuma |
| `researcher` | investigação e síntese | nenhuma |
| `code-writer` | implementação delimitada | paths concedidos |
| `test-runner` | testes e diagnóstico | `.ai/runs/**` somente |
| `reviewer` | revisão independente | nenhuma |

Cada perfil contém metadados de agente atuais (modelo, prompt, runtime, ferramentas e
skills) e uma declaração de teto de capacidade. Nenhum projeto pode redefinir o teto
nem introduzir um perfil com o mesmo nome. Versões novas do `hx` podem adicionar
perfis; remover ou ampliar permissões de um perfil existente requer compatibilidade
explícita e ADR.

### 4.2 Política do projeto

`.hx/workers.toml` é a fonte auditável de permissões locais. Ausente, nenhum worker
declarativo pode ser criado. Uma configuração inicial é:

```toml
[workers.code-writer]
base = "code-writer"
enabled = true
read_paths = ["src/**", "test/**", "docs/spec/**"]
write_paths = ["src/**", "test/**"]
allow_commands = ["bun test", "bun run tsc --noEmit", "bun run lint"]
skills = ["tdd", "implementacao"]
network = ["loopback:8317"]
max_iterations = 16

[workers.reviewer]
base = "reviewer"
enabled = true
read_paths = ["src/**", "test/**", "docs/**"]
write_paths = []
allow_commands = ["git diff", "bun test"]
skills = ["revisao-dois-eixos"]
network = ["loopback:8317"]
max_iterations = 10
```

Campos iniciais: `base`, `enabled`, `read_paths`, `write_paths`, `allow_commands`,
`skills`, `network`, `mounts`, `env_allowlist`, `max_iterations` e `budget`.

A validação falha no startup quando há perfil desconhecido, duplicidade, path absoluto,
path que escapa do root, capacidade não presente no vanilla, comando fora do teto,
skill fora do teto, ou valor de orçamento/iteração que amplia o teto vanilla.

Segredos não entram neste arquivo. `env_allowlist` referencia somente nomes de variáveis
disponibilizadas pelo processo pai; valores não são logados nem serializados.

### 4.3 Grants efêmeros

O Orchestrator chama conceitualmente:

```ts
ctx.worker("code-writer", {
  task: "Implementar feature X",
  grant: {
    readPaths: ["src/billing/**", "test/billing/**"],
    writePaths: ["src/billing/**", "test/billing/**"],
    skills: ["tdd"],
  },
});
```

O grant tem validade até o worker terminar e não é salvo como política. Paths são
subconjuntos da política do projeto; tools, rede, mounts, environment, skills,
iterações e budget nunca podem excedê-la. Campos delegáveis são definidos pelo perfil
vanilla. O erro de uma interseção vazia é determinístico e impede o spawn antes de
chamar um modelo.

## 5. Resolução e aplicação de capacidades

Para cada dimensão, a capacidade efetiva é `vanilla ∩ projeto ∩ grant`:

- listas de paths, comandos, tools, skills, rede, mounts e variáveis: interseção;
- limites numéricos de orçamento e iteração: mínimo positivo; `0` preserva a semântica
  atual de teto desligado somente se todos os níveis permitirem `0`;
- `enabled`: todos os níveis precisam permitir;
- ausência de grant em um campo significa “não restringir além da política”; nunca
  significa permissão implícita.

A execução usa a capacidade efetiva para construir `ToolRegistry`, allowlist de
comandos e configuração do `ai-jail`. O root do projeto é gravável somente para os
paths de escrita efetivos; demais paths são read-only ou invisíveis. A rede começa
negada; `loopback:8317` é uma exceção explícita para CLIProxy. `$HOME` é privado.
`~/.claude` só pode ser mount read-only quando o perfil vanilla permite
`runtime = "claude_agent"` e a política do projeto o declara.

`hx doctor` reporta perfis habilitados e capacidades efetivas máximas, sem imprimir
valores de ambiente ou caminhos de mounts externos sensíveis.

## 6. Mediação worker ↔ Orchestrator

Workers não recebem acesso ao estado global nem uma ferramenta genérica para ampliar
sandbox. A tool interna `request_orchestrator` aceita somente mensagens tipadas:

```ts
type WorkerRequest =
  | { kind: "context.read_file"; path: string; reason: string }
  | { kind: "context.search"; query: string; reason: string }
  | { kind: "capability.path"; access: "read" | "write"; path: string; reason: string }
  | { kind: "capability.command"; command: string; reason: string }
  | { kind: "capability.network"; target: string; reason: string };

type OrchestratorResponse =
  | { status: "provided"; content: string; truncated: boolean }
  | { status: "granted"; grant: Record<string, unknown> }
  | { status: "denied"; reason: string }
  | { status: "delegated"; workerId: string };
```

O Orchestrator resolve pedidos contra a política. Para leitura autorizável, ele prefere
retornar conteúdo limitado em vez de expandir o sandbox do worker. Um grant adicional
só pode reduzir o conjunto já permitido e exige reiniciar o worker em um novo sandbox;
processos vivos não recebem mount/rede novo. Escrita fora do grant original, rede
fora do loopback, mounts externos e variáveis de ambiente sensíveis retornam `denied`
na primeira entrega; uma futura política de aprovação humana poderá tratar esses casos.

Há no máximo uma solicitação pendente por worker. Pedido inválido, repetido ou fora do
schema não chega ao Orchestrator como texto livre e conta para o limite de tools do
worker.

## 7. Observabilidade de execução

A Fase 7 **inclui observabilidade append-only por run**, porque é necessária para
auditar delegação, erros, retries e decisões de capacidade. Ela reutiliza o `EventLog`
e `.ai/runs/<runId>/events.jsonl`; não cria banco, fila ou dashboard.

Todo evento novo tem `runId`, `ts`, `workerId` quando aplicável, `profile`, `phase` e
um `sequence` monotônico por run. Campos de conteúdo são truncados e nunca incluem
valores de `env`, credenciais, conteúdo de mounts externos ou argumentos/resultados de
tools fora da política de privacidade da SPEC-0010.

| Evento | Campos mínimos | Quando |
|---|---|---|
| `worker_spawned` | `workerId`, `profile`, `capabilitySummary`, `grantSummary` | interseção válida e antes de iniciar |
| `worker_started` | `workerId`, `runtime`, `attempt` | processo/loop iniciado |
| `worker_iteration` | `workerId`, `iteration`, `usage` | fim de cada turno do agente |
| `worker_message_requested` | `workerId`, `requestKind`, `target`, `reason` truncada | worker envia pedido tipado |
| `orchestrator_message_responded` | `workerId`, `status`, `responseKind`, `reason` truncada | Orchestrator responde |
| `worker_retry_scheduled` | `workerId`, `attempt`, `cause`, `delayMs` | retry classificado e autorizado |
| `worker_failed` | `workerId`, `cause`, `attempt`, `retryable` | erro terminal ou antes de retry |
| `worker_completed` | `workerId`, `outcome`, `spend`, `iterations` | worker termina |
| `worker_capability_denied` | `workerId`, `requestKind`, `policyReason` | política nega pedido |

Retries são somente do Orchestrator, com política determinística por perfil: máximo de
tentativas, causas retryable (`timeout`, erro transitório do modelo ou I/O permitido)
e backoff limitado. Falha de política, budget, schema, tool negada ou teste que falha
não recebe retry automático. O `state.json` do workflow passa a registrar workers
ativos/terminados, tentativas e IDs de mensagem, mas segue sem retomada após crash.

O `report.json` ganha um resumo de workers: perfil, grant resumido, estado final,
tentativas, gasto e referência aos eventos. Exportadores existentes recebem os eventos
como assinantes; `MemoryExporter` conserva a sua allowlist conservadora e não exporta
conteúdo de mensagens por default.

## 8. Fatiamento de implementação

| Incremento | Entrega | Critério de saída |
|---|---|---|
| **7a — Modelo e config** | `WorkerProfile`, parser/validador de `.hx/workers.toml`, perfis vanilla e `hx doctor` | config inválida falha antes de iniciar worker; projeto só restringe vanilla |
| **7b — Grants e sandbox** | resolução por interseção, tool registry efetivo, `ai-jail` por worker | worker não lê/escreve/executa/conecta fora do escopo efetivo |
| **7c — Mediação e eventos** | `request_orchestrator`, estado, retries e eventos estruturados | pedidos/respostas/erros/retries aparecem em `events.jsonl` e `report.json` sem segredo |
| **7d — MCP operacional** | `.mcp.json` de exemplo usando `ai-jail -- hx mcp`; teto de sessão MCP seguro | delegação Claude Code → hx não executa sem sandbox e respeita os três tetos de sessão |

## 9. Critérios de aceite

| ID | Critério | Como se verifica |
|---|---|---|
| F28 | Perfil vanilla define ferramentas, skills, sandbox, orçamento e campos delegáveis; o projeto não pode ampliá-lo. | `test/workers/acceptance.test.ts`: "F28: perfil vanilla declara teto…", "F28: projeto não amplia o orçamento…", "F28: grant só especializa campos delegáveis…" |
| F29 | `.hx/workers.toml` é validado no startup e erros de política impedem spawn. | `acceptance.test.ts`: "F29: política inválida impede o spawn…", "F29: Orchestrator valida .ai/workers.toml no startup do run" |
| F30 | Capacidade efetiva é interseção de vanilla/projeto/grant; interseção vazia falha deterministicamente. | `test/workers/capabilities.test.ts`: "restringe política com grant", "rejeita grant que amplia", "falha com interseção vazia de ferramentas" |
| F31 | Cada worker roda em sandbox derivado da capacidade efetiva; paths, rede e ambiente não autorizados são inacessíveis. | `acceptance.test.ts`: os 7 testes "F31: …" (jail derivado da capacidade, env filtrado, paths, rede, falha fechada, `claude_agent`); `test/operations/jail.test.ts` |
| F32 | O worker não possui ferramenta para elevar privilégios; pedidos ao Orchestrator são tipados e validados. | `acceptance.test.ts`: "F32: pedido fora do schema é negado e não há ferramenta de elevação" |
| F33 | Contexto adicional retorna conteúdo limitado quando possível; ampliação de sandbox requer novo worker e política permissiva. | `acceptance.test.ts`: "F33: contexto adicional volta truncado e ampliação exige novo worker" |
| F34 | Spawn, turnos, mensagens, negações, falhas, retries e conclusão emitem eventos estruturados por worker. | `acceptance.test.ts`: "F34: cada turno do worker emite worker_iteration com uso", "F34/F36: erro transitório gera retry único…" |
| F35 | Eventos, `state.json` e `report.json` não serializam segredos, valores de ambiente ou I/O sensível. | `acceptance.test.ts`: "F35: eventos do worker não serializam valores de ambiente nem I/O longo"; `test/orchestrator/worker-state.test.ts`: "C4: …(F35)" |
| F36 | Retry só ocorre para causas explicitamente retryable e respeita teto por perfil/orçamento. | `acceptance.test.ts`: "F36: erro não retryable não recebe retry", "F36: max_retries = 0 …", "F34/F36: …" |
| F37 | **substituído por SPEC-0013 Q56 (A57, ADR-0025):** o servidor roda fora do jail e cada run aplica o próprio. Texto original: Exemplo MCP inicia `hx mcp` dentro de `ai-jail`; `doctor` explica mounts/loopback ausentes. | `test/cli.test.ts`: "exemplo MCP encapsula hx mcp em ai-jail", "hx doctor imprime a fiação…" (linhas sandbox/mounts/network) |

## 10. Fases posteriores

A telemetria desta fase é suficiente para reconstruir uma execução lendo arquivos do
run, mas não para operar sessões ao vivo. Uma fase de **observabilidade de sessões e
mensageria durável** poderá, quando houver demanda real, adicionar:

1. stream/fan-out de eventos para TUI/Control Center e correlacionamento de sessões
   Claude Code ↔ `hx`;
2. armazenamento consultável, árvore de workers/mensagens e replay;
3. fila durável e retomada após crash, dependente da lacuna de execução durável do
   roadmap;
4. aprovação humana interativa para pedidos sensíveis;
5. streaming/cancel/steering do `ClaudeAgentRunner`.

Essa separação evita fazer da segurança de capabilities dependente de UI, rede, banco
ou sessão interativa.

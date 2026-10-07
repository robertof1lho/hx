# SPEC-0007 — Reescrita em TypeScript, Fase 3: hooks, operations remotas e modo agêntico

- **Status:** implementada
- **Data:** 2026-09-03
- **Depende de:** SPEC-0005 (Fase 1, `main` `de8984f`), SPEC-0006 (Fase 2, `main` `384d290`), ADR-0015 (charter).
- **Porta:** ADR-0004 (`claude -p` como agente), ADR-0006 (modo agêntico), ADR-0008 (hooks interceptivos), ADR-0009 (abstração de operações). É a Fase 3 inteira do charter, num só corte.

---

## 1. Objetivo

A Fase 1 cortou de propósito três subsistemas que a SPEC-0001 previa e que o
`reference/` Python implementa. A Fase 3 os traz para o TS:

1. **Operations remotas** (ADR-0009) — `Sandbox` já aceita um `Operations` (Fase 1);
   falta o `SSHOperations`, o `ContainerOperations` e a `factory` que lê
   `[operations].backend`. `fs`/`search`/`shell` passam a rodar contra um host
   remoto ou um container sem que nenhuma ferramenta saiba disso.
2. **Hooks interceptivos** (ADR-0008) — `hooks/{registry,loader}.ts` e a re-inserção
   das chamadas que a Fase 1 removeu do `loop.ts` (`runFilter(BEFORE_LLM_CALL)`,
   `runFilter(AFTER_LLM_REPLY)`, `runFilter(AFTER_TOOL_CALL)`, o portão
   `checkToolCall` antes de cada ferramenta, `notify(AGENT_DONE/AGENT_SETTLED)`).
   Hooks são **código** descoberto em `.ai/hooks/*.ts` — raio de explosão maior que
   skills/agentes (markdown inerte); `[hooks].enabled = false` desliga o
   carregamento inteiro.
3. **Modo agêntico** (ADR-0006 + ADR-0004) — `kernel/runners.ts`
   (`ClaudeAgentRunner` via `claude -p`, `ApiClaudeRunner`), `tools/agentic.ts`
   (`run_validation`, `commit` — a **única** garantia que continua em código no modo
   agent-as-orchestrator), `tools/team.ts` (`spawn_team`, map-reduce concorrente),
   `Orchestrator.runAgentic()` e o dispatch de `runnerFor` por `profile.runtime`.
   `hx run --agentic`.

**Fora de escopo (Fases posteriores):** `orchestrator/session.ts` (`AgentSession` —
infra da TUI, Fase 4); `kernel/compaction.ts` (Fase 5); a TUI Ink (Fase 4).

### O que carrega da Fase 1/2 (não muda de contrato)

`AgentLoop.run`, `Orchestrator.run` (máquina determinística), `LLMClient`,
`ToolRegistry`, `EventLog`, `Budget`/`Spend` (só ganham campos aditivos), `Sandbox`
(já parametrizado por `Operations` desde a Fase 1 — a Fase 3 só passa um backend
diferente). Nenhuma asserção de teste das Fases 1/2 muda.

### O que muda

| Módulo | Mudança |
|---|---|
| `src/operations/ssh.ts` | **novo** — `SSHOperations` via `Bun.spawnSync(["ssh", ...])` (sync) + `Bun.spawn` para `run()` |
| `src/operations/container.ts` | **novo** — `ContainerOperations` via `docker exec` |
| `src/operations/factory.ts` | **novo** — `OperationsConfig` + `buildOperations(projectRoot, cfg)` |
| `src/hooks/registry.ts` | **novo** — `HookRegistry`, `ToolCallDecision`, constantes de evento |
| `src/hooks/loader.ts` | **novo** — `loadHooks(dir, cfg, enabled): Promise<HookRegistry>` via `import()` de `.ai/hooks/*.ts` |
| `src/kernel/runners.ts` | **novo** — `Runner` (interface), `ClaudeAgentRunner`, `ApiClaudeRunner` |
| `src/tools/agentic.ts` | **novo** — `agenticTools(cfg, log): Tool[]` → `run_validation`, `commit` |
| `src/tools/team.ts` | **novo** — `teamTools(deps): Tool[]` → `spawn_team` (`Promise.all`) |
| `src/kernel/budget.ts` | `Spend` ganha `usdEquivalent: number` e `subscriptionFor(p): number` (aditivo) |
| `src/kernel/loop.ts` | `AgentLoop` ganha `hooks?: HookRegistry` no `opts`; re-insere as 5 chamadas de hook que a Fase 1 removeu |
| `src/orchestrator/machine.ts` | carrega hooks; `Sandbox` vem de `buildOperations`; `runnerFor` despacha por `runtime` e aceita `budget?` override; `rebuildRegistry` inclui `agenticTools`+`teamTools`; novo `runAgentic(task)` |
| `src/config/index.ts` | seções `[operations]`, `[hooks]`, `[budget_agentic]` no `RawConfig`/`Config`; `hooksDir` |
| `src/cli.ts` | flag `--agentic` no `run` |

### Critérios de aceitação (verificáveis)

| # | Critério | Como se verifica |
|---|---|---|
| C1 | `Sandbox` roda contra um `Operations` arbitrário sem mudança | teste injeta um `FakeOperations` e `fsTools`/`searchTools` funcionam idênticos |
| C2 | `buildOperations` monta o backend por `[operations].backend` | `test/operations/factory.test.ts`: `"local"` → `LocalOperations`; `"ssh"`/`"container"` → a classe certa |
| C3 | `factory` recusa config incompleta com erro claro | `backend="ssh"` sem `ssh_host` → `throw` com a mensagem exata; idem `root`, `container_name` |
| C4 | `SSHOperations`/`ContainerOperations` montam os comandos certos | teste com um `ssh`/`docker` falso no PATH (script que ecoa argv) — `run()` vira `ssh <host> "cd <root> && <cmd>"`; `writeText` usa heredoc por stdin |
| C5 | Hooks carregam de `.ai/hooks/*.ts`; `_`-prefixados ignorados; `enabled=false` não carrega nada | `test/hooks/loader.test.ts` com um dir temporário |
| C6 | `runFilter` encadeia; hook que devolve `undefined` não muta | `test/hooks/registry.test.ts` |
| C7 | Portão `checkToolCall`: `allow:false` bloqueia (ferramenta NUNCA executa), motivo vira o resultado; `arguments` não-nulo substitui | `test/hooks/registry.test.ts` + `test/kernel/loop.test.ts` (loop com um gate que nega) |
| C8 | `loop.ts` com `HookRegistry` vazio = comportamento das Fases 1/2 | os testes de `loop.test.ts`/`e2e-fake-llm.test.ts` existentes passam sem mudança de asserção |
| C9 | `profile.runtime="claude_agent"` → `ClaudeAgentRunner`; `claude` ausente do PATH → `AgentResult{ok:false, reason:"claude_cli_missing"}`, sem throw | `test/kernel/runners.test.ts` com `binary` inexistente |
| C10 | `ClaudeAgentRunner` conta cota de assinatura e respeita o teto | teste: `capFor(budget,"claude")` atingido → `reason:"subscription_quota_exceeded"`, `claude` nem é chamado |
| C11 | `commit` roda os portões antes; vermelho → RECUSA e devolve feedback; verde → `git add -A && git commit` | `test/tools/agentic.test.ts` em repo git temporário |
| C12 | `spawn_team` roda as tarefas concorrentes e junta os relatórios; teto de profundidade | `test/tools/team.test.ts` com `FakeLLM` e 2 perfis; `Promise.all`, não sequencial |
| C13 | `Orchestrator.runAgentic(task)` roda o perfil `manager` com `[budget_agentic]` como rede de segurança, um loop só, escreve `report.json` | `test/orchestrator/agentic.test.ts` com `FakeLLM` |
| C14 | `hx run "<task>" --agentic` → `runAgentic`, sai 0 se `outcome:"completed"` | `test/cli.test.ts` |
| T1 | Zero dependência de runtime | `package.json` `dependencies` ausente; `ssh`/`docker`/`claude`/`git` são binários externos via `Bun.spawn`, não pacotes |
| T2 | `strict`, sem `any` implícito | `tsc --noEmit` limpo; `biome check` limpo |
| T3 | Paridade com o Python nos casos portados | cada módulo/teste carrega `// paridade:` |

---

## 2. Contratos dos módulos da Fase 3

### `src/operations/ssh.ts`, `src/operations/container.ts`

Ambos implementam a interface `Operations` da Fase 1
(`src/operations/local.ts`) — `root`, `readText`, `writeText`, `exists`, `isDir`,
`listEntries`, `run`. Métodos síncronos usam `Bun.spawnSync`; `run()` é `async` via
`Bun.spawn` (paridade com o Python: lá também só `run()` cruza como comando único
enquanto os outros bloqueiam).

```ts
// paridade: reference/harness/operations/ssh.py
export class SSHOperations implements Operations {
  constructor(root: string, host: string, sshOpts?: string[], timeoutS?: number); // timeout default 30
  // _ssh(remoteCmd, timeoutS, inputText?) → RunResult ; "ssh não encontrado no PATH local" se faltar
  // readText:  ssh host "cat <q(path)>"   ; exit != 0 → throw
  // writeText: ssh host "mkdir -p <q(parent)> && cat > <q(path)>"  com content por stdin (heredoc)
  // exists / isDir: test -e / test -d  → exit 0
  // listEntries: find <q(path)> -mindepth 1 -maxdepth 1 -printf '%y %f\n'  → [(name, isDir)]
  // run(cmd, t): ssh host "cd <q(root)> && <cmd>"
}
```

`ContainerOperations` é idêntico trocando `["ssh", ...sshOpts, host, remoteCmd]`
por `["docker", "exec", ...(inputText ? ["-i"] : []), container, "sh", "-c", remoteCmd]`
e as mensagens de erro `via ssh` → `no container` / `docker não encontrado`.

`q(s)` = quoting shell POSIX de aspas simples (reaproveitar o `shQuote` de
`src/tools/search.ts` — extrair para um utilzinho compartilhado se ficar mais limpo).

### `src/operations/factory.ts`

```ts
// paridade: reference/harness/operations/factory.py
export interface OperationsConfig {
  backend: "local" | "ssh" | "container";
  root: string;            // obrigatório p/ ssh e container; ignorado em local
  sshHost: string;
  sshOpts: string[];
  containerName: string;
  timeout: number;         // default 30
}
export function buildOperations(projectRoot: string, cfg: OperationsConfig): Operations;
// "local" → new LocalOperations(projectRoot)
// "ssh"   → exige sshHost e root (erros: `[operations] backend='ssh' exige ssh_host` / `... exige root (caminho no host remoto)`)
// "container" → exige containerName e root
// backend desconhecido → `[operations] backend desconhecido: '<x>'`
```

### `src/hooks/registry.ts`

```ts
// paridade: reference/harness/hooks/registry.py
export const BEFORE_LLM_CALL = "before_llm_call";
export const AFTER_LLM_REPLY = "after_llm_reply";
export const BEFORE_TOOL_CALL = "before_tool_call";
export const AFTER_TOOL_CALL  = "after_tool_call";
export const AGENT_DONE       = "agent_done";
export const AGENT_SETTLED    = "agent_settled";

export interface ToolCallDecision {
  allow: boolean;                        // false → ferramenta NÃO executa; reason vira o resultado
  arguments: Record<string, unknown> | null; // não-nulo → substitui os args antes de executar / do próximo portão
  reason: string;
}

export type FilterFn = (payload: unknown, ctx: Record<string, unknown>) => unknown;
export type GateFn = (name: string, args: Record<string, unknown>, ctx: Record<string, unknown>) => ToolCallDecision | null | undefined;

export class HookRegistry {
  on(event: string, fn: FilterFn | GateFn): void; // BEFORE_TOOL_CALL → gate; senão → filter
  hasGates(): boolean;
  runFilter<T>(event: string, payload: T, ctx?: Record<string, unknown>): T;   // encadeia; undefined/null do hook = sem mudança
  notify(event: string, payload: unknown, ctx?: Record<string, unknown>): void; // como runFilter, retorno ignorado
  checkToolCall(name: string, args: Record<string, unknown>, ctx?: Record<string, unknown>): ToolCallDecision; // cadeia de gates; primeiro allow:false vence
}
```

`runFilter`/`notify`/`checkToolCall` **não lançam** por conta própria; se um hook
lançar, o erro sobe (é código do usuário — igual ao Python, que não engole). O
`EventLog` já isola *seus* assinantes; hooks são outra coisa.

### `src/hooks/loader.ts`

```ts
// paridade: reference/harness/hooks/loader.py
export async function loadHooks(dir: string, cfg: Config, enabled = true): Promise<HookRegistry>;
// enabled=false OU dir não existe → HookRegistry vazio
// para cada `.ai/hooks/*.ts` (ordenado, ignora os que começam com "_"):
//   const mod = await import(pathToFileURL(path).href);
//   if (typeof mod.register === "function") mod.register(registry, cfg);
```

Um hook TS é um `.ts` exportando `export function register(hooks: HookRegistry, cfg: Config): void`.
(Divergência necessária do Python `.py` — `.ai/hooks/` passa a conter `.ts`.)

### `src/kernel/runners.ts`

```ts
// paridade: reference/harness/kernel/runners.py
export interface Runner {
  run(profile: AgentProfile, tools: ToolRegistry, task: string, opts?: { extraContext?: string }): Promise<AgentResult>;
}
export class ClaudeAgentRunner implements Runner {
  constructor(log: EventLog, spend: Spend, budget: Budget, opts?: {
    binary?: string;          // default "claude"
    permissionMode?: string;  // default "acceptEdits"
    timeout?: number;         // default 900 (s)
    cwd?: string;
  });
  available(): boolean;       // Bun.which(this.binary) != null
  // run(): se cota "claude" (capFor) atingida → AgentResult{ok:false, reason:"subscription_quota_exceeded"} (não chama claude)
  //        se !available() → AgentResult{ok:false, reason:"claude_cli_missing"}
  //        senão: Bun.spawn(["claude","-p",prompt,"--output-format","json","--permission-mode",mode,
  //               ...(systemPrompt ? ["--append-system-prompt", systemPrompt] : []),
  //               ...(tools.length ? ["--allowedTools", tools.join(",")] : []),
  //               ...(model ? ["--model", model] : [])], { cwd, timeout })
  //        bumpSubscription("claude"); parse JSON stdout → { result, total_cost_usd, num_turns, session_id }
  //        spend.usdEquivalent += total_cost_usd  (NÃO entra em maxUsd — é assinatura, não fatura)
  //        AgentResult{ ok: exit===0, output: result, iterations: num_turns||1, reason: exit===0 ? "completed":"claude_cli_error" }
  //        stdout não-JSON → reason "invalid_json"; timeout → reason "timeout"
}
export class ApiClaudeRunner implements Runner {
  // envolve um ClaudeAgentRunner; depois do run(): move spend.usdEquivalent → spend.addLlm(usage(0,0,moved)); bumpSubscription("claude", -1)
}
```

`Spend` (aditivo em `src/kernel/budget.ts`):
- `usdEquivalent = 0` — acumulador separado de `usd`; `toJSON()` inclui.
- `subscriptionFor(provider: string): number` → `this.subscriptionCalls[provider] ?? 0`.
- `bumpSubscription(provider, amount = 1)` já existe — aceitar `amount` negativo (o `ApiClaudeRunner` faz `-1`).

### `src/tools/agentic.ts`

```ts
// paridade: reference/harness/tools/agentic.py
export function agenticTools(cfg: Config, log: EventLog): Tool[]; // [run_validation, commit]
// run_validation(): runGates(cfg.gates, cfg.projectRoot, {stopOnFirstFailure:false}); emite "validation";
//   passou → `ok: <summary>` ; senão → `REPROVADO: <summary>\n\n<feedback>`
// commit({message}): runGates(..., {stopOnFirstFailure:true}); emite "commit_attempt";
//   !passed → `RECUSADO: a validação determinística falhou, commit bloqueado.\n<feedback>\nCorrija e chame commit novamente.`
//   passed  → Bun.spawn(["git","add","-A"], {cwd}) ; Bun.spawn(["git","commit","-m",message], {cwd})
//     exit != 0 → `ERRO no git commit (exit=<n>):\n<stdout+stderr fatiado a 4000>`
//     ok → emite "commit_done" ; retorna `ok: commit realizado — <summary>` ; mutates:true
```

### `src/tools/team.ts`

```ts
// paridade: reference/harness/tools/team.py
export interface TeamDeps { // mesmo shape de SubagentDeps, sem `llm` obrigatório no gate de depth
  log: EventLog; budget: Budget; depth: number;
  profiles: Record<string, AgentProfile>;
  toolRegistry: ToolRegistry; skillsTools: Tool[];
  runnerFactory: (p: AgentProfile, depth: number, fraction: number) => Runner;
  withEagerSkills: (p: AgentProfile) => AgentProfile;
}
export function teamTools(deps: TeamDeps): Tool[]; // [spawn_team]
// delegable = profiles sem "manager"
// spawn_team({assignments}): JSON.parse → array de {agent, task}; vazio/inválido → ERRO
//   depth >= budget.maxSubagentDepth → BLOQUEADO
//   emite "spawn_team" {n, agents}
//   const results = await Promise.all(items.map(runOne));  // concorrência real (event loop + fetch async)
//   runOne: profile = delegable[agent] (ou ERRO); withEagerSkills; child = runnerFactory(profile, depth+1, 0.3/max(1,len(delegable)));
//           subset = profile.tools.length ? toolRegistry.subset(...) : toolRegistry ; skillsTools.add ; child.run(profile, subset, task)
//   retorno: junta `## <agent> <✓|✗>\ntarefa: <task[:150]>\n<output>` com "\n\n"
```

### `src/orchestrator/machine.ts` (aditivo)

- Construtor: `this.hooks = await loadHooks(cfg.hooksDir, cfg, cfg.hooksEnabled)` — **async**, então move para `Orchestrator.create` (que já é async desde a Fase 2). O construtor síncrono recebe `hooks?: HookRegistry` no `opts` (default `new HookRegistry()` vazio — os testes que usam o construtor direto seguem sem hooks).
- `rebuildRegistry()`: `const ops = buildOperations(this.cfg.projectRoot, this.cfg.operations); const sandbox = new Sandbox(ops);` (era `new Sandbox(this.cfg.projectRoot)`). Adiciona `agenticTools(this.cfg, this.log)` e `teamTools({...})` ao registry (least privilege: só entram num perfil se ele listar em `tools`).
- `runnerFor(profile, depth = 0, opts: { fraction?: number; budget?: Budget } = {})`:
  - `budget = opts.budget ?? (opts.fraction === undefined ? this.budget : childBudget(this.budget, opts.fraction))`
  - `profile.runtime === "claude_agent"` → `new ClaudeAgentRunner(this.log, this.spend, budget, { cwd: this.cfg.projectRoot })`
  - `profile.runtime === "claude_api"` → `new ApiClaudeRunner(...)`
  - senão → `new AgentLoop(this.llm, this.log, this.spend, budget, { depth, hooks: this.hooks })`
  - **compat:** os call-sites da Fase 1 que passam `runnerFor(p, depth, frac)` posicional mudam para `runnerFor(p, depth, { fraction: frac })`. `subagent.ts`/`team.ts` recebem o factory já adaptado.
- `run()` (máquina determinística) passa `hooks: this.hooks` ao `AgentLoop` que cria (via `runnerFor`).
- `runAgentic(task): Promise<AgenticSummary>` — porta `machine.py::run_agentic`. Tipo próprio, **não** o `RunSummary` da máquina determinística:
  ```ts
  export interface AgenticSummary {
    runId: string;
    outcome: string;            // "completed" se result.ok, senão result.reason
    managerIterations: number;
    spend: Record<string, unknown>;
    runDir: string;
  }
  ```
  `manager = withEagerSkills(profiles.manager)` (ausente → `throw new Error("perfil 'manager' não encontrado em <agentsDir>/manager.md")`); `runner = runnerFor(manager, 0, { budget: cfg.budgetAgentic })`; `tools = manager.tools.length ? registry.subset(manager.tools) : registry`; emite `agentic_run_start` `{ runId, task, safetyNet: {...cfg.budgetAgentic} }`; `result = await runner.run(manager, tools, task, { extraContext: contextBlock() })`; escreve `report.json` com o `AgenticSummary`; emite `agentic_run_end` `{ ...summary }`.

### `src/kernel/loop.ts` (re-inserção dos hooks — paridade com `loop.py`)

`AgentLoop` ganha `hooks: HookRegistry` (via `opts.hooks ?? new HookRegistry()`).
Dentro de `run()`:
- antes de `this.llm.complete(...)`: `messages = this.hooks.runFilter(BEFORE_LLM_CALL, messages, { agent: profile.name, depth: this.depth }); this.messages = messages;`
- depois de `complete`: `rep = this.hooks.runFilter(AFTER_LLM_REPLY, rep, { agent: profile.name, depth: this.depth });`
- por tool call, antes de `tools.call`: se `this.hooks.hasGates()`, faz `JSON.parse` dos args (falha → deixa `tools.call` reportar), chama `this.hooks.checkToolCall(name, parsedArgs, { agent: profile.name, depth: this.depth })`; `!decision.allow` → emite `tool_call_blocked`, o resultado da ferramenta vira `` `BLOQUEADO por hook: ${decision.reason || "sem motivo informado"}` `` (ferramenta NÃO executa); senão usa `decision.arguments ?? parsedArgs`.
- depois de `tools.call`: `result = this.hooks.runFilter(AFTER_TOOL_CALL, result, { agent: profile.name, tool: call.name });`
- ao terminar (sem tool calls): `this.hooks.notify(AGENT_DONE, res, { agent: profile.name }); this.hooks.notify(AGENT_SETTLED, res, { agent: profile.name });` antes do `return`. Idem nos returns de budget/max_iterations (só `AGENT_SETTLED`).

Com `HookRegistry` vazio, todo `runFilter` devolve o payload intacto, `hasGates()` é
`false`, `notify` é no-op → **C8**.

### `src/config/index.ts` (aditivo)

```ts
export interface Config {
  // … campos das Fases 1/2 …
  operations: OperationsConfig;           // default { backend:"local", root:"", sshHost:"", sshOpts:[], containerName:"", timeout:30 }
  hooksEnabled: boolean;                  // [hooks].enabled, default true
  hooksDir: string;                       // join(abs, ".ai/hooks")
  budgetAgentic: Budget;                  // [budget_agentic] via budgetFromToml + DEFAULT_BUDGET_AGENTIC
}
```

`DEFAULT_BUDGET_AGENTIC` (paridade `config.py:24-28`): `maxUsd 5.0, maxTokens 2_000_000,
maxLlmCalls 150, maxWallSeconds 3600, maxToolCalls 400, maxSubagentDepth 3,
maxSubscriptionCalls 20`. `budgetFromToml` ganha um 2º arg opcional `defaults`
(merge sob os `DEFAULTS` antes dos overrides do toml) para o `[budget_agentic]`.
`[operations]` e `[hooks]` no `RawConfig` são snake_case (`ssh_host`, `ssh_opts`,
`container_name`); mapear.

### `src/cli.ts` (aditivo)

`run` reconhece `--agentic` (flag booleana): `if (rest.includes("--agentic"))` →
`await orch.runAgentic(task)` no lugar de `orch.run(task)`. `--agentic` entra em
`VALUE_FLAGS`? Não — é booleana, `positional()` já a pula.

---

## 3. Testes

| Arquivo | Porta | Cobre |
|---|---|---|
| `test/operations/factory.test.ts` | `test_operations.py` | C2, C3 (backend dispatch + erros de config) |
| `test/operations/ssh.test.ts` | `test_operations.py` | C4 — `ssh`/`docker` falso no PATH (script que grava argv num arquivo); comandos e heredoc |
| `test/hooks/registry.test.ts` | `test_hooks.py` | C6, C7 (encadeamento de filtros, portão nega/modifica) |
| `test/hooks/loader.test.ts` | `test_hooks.py` | C5 (descoberta `.ai/hooks/*.ts`, `_`-prefix, `enabled=false`) |
| `test/kernel/loop.test.ts` (adição) | `test_hooks.py` | C7 no loop (gate que nega → ferramenta não executa), C8 (registry vazio = Fases 1/2) |
| `test/kernel/runners.test.ts` | `test_runners.py` | C9, C10 (`claude` ausente, cota estourada, parse do JSON) — com `binary` apontando p/ um script falso |
| `test/kernel/budget.test.ts` (adição) | `test_budget.py` | `usdEquivalent`, `subscriptionFor`, `bumpSubscription(-1)` |
| `test/tools/agentic.test.ts` | `test_agentic_tools.py` | C11 — repo git temporário, portão que passa/falha |
| `test/tools/team.test.ts` | `test_spawn_team.py` | C12 — `Promise.all`, 2 perfis `FakeLLM`, teto de profundidade |
| `test/orchestrator/agentic.test.ts` | `test_run_agentic.py` | C13 — `runAgentic` com `FakeLLM`, `report.json` |
| `test/cli.test.ts` (adição) | `test_cli_surface.py` | C14 — `hx run "..." --agentic` |
| `test/orchestrator/e2e-fake-llm.test.ts` (adição) | — | C1/C8 regressão: `Orchestrator.create` com hooks vazios + operations local roda igual |

`bun run check` verde no fim. Nenhum teste das Fases 1/2 muda de asserção.

---

## 4. Riscos conhecidos

1. **`Bun.spawnSync` para SSH/container** — o Python bloqueia em `subprocess.run`; o
   TS mantém a interface `Operations` síncrona (exceto `run()`) usando `spawnSync`.
   Se algum backend futuro exigir I/O assíncrono nos getters, a interface inteira
   vira `Promise` e `fs.ts`/`search.ts` mudam junto — fora de escopo aqui.
2. **Hooks como `.ts`** — o Python carrega `.ai/hooks/*.py` com `importlib`; o TS
   carrega `.ai/hooks/*.ts` com `import()`. Divergência de extensão registrada no
   contrato. Um hook TS roda com o privilégio do processo Bun — o mesmo raio de
   explosão do Python; `[hooks].enabled=false` é a mitigação e continua sendo o
   padrão seguro para repositório não confiável.
3. **`claude -p` no ambiente** — `ClaudeAgentRunner` depende do binário `claude` e de
   um login de assinatura válido. Os testes usam um script falso; a validação real
   (um `hx run` com um perfil `runtime:"claude_agent"`) é manual, pós-merge.
4. **`spawn_team` concorrente** — `Promise.all` sobre `child.run()` dá concorrência
   real porque cada `run()` await-a `fetch`. Não há `ThreadPoolExecutor` nem limite
   de 8 workers explícito (o event loop serializa CPU); se um teste precisar de
   ordem determinística nos relatórios, ordenar por `agent` antes de juntar.
5. **`runnerFor` mudou de assinatura** (`fraction` posicional → `opts.fraction`).
   Todos os call-sites internos (`run`, `review`, `subagent.ts`, `team.ts`) mudam
   juntos no mesmo commit para não quebrar a Fase 1/2. Coberto por C8 + os e2e
   existentes.

---

## 5. Primeiro passo (não é implementação — é a fiação)

```bash
git switch -c ts-fase-3
```

O `.ai/hooks/` provavelmente não existe ainda — os testes de `loadHooks` criam
dirs temporários; nenhum hook real é adicionado nesta fase. `manager.md` já existe
em `.ai/agents/`.

Depois: `writing-plans` a partir desta spec.

# SPEC-0014 — Portabilidade, generalização e robustez do hx

- **Status:** implementada (2026-10-06, branch `worktree-perfis-padrao-skill-hx`): ondas 1–5 em frentes paralelas, merges `9e4b28b`…`bf527bd`; executável Windows verificado na CI (job `windows`); a suíte inteira no Windows segue com `continue-on-error` até zerar as falhas restantes
- **Data:** 2026-10-06
- **Depende de:** ADR-0009, ADR-0010, ADR-0016, ADR-0018, ADR-0023, ADR-0026, ADR-0027, ADR-0028
- **Fontes:** RESEARCH-0004; varredura somente-leitura do código em 2026-10-06 (arquivo:linha abaixo)

## 1. Problema

O hx roda bem neste repositório, nesta máquina e com o CLIProxy deste operador. Fora disso,
falha de três jeitos.

**Portabilidade (rodar em qualquer máquina Linux).**
- O artefato da release é um bundle JS com `#!/usr/bin/env bun` (`scripts/build.mjs`, `Bun.build`
  com `target: "bun"`): exige Bun instalado. `bun build --compile` não é usado. O artefato
  `linux-arm64` é o mesmo JS gerado num runner x64. A CI usa `bun-version: latest`
  (`.github/workflows/build-portable.yml`), então o build não é reproduzível. O `INSTALL.md` não
  diz que precisa de Bun, e o exemplo Docker parte de `node:22-alpine`.
- O wrapper npm monta o comando como string e roda com `shell: true`
  (`npm-wrapper/bin/hx.js:65`): `hx run "adicionar X"` é quebrado em palavras e um metacaractere
  de shell na tarefa é executado (falha de segurança).
- O `hx_start` do MCP relança `<HX_ROOT>/src/cli.ts` (`src/mcp/control.ts:85,101-113`), que não
  existe no binário instalado.
- Repo privado: `hx init`/`hx upgrade` só baixam com `GITHUB_TOKEN`, e o 404 aparece como
  "versão não encontrada" (`src/cli-commands/releases.ts:48,63-65`). `hx upgrade` atualiza só o
  `.hx/`, não o binário, e recusa tags `-rc` (`src/cli-commands/upgrade.ts:46`).

**Generalização (qualquer projeto, linguagem e provedor).**
- Bun/TypeScript está fixo nos padrões: `DEFAULT_ALLOW` (`src/config.ts:18-28`), os comandos
  dos perfis vanilla de worker (`src/workers/profiles.ts:97,131,148`), o `WORKERS_TEMPLATE` do
  init (`src/cli-commands/init.ts`, `src/**`, `test/**`, `bun test`), o hook de diagnóstico que
  só conhece o biome (`src/hooks/diagnostics.ts:27-36`) e o texto das skills (`tdd`,
  `diagnostico-de-bugs`, `revisao-dois-eixos` mandam rodar `bun test`). Num projeto Python, Go
  ou Rust o worker não consegue rodar `pytest`/`cargo test`: a capacidade é vanilla ∩ projeto, e o
  projeto só restringe.
- **Zero portões passa em silêncio:** `ValidationReport.passed` é `every(...)`, verdadeiro na lista
  vazia (`src/validation/gates.ts:79`). Sem `[validation]`, o `implement` aprova, o `commit` do
  modo agêntico commita sem verificar nada (`src/tools/agentic.ts:119`) e `hx check` sai 0.
- Modelos presos ao catálogo de um proxy: `main = gpt-5.5` por padrão e perfis com
  `gpt-oss-120b-medium`, `claude-opus-5-5`, `gpt-5.6-terra` no frontmatter. O preflight lista
  `/models` mas não confere os modelos configurados (`src/kernel/preflight.ts:20-40`): um
  catálogo diferente só aparece como falha depois de percorrer toda a cadeia de fallback.
- Só o dialeto OpenAI com `Authorization: Bearer` (`src/kernel/llm.ts:356-360`); a API nativa da
  Anthropic e provedores com `x-api-key` não funcionam; chave vazia vira `Bearer `.
- `network: ["loopback:8317"]` dos perfis vanilla é recusado pelo parser
  (`src/operations/jail.ts:669`): pela interseção, nenhum projeto consegue liberar um host para
  um worker, e a allowlist da Q38 fica inalcançável.

**Robustez (falhar alto, nunca a meio caminho).**
- Workers exigem ai-jail mesmo com backend `local` (`src/workers/runner.ts:124`), e `jail = false`
  é recusado para worker com `run_command` (`src/workers/config.ts:131`): sem bubblewrap, o
  code-writer não roda teste nenhum.
- A CLI não tem captura de nível superior: erro em `loadConfig`/`Orchestrator.create` sai como
  stack trace do Bun, sem `report.json`; há `process.exit(2)` depois de criar o orquestrador
  (`src/cli.ts:671-697`); `--budget-usd` inválido vira `NaN`; um comando digitado errado abre a TUI
  com o erro como prompt (`src/cli.ts:724-727`).
- `hx doctor` não confere versão do Bun, existência dos modelos, chave vazia, identidade git,
  portões vazios nem a exigência de ai-jail dos workers; proxy inacessível não muda o código de
  saída (`src/cli.ts:267,362-375,594`).
- Worktrees de `spawn_team` órfãos depois de SIGKILL nunca são limpos (não há `worktree prune` em
  `src/`); a trava de run tem corrida entre dois processos que veem a mesma trava velha
  (`src/kernel/resources.ts:224-229`); `hx resume` recomeça a fase sem deduplicar efeitos.
- Os testes e2e de `ssh` e `container` só rodam com variável de ambiente, nunca na CI.

## 2. Decisões

- **D1 — Linux x64/arm64 e Windows x64 (ADR-0027, emenda o ADR-0023).** Portabilidade é
  "qualquer Linux x64/arm64 ou Windows x64 sem pré-requisito além do sandbox da plataforma".
  No Windows não há ai-jail: backend `local` ou `container`, shell do Git for Windows ou `cmd`.
  macOS fica fora até decisão de produto (§5).
- **D2 — Binário autossuficiente.** A release passa a publicar executáveis de
  `bun build --compile --target=bun-linux-{x64,arm64}` e `bun-windows-x64` (`hx-windows-x64.exe`), com a versão do Bun fixada na CI; o bundle
  com shebang deixa de ser o artefato. O piso embutido (ADR-0026) continua dentro do binário.
- **D3 — Sem portão não há entrega silenciosa.** Zero portões emite `gates_empty` (evento e
  aviso no report), faz o `hx doctor` sair com erro e faz o `commit` recusar, salvo
  `[validation] allow_no_gates = true` declarado no projeto. O `implement` segue rodando, mas o
  report marca a ausência.
- **D4 — A pilha do projeto define os comandos.** `hx init` detecta a pilha (`package.json` e o
  gerenciador pelo lockfile, `pyproject.toml`, `go.mod`, `Cargo.toml`) e gera portões,
  `allow_commands` e caminhos dos workers. Os perfis vanilla deixam de fixar comandos: o teto de
  comandos de um worker passa a ser os comandos dos portões do projeto mais a allowlist dele (a
  regra de interseção do ADR-0016 continua; muda só o vanilla, que vira "o projeto decide"). O
  mesmo vale para `network` dos vanilla (`["*"]` = o projeto decide). Regra registrada no
  ADR-0028. As skills falam em "o
  comando de teste dos portões" em vez de `bun test`.
- **D5 — Modelos conferidos antes de gastar.** Preflight e `hx doctor` comparam `[models]`, o
  `model:` de cada perfil e as cadeias de fallback com o `/models` do provedor; modelo ausente sem
  substituto disponível falha antes da primeira chamada, com a dica de remapear. `[models]` ganha
  `profiles.<nome> = "<modelo>"` para remapear perfis padrão sem copiar o arquivo.
- **D6 — Provedor por configuração.** `[llm] auth_header = "bearer" | "x-api-key"` e
  `extra_headers`; chave vazia não envia o cabeçalho. Documentar os provedores verificados
  (CLIProxy, OpenAI, OpenRouter, Ollama, vLLM). A API nativa da Anthropic fica fora (§4).
- **D7 — Sem ai-jail, opt-in explícito e auditado.** `[workers] unsandboxed_shell = true` libera
  workers com `run_command` sem jail; o report e o `hx doctor` marcam `unsandboxed_workers`. O
  padrão continua falhando fechado.
- **D8 — Toda saída escreve o fim.** Um único invólucro na CLI captura erros e sinais e grava
  `run_end` com `failureClass` (e `report.json` quando há run); flags numéricas e comandos são
  validados antes de qualquer efeito; comando desconhecido sai com erro e sugestão.
- **D9 — Distribuição honesta.** Wrapper npm com `spawnSync(binário, argv)` sem shell; `hx_start`
  relança `process.execPath` com `detached: true` (sem `setsid` nem `src/cli.ts`);
  `releases.ts` aceita `GH_TOKEN` e dá a dica de token no 404; `hx upgrade` aceita `-rc` e diz
  como atualizar o binário (ou se atualiza); `INSTALL.md` reflete o binário compilado.
- **D10 — Limpeza na partida.** No início de cada run, `git worktree prune` e remoção dos
  `wt-*` órfãos do scratch; a trava de run troca o "apaga e recria" por rename atômico.

## 3. Critérios de aceite

Ondas na ordem de execução; cada onda é mesclável sozinha.

**Onda 1 — falhar alto (S, sem mudança de comportamento para quem já configurou tudo)**

| # | Critério | Como se verifica |
|---|---|---|
| R1 | Zero portões emite `gates_empty`, o report lista o aviso e o `commit` recusa com `BLOCKED:` salvo `allow_no_gates = true` | teste em `test/tools/agentic.test.ts` "commit sem portões"; teste em `test/validation/` para o evento |
| R2 | `hx doctor` sai ≠ 0 com: portões vazios, modelo configurado ausente do `/models`, chave do LLM vazia, proxy inacessível, Bun abaixo da versão mínima | teste em `test/cli/doctor*.test.ts` com proxy falso; `hx doctor; echo $?` num projeto sem portões imprime `1` |
| R3 | Erro em `loadConfig`/`Orchestrator.create` sai com mensagem de uma linha e código ≠ 0, sem stack trace; com run criado, `run_end` tem `failureClass` | teste em `test/cli.test.ts` com config TOML inválido |
| R4 | `--budget-usd abc` e comando desconhecido saem com erro antes de qualquer efeito | teste em `test/cli.test.ts` |
| R5 | Wrapper npm repassa `hx run "a b; touch x"` como um argumento só e não cria `x` | teste em `test/scripts/` executando `npm-wrapper/bin/hx.js` com binário falso |

**Onda 2 — generalização**

| # | Critério | Como se verifica |
|---|---|---|
| G1 | `hx init` num projeto Python (`pyproject.toml`), Go (`go.mod`) e Rust (`Cargo.toml`) gera portões, `allow_commands` e caminhos da pilha | `test/cli-commands/init-template.test.ts` com um fixture por pilha |
| G2 | Worker code-writer num projeto Python roda `pytest` quando é comando de portão do projeto; continua sem rodar comando fora dos portões e da allowlist | teste em `test/workers/` |
| G3 | Nenhum `bun` fixo em `src/config/index.ts` `DEFAULT_ALLOW`, `src/workers/profiles.ts` nem nas skills padrão | `grep -rn "bun test" src/workers/profiles.ts .ai/skills` vazio; teste PP de skills |
| G4 | Preflight falha antes da primeira chamada quando nenhum modelo da cadeia de um perfil existe no `/models`, com a dica de remapear; `[models] profiles.reader = "x"` remapeia o perfil | teste em `test/kernel/preflight.test.ts` com proxy falso |
| G5 | `auth_header = "x-api-key"` envia `x-api-key`; chave vazia não envia cabeçalho de autenticação | teste em `test/kernel/llm*.test.ts` com servidor falso |
| G6 | Um projeto consegue liberar `example.com` a um worker (allowlist Q38 alcançável) | teste em `test/workers/capabilities*.test.ts` |

**Onda 3 — portabilidade e distribuição**

| # | Critério | Como se verifica |
|---|---|---|
| P1 | A release publica executáveis compilados `hx-linux-x64` e `hx-linux-arm64` que rodam `hx version` e `hx doctor` numa imagem sem Bun | job da CI que roda o binário em `ubuntu:24.04` limpo; `file hx-linux-x64` diz ELF |
| P2 | A versão do Bun da CI é fixa | `.github/workflows/build-portable.yml` sem `latest` |
| P3 | `hx_start` funciona a partir do binário instalado | teste e2e em `test/mcp/control.test.ts` usando `process.execPath` |
| P4 | 404 de repo privado sem token diz para exportar `GITHUB_TOKEN`/`GH_TOKEN`; `GH_TOKEN` é aceito | teste em `test/cli-commands/releases.test.ts` (fake com `privateRepo`) |
| P5 | `hx upgrade v0.2.0-rc1` é aceito | teste em `test/cli-commands/upgrade.test.ts` |
| P6 | `INSTALL.md` descreve o binário compilado, sem pré-requisito de Bun | inspeção do `INSTALL.md` |

**Onda 4 — robustez de execução**

| # | Critério | Como se verifica |
|---|---|---|
| R6 | `unsandboxed_shell = true` deixa o worker com `run_command` rodar sem ai-jail; report e doctor marcam `unsandboxed_workers`; sem a chave, segue falhando fechado | teste em `test/workers/` |
| R7 | Worktree `wt-*` órfão de um run morto é removido na partida do próximo run | teste em `test/operations/worktree*.test.ts` |
| R8 | Dois processos disputando uma trava velha: só um vence, e nenhum apaga a trava nova do outro | teste em `test/kernel/resources*.test.ts` |
| R9 | Os e2e de `ssh` e `container` rodam na CI (serviço Docker no job) | `.github/workflows/` com o job; `gh run view` verde |

**Onda 5 — Windows (ADR-0027)**

| # | Critério | Como se verifica |
|---|---|---|
| W1 | A release e a CI produzem `hx-windows-x64.exe` compilado, sem exigir Bun | job `windows-latest` da CI baixa o artefato e roda `hx-windows-x64.exe version` |
| W2 | Num `windows-latest` limpo, `hx doctor`, `hx init`, `hx wiki orient`, `hx wiki index`, `hx wiki lint` e `hx check` saem 0 num projeto recém-iniciado | job `windows-smoke` da CI verde |
| W3 | `hx init` no Windows grava `backend = "local"` e o opt-in dos workers sem jail, com comentário | teste em `test/cli-commands/init*.test.ts` com plataforma simulada; job `windows-smoke` confere o arquivo |
| W4 | `run_command` e portões no Windows usam o `bash` do Git for Windows quando presente e `cmd.exe` sem ele; `<run_context>` e `hx doctor` dizem qual | teste unitário com `Bun.which` simulado; job `windows-smoke` roda um portão `echo ok` |
| W5 | Ferramentas de arquivo aceitam `\` e `/`, recusam escapar da raiz também com caminho em outra letra de unidade ou caixa diferente, e devolvem caminhos com `/` | teste em `test/tools/fs*.test.ts` com caminhos Windows (`path.win32`) |
| W6 | A suíte de testes roda no `windows-latest` (testes POSIX-only marcados e justificados) | job da CI `bun test` no Windows verde |

## 4. Fora de escopo

- **macOS:** ADR-0023 vale para ele; o gatilho é um operador real precisando.
- **Sandbox nativo do Windows:** fora (ADR-0027); isolamento no Windows é via `container`.
- **API nativa da Anthropic (Messages):** o CLIProxy e OpenRouter já expõem Claude no dialeto
  OpenAI; o gatilho é um usuário sem acesso a nenhum dos dois.
- **Deduplicação de efeitos no `hx resume`** (L): exige marcador por chamada de ferramenta; o
  gatilho é um caso real de efeito duplicado depois de um resume.
- **Dividir `orchestrator/machine.ts`:** refatoração de risco alto, sem mudança de comportamento;
  fica para depois da onda 2, que mexe nas mesmas fronteiras.
- **Publicar no npm:** segue dependendo do `NPM_TOKEN` (concept de release).

## 5. Riscos e perguntas abertas

**Execução em paralelo (decisão do operador, 2026-10-06).** As ondas rodam ao mesmo tempo, uma
frente por worktree a partir do mesmo commit, com dono por arquivo para evitar conflito; o
controlador mescla na ordem A → B1 → B2 → D → C1 → C2 e roda `bun run check` depois de cada
merge. Frentes: **A** onda 1 sem o doctor (portões vazios, CLI, flags); **B1** G1–G3, G6
(pilha, workers, skills); **B2** G4, G5 e R2 (modelos, provedor, doctor); **C1** P1–P6, R5 e W1
(build, CI, release, wrapper npm, INSTALL); **C2** W3–W6 e P3 (código Windows, MCP); **D** R6–R9.


- **Repo privado** (dono do produto): tornar o repositório ou só as releases públicas resolve o
  `hx init` sem token em qualquer máquina; manter privado exige token em toda máquina (P4 só melhora
  a mensagem).
- **D4 muda a regra dos perfis vanilla:** o teto de comandos passa a vir do projeto. A defesa
  continua no jail sem rede e no piso do modo `auto`; vale um ADR emendando o ADR-0016 antes da
  onda 2.
- **D7 é um opt-out de segurança:** o padrão continua fechado, mas um projeto pode desligar o jail
  dos workers. A marca no report e no doctor é a mitigação.
- **`bun build --compile`** gera binários de ~90 MB e pode ter diferenças de comportamento com
  `import.meta.dir` (já tratadas no piso embutido) e com a TUI (ink); a onda 3 começa com um
  teste de fumaça do binário compilado.

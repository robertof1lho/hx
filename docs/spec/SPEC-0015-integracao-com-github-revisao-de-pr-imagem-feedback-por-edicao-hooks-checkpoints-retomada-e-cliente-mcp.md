# SPEC-0015 — Integração com GitHub, revisão de PR, imagem, feedback por edição, hooks, checkpoints, retomada e cliente MCP

- **Status:** implementada (2026-10-06, branch `worktree-perfis-padrao-skill-hx`): frentes F1–F6 mescladas (`bf1cf0c` F1, `70a32ba` F2, `9e4b28b` F3, F4, `c67d565` F5, `08c4f15` F6); nenhum teste toca o GitHub real; validação com `gh` real e modelo real ainda não feita
- **Data:** 2026-10-06
- **Depende de:** ADR-0003, ADR-0008, ADR-0013, ADR-0016, ADR-0024, ADR-0025, SPEC-0013 (Q25 snapshot e revert), SPEC-0014
- **Fontes:** comparação com 15 harnesses de referência em 2026-10-06 (resumida na RESEARCH-0004 e no relatório da sessão); decisão do operador em 2026-10-06: implementar os 11 itens de uma vez, em paralelo

## 1. Problema

O hx entrega um commit local validado e para aí. Os harnesses de referência (Claude Code,
Codex, Jules, Copilot coding agent, Cursor, OpenHands, Aider) fecham o ciclo no GitHub (PR,
correção de CI, revisão, issue como entrada) e oferecem extensões que o hx não tem:
- **GitHub:** não há código de GitHub em `src/`. O run termina num commit local, sem PR. Não há
  GitHub Action, laço de correção da CI, nem entrada a partir de uma issue.
- **Revisão:** o revisor de outra família de modelo (ADR-0013) só roda dentro de um run
  `implement`, nunca sobre um diff ou PR qualquer.
- **Imagem:** não há entrada de imagem (nenhum `image_url` em `src/`); tarefa de interface com
  screenshot não chega ao modelo.
- **Feedback por edição:** os portões rodam por fase, não depois de cada edição; o hook de
  diagnóstico só conhece o biome (`src/hooks/diagnostics.ts`).
- **Hooks:** seis eventos e só módulos TS (`src/hooks/registry.ts`); sem hook de shell ou HTTP,
  sem evento de sessão, compactação ou subagente.
- **Checkpoints:** o revert é do run inteiro (`src/kernel/snapshot.ts`, Q25).
- **Retomada:** `hx resume` recomeça a fase sem dizer ao modelo qual chamada foi interrompida.
- **MCP:** o hx é servidor MCP (ADR-0025) e cliente só do ai-memory; não consome ferramentas
  de servidores MCP de terceiros.

## 2. Decisões

- **D1 — GitHub pelo `gh`.** Toda operação de GitHub passa pelo CLI `gh` (já autenticado na
  máquina), por um módulo injetável (`src/github/`), sem dependência nova. Testes usam um `gh`
  falso; nenhum teste cria PR, issue ou comentário real.
- **D2 — PR é opt-in e só depois dos portões.** `hx run … --pr` (e `hx pr <runId>`) empurra a
  branch do run e abre PR rascunho com o relatório (critérios e evidência) no corpo. Sem portões
  verdes não há PR. Nunca empurra para `main`/`master`.
  Guia de uso: [Entregar pelo GitHub com o hx](../concepts/entregar-pelo-github-com-o-hx.md).
- **D3 — Issue como tarefa.** `hx run --issue <n>` lê título, corpo e rótulos da issue e monta
  a tarefa no formato TAREFA; o PR resultante referencia a issue (`Closes #n` só com `--close`).
- **D4 — Laço de CI.** `hx fix-ci [--pr <n> | --branch <b>]` lê o log do último run falho
  (`gh run view --log-failed`), roda o workflow `implement` com esse log como contexto e empurra
  a correção na mesma branch; para depois de N tentativas (padrão 2).
- **D5 — Revisão avulsa.** `hx review [--pr <n> | --diff <base>..<head>]` roda o perfil
  `reviewer` sobre o diff e imprime o veredito; com `--comment`, publica como comentário de
  revisão no PR.
- **D6 — GitHub Action.** `action.yml` na raiz (composite) instala o executável da release e
  roda `hx run --headless` (ou `review`/`fix-ci`) com entradas declaradas; segredos só por
  `secrets.*`. Exemplo completo em [Usar o hx no GitHub Actions](../concepts/usar-o-hx-no-github-actions.md).
- **D7 — Imagem.** `hx run --image <arquivo>` (repetível) e `images` no `hx_start` anexam PNG,
  JPEG, WebP ou GIF como partes `image_url` (data URL base64) na primeira mensagem, no dialeto
  OpenAI; teto de tamanho por imagem; o payload gravado guarda hash e tamanho, não a imagem.
- **D8 — Feedback por edição.** `[validation] on_edit = ["<cmd>", …]` roda comandos rápidos
  depois de cada `write_file`/`edit_file` bem-sucedido e anexa a saída (truncada) ao resultado
  da ferramenta; padrão vazio; o `hx init` sugere o typecheck da pilha.
- **D9 — Hooks declarativos.** `[[hooks]] event = "<evento>"` com `command = "…"` (shell, JSON
  do evento no stdin) ou `url = "…"` (POST JSON), mais `timeout_s`. Eventos novos:
  `session_start`, `session_end`, `pre_compact`, `post_compact`, `subagent_start`,
  `subagent_stop`, `run_end`. Hook de shell roda pelas operações do run (jail quando houver);
  falha de hook vira evento e nunca derruba o run.
- **D10 — Checkpoints por fase.** O snapshot sombra (Q25) ganha um ref por fase concluída
  (`refs/hx/cp/<n>-<fase>`); `hx checkpoints <runId>` lista; `hx run --revert <runId> --to <n>`
  volta a ele com as mesmas proteções do revert atual.
- **D11 — Retomada que avisa.** Ao retomar, a primeira mensagem inclui um bloco `<handoff>` com
  a última chamada de ferramenta que não recebeu resultado (nome, argumentos resumidos) e a
  instrução de verificar o efeito antes de repetir.
- **D12 — Cliente MCP genérico.** `[[mcp.servers]] name, command, args, env` (stdio) ou `url`
  (HTTP); as ferramentas viram `mcp__<servidor>__<ferramenta>` e só chegam a perfis que as
  listam em `tools` (ou `mcp__<servidor>__*`). O servidor roda fora do jail, como o ai-memory;
  todo resultado vem marcado como não confiável (`<untrusted_tool_output>`).

## 3. Critérios de aceite

| # | Critério | Como se verifica |
|---|---|---|
| G1 | `hx run --pr` com portões verdes empurra a branch do run e abre PR rascunho com o relatório; com portão vermelho, sem worktree/branch dedicada ou em `main`, recusa sem tocar o remoto | testes em `test/github/` com `gh` e git falsos |
| G2 | `hx pr <runId>` abre o PR de um run já concluído | teste com `gh` falso |
| G3 | `hx run --issue 12` monta a tarefa TAREFA a partir da issue e o PR cita `#12` | teste com `gh` falso |
| G4 | `hx fix-ci --pr 7` lê o log falho, roda a correção e empurra; para após N tentativas | teste com `gh` falso e LLM falso |
| G5 | `hx review --diff a..b` imprime `APPROVED`/`REJECTED` do perfil `reviewer`; `--pr 7 --comment` publica o comentário pelo `gh` | testes com LLM e `gh` falsos |
| G6 | `action.yml` válido, com entradas `task`, `mode` (run/review/fix-ci), `version`; um workflow de exemplo em `docs/` | teste que analisa o YAML; inspeção |
| I1 | `hx run --image tela.png` envia uma parte `image_url` (data URL) na primeira mensagem; formato ou tamanho inválido recusa antes de chamar o modelo; o payload gravado guarda hash e tamanho | teste em `test/kernel/` com servidor falso capturando o corpo |
| I2 | `hx_start` aceita `images` (caminhos) | teste em `test/mcp/` |
| E1 | Com `[validation] on_edit`, cada `write_file`/`edit_file` bem-sucedido anexa a saída do comando ao resultado; comando falho não derruba a ferramenta | teste em `test/tools/` |
| H1 | `[[hooks]]` de shell recebe o JSON do evento no stdin; de `url` recebe POST; falha e timeout viram evento `hook_failed` | testes em `test/hooks/` com servidor HTTP local |
| H2 | Os eventos novos (`session_start/end`, `pre/post_compact`, `subagent_start/stop`, `run_end`) disparam hooks | testes em `test/hooks/` |
| C1 | Cada fase concluída grava um checkpoint; `hx checkpoints <runId>` lista; `--revert <runId> --to <n>` volta só ao que mudou depois dele | testes em `test/kernel/snapshot*.test.ts` |
| R1 | `hx resume` de um run interrompido no meio de uma ferramenta injeta o aviso com a chamada sem resultado | teste em `test/orchestrator/` |
| M1 | Um servidor MCP stdio declarado expõe suas ferramentas como `mcp__srv__x` só a perfis que as listam; chamada devolve o resultado marcado como não confiável; servidor que não sobe vira aviso, não quebra o run | testes em `test/mcp/` com servidor MCP falso em processo filho |
| T1 | `bun run check` verde; skill `hx` e `hx doctor` mostram os comandos e chaves novos | `bun run check`; inspeção |

## 4. Fora de escopo

- Criar PR, issue ou comentário reais nos testes ou na validação desta spec.
- Integração com Linear/Jira (gatilho: um operador pedir).
- Checkpoint por turno do modelo (só por fase); gatilho: revert por fase insuficiente num caso real.
- Navegador / computer use.

## 5. Riscos e perguntas abertas

**Execução em paralelo (decisão do operador, 2026-10-06).** Seis frentes, cada uma num worktree
a partir do mesmo commit, com dono por arquivo; o controlador mescla e roda `bun run check` depois
de cada merge. **F1** G1–G4 (`src/github/`, comandos `pr`, `--issue`, `fix-ci`); **F2** G5, G6
(`hx review`, `action.yml`); **F3** I1, I2 (imagem); **F4** E1, H1, H2 (feedback por edição e
hooks); **F5** C1, R1 (checkpoints e retomada); **F6** M1 (cliente MCP).

- `gh` ausente ou não autenticado: os comandos de GitHub falham com a dica, nunca em silêncio.
- Hooks de shell e servidores MCP executam código do projeto: valem a política de permissões e o
  jail do run (hooks) e o mesmo regime do ai-memory (MCP, fora do jail, declarado no config
  versionado).

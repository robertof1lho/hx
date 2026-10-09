# ADR-0039: Observatório vive no repositório do hx; pausar, continuar e apagar runs

- **Status:** proposta
- **Data:** 2026-10-09
- **Relacionados:** ADR-0025 (MCP como plano de controle), ADR-0019 (wiki); SPEC-0013 Q48 (recursos), Q51 (parede e ociosidade), Q56 (controle assíncrono)

## Contexto
O observatório (painel TUI dos runs, VMs e CLIProxy) era um repositório à parte que lia o disco
dos runs do hx e o registro central `$HX_HOME/runs/index.jsonl`. Ele entrou no hx em
`observatorio/` por `git subtree`, com o histórico. Com os dois no mesmo repositório, o operador
quer abrir o observatório pelo próprio hx e agir sobre um run de qualquer um dos dois: pausar um
run que gasta à toa e continuar depois, ou apagar um run descartado. O hx só sabia interromper
(`hx_interrupt`, SIGINT); um run interrompido termina e só volta por `hx resume`, em outro run.

## Decisão
O observatório é uma parte do repositório do hx, com regras e portões próprios, e o hx ganha
pausar, continuar e apagar runs no núcleo; o observatório só chama o CLI do hx.

- **Lugar e portões.** `observatorio/` mantém `package.json`, `tsconfig.json`, testes e o
  `AGENTS.md` próprios. `bun run check` na raiz roda `check:observatorio` (`bun test` e
  `bun run typecheck` em `observatorio/`). O `go test ./...` da TUI (`observatorio/tui/`) fica
  fora do `check`, porque exige o toolchain Go; roda com `bun run tui:test` dentro de
  `observatorio/`. Sem `[hx] root`, a raiz do hx do observatório é a pasta pai de
  `observatorio/`, resolvida pela localização do módulo.
- **`hx observatorio`.** Do checkout, roda `bun run tui` em `observatorio/` (compila a TUI Go,
  que sobe a API `bun src/server.ts` e a encerra ao sair). No binário compilado a pasta não
  existe: o comando explica como rodar a partir do repositório e sai com 2.
- **Pausar (`hx pause <runId>`, MCP `hx_pause`).** Congela o processo do run e tudo o que ele
  lançou. Com scope próprio (`hx-run-<pid>-*.scope`, Q48), usa o freezer do cgroup v2
  (`systemctl --user freeze`; se o systemd recusar, `cgroup.freeze`). Sem scope próprio (cgroup
  desligado, run filho que divide o scope do pai), SIGSTOP no grupo do run, se ele o lidera, e na
  árvore de processos dele; um grupo alheio (terminal, run pai) nunca recebe sinal. O run grava
  `process.json` (pid, `starttime` do `/proc`, scope) no primeiro evento, para quem pausa de fora
  achar o processo e não sinalizar um pid reciclado; só os runs governados (`hx run`, `resume`,
  `onboard`) gravam, nunca o servidor MCP nem a TUI.
- **Eventos e estado.** Quem pausa grava `run_paused`/`run_continued` no `events.jsonl` (o run
  congelado não escreve) e o estado em `<runDir>/pause.json` (`paused`, `since`, método, alvo e os
  intervalos já fechados). O `EventLog` do run percebe linhas acrescentadas por fora e continua a
  numeração depois delas. `hx_status` mostra `paused`; `hx_inspect` traz `paused` e `pausedS`; o
  `spend` do report ganha `pausedS` quando o run foi pausado.
- **Limites sem a pausa.** `hx continue` fecha o intervalo no `pause.json` antes de descongelar.
  O run lê esse arquivo (relógio de pausa com cache por mtime, `src/kernel/pause.ts`): o
  `Spend.elapsedSeconds` (base do `maxWallSeconds` e do prazo de cada iteração do loop) e o relógio
  do watchdog ocioso descontam o tempo pausado, e o prazo herdado por um filho anda junto.
- **LLM em voo.** Uma chamada que estava no ar quando o run congelou pode estourar o timeout ao
  continuar; o cliente repete uma vez (antes da resposta, como já fazia na falha de conexão; no
  meio do streaming, agora também).
- **Apagar (`hx runs rm <runId> [--force]`, MCP `hx_delete_run`).** Remove só
  `<projeto>/.ai/runs/<id>/` (com o repositório do snapshot), conferindo que o caminho é mesmo
  `.ai/runs/<id>` e não um link simbólico, e acrescenta uma linha `deleted` ao registro central
  (append-only); `readRunIndex` e o observatório pulam o run apagado. Run rodando ou pausado é
  recusado; `--force` o interrompe antes (continua se pausado, SIGINT, segundo SIGINT, SIGKILL na
  árvore). O formato `hx runs rm` segue o padrão substantivo + subcomando de `hx memory prune` e
  `hx wiki new`, e espelha `hx_runs` no MCP.
- **Observatório.** A API ganha `POST /api/projects/<p>/runs/<id>/pause`, `…/continue` e
  `DELETE /api/projects/<p>/runs/<id>[?force=1]`, que chamam o CLI do hx da raiz configurada com
  argv explícito (nunca shell) e devolvem `{ ok, message }` (200, 409 na recusa). Como a API agora
  muda estado, ela escuta só em `127.0.0.1` e as ações exigem o cabeçalho `x-observatorio-acao: 1`
  (um site aberto no navegador não consegue mandar um POST simples para a porta local). A TUI usa `p`
  (pausar/continuar) e `d` (apagar, com confirmação `y/N`, padrão não) na lista de runs e no
  detalhe; o congelamento da atualização da tela passou para o espaço. Run pausado aparece com o
  selo `‖ pausado` e não vira `run_parado` nem `run_abandonado`.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Manter o observatório em repositório separado | Duas versões do contrato dos runs (eventos, índice, pause.json) mudando em compassos diferentes; o hx não teria como abrir o observatório. |
| Rodar `go test` no `bun run check` | Exige o toolchain Go em toda máquina e agente que roda o check do hx; a TUI muda pouco e tem `bun run tui:test`. |
| Pausar só por SIGSTOP | Não alcança filhos que abriram grupo próprio (runners, comandos com timeout) sem andar a árvore; o freezer do cgroup congela o scope inteiro de uma vez e é o caminho do systemd. |
| O run descontar a pausa medindo saltos do relógio | Não distingue pausa de suspensão da máquina nem de um passo lento; o `pause.json` é a fonte única e é o mesmo que os leitores de status usam. |
| Reescrever o índice central para tirar o run apagado | Quebra o append-only (escrita concorrente de outros runs); uma linha `deleted` basta. |
| O observatório importar os módulos do hx | Acopla os dois `tsconfig`/testes; o CLI é o contrato estável e já resolve a pasta do run. |

## Consequências
O operador abre o observatório com `hx observatorio` e pausa, continua ou apaga um run pelo CLI,
pelo MCP ou pela TUI, com as mesmas regras. Uma mudança no observatório quebra o `bun run check`
do hx. Pausa longa pode fazer o proxy fechar conexões e timeouts de ferramentas calculados antes da
pausa (comando com prazo absoluto, runner externo) podem vencer logo ao continuar: viram observação
de erro para o modelo, não fim do run. No Windows não há pausa. Revisar se o hx ganhar outro
backend de recursos que não o systemd, ou se a TUI do observatório sair do repositório.

## Adendo (2026-10-09): remover projetos do observatório
O operador quer tirar do observatório um projeto que não acompanha mais, em dois níveis: esquecer
(os runs ficam no disco) ou esquecer e apagar os runs. O código do projeto nunca é tocado.

- **`hx projects rm <raiz> [--runs] [--force]`, MCP `hx_forget_project`.** Recebe caminho, não
  nome (nomes colidem); o substantivo segue `hx runs rm`. Esquecer acrescenta
  `{"event":"project_forgotten","projectRoot":…,"at":…}` ao registro central e põe a raiz em
  `$HX_HOME/observatorio/ocultos.json`. `readRunIndex` e a descoberta do observatório escondem o
  projeto e o que está dentro dele (worktrees em `.claude/worktrees/`); um `start` mais novo de
  dentro dele o traz de volta. Quem só localiza a pasta de um run (`hx runs rm`, sessão do Claude
  Code) ainda o acha (`includeForgotten`).
- **`--runs`.** Antes de esquecer, apaga cada `.ai/runs/<id>` do projeto e dos worktrees git dele
  (e os do registro sob a raiz) por `deleteRun`, com as mesmas travas: só pasta de run de verdade,
  run vivo ou pausado recusado sem `--force`. Havendo recusa, nada é esquecido e o comando sai com 1,
  dizendo quantos runs apagou e quantos recusou.
- **Configurados.** Um projeto do `observatorio.toml` não some pelo registro (não depende de runs):
  a lista de ocultos vale para ele até `hx projects show <raiz>`, que também desfaz o esquecimento
  no registro (`project_shown`). Para um descoberto, a lista vale até um run mais novo.
- **API e TUI.** `DELETE /api/projects/<nome>[?runs=1&force=1]`, `POST /api/projects/<nome>/show` e
  `GET /api/projects?hidden=1`; as ações exigem o mesmo cabeçalho e respondem `{ ok, message }`
  (200, 409 na recusa, 400 no uso). Na lista de projetos da TUI, `d` esquece, `D` esquece e apaga os
  runs (com runs vivos, uma segunda confirmação antes de mandar `force=1`) e `H` lista os ocultos,
  onde Enter mostra de novo. Toda pergunta tem padrão não.

## Adendo (2026-10-09): pausa cooperativa para runs em processo hospedeiro
`hx pause` só sabia congelar o processo do run, o que exige um processo que seja só do run. Há dois
tipos de run que não têm isso, e a investigação mostrou onde cada um mora:

- **`hx_start` (MCP) é destacado.** O servidor lança `hx run --run-id <id>` como processo próprio
  (sessão nova), governado como qualquer `hx run`: ele mesmo grava o `process.json` (pid,
  `starttime`, scope systemd). Pausar, continuar e apagar já funcionavam pelo caminho de sempre;
  um teste com processo real e o Orchestrator real (`test/mcp/governed-run.test.ts`) fixa isso.
- **Os `hx__<workflow>` síncronos do MCP e a sessão interativa (TUI) rodam dentro do processo
  hospedeiro** (servidor MCP ou `hx`), que também hospeda outros runs, o terminal e o transporte.
  Congelá-lo congelaria tudo isso, então não se congela e não se manda SIGINT ao pid dele.

Decisão: o Orchestrator sem guard de recursos (o que não é `hx run`/`resume`/`onboard`) grava o
`process.json` com `cooperative: true` (pid do hospedeiro) e liga um `PauseGate`
(`src/kernel/pause-gate.ts`) no `Spend`, o ponto de contabilidade de limites que o laço já consulta.

- **Pausa.** `hx pause` escreve `paused` com `method: "cooperative"` no `pause.json` (rename
  atômico) e volta na hora. O laço do agente chama `spend.checkpoint()` no início de cada
  iteração e antes de cada ferramenta; pausado, ele grava `run_paused` e `run_pause_ack` (com o
  `since` do pedido) e espera sem chamar o modelo nem gastar orçamento. `hx continue` fecha o
  intervalo; o run sai da espera e grava `run_continued`. Quem escreve os eventos é o próprio run
  (não está congelado), nunca o `hx pause`.
- **O que não para.** Uma chamada de modelo ou um comando já em voo termina antes; a pausa vale na
  próxima fronteira. Trabalho fora do laço do agente (portões, setup, snapshot) também termina.
- **Estado.** Até o `run_pause_ack`, `hx_status` devolve `state: running` com `pausing: true`
  ("pausando…"); depois, `paused`. O intervalo pausado conta desde o pedido, então os limites de
  parede e ociosidade (que já descontam o `pause.json`) o excluem inteiro.
- **Parar e apagar.** SIGINT no pid de um run cooperativo mataria o hospedeiro, então
  `hx_interrupt` e `hx runs rm --force` escrevem `interrupt.json`; o run o vê na fronteira (ou em
  até 300 ms, por um vigia, durante uma chamada longa), aborta pelo caminho do Ctrl+C
  (`halted_user`) e só então a pasta é apagada. Sem `--force`, run cooperativo vivo (rodando,
  pausando ou pausado) é recusado como qualquer outro. Numa sessão interativa o fim é "nenhum turno
  em curso" depois do `run_interrupted`.
- **Fim do run.** O hospedeiro segue vivo depois do fim de um run cooperativo; por isso, para ele,
  o evento de fim vale mais que o pid vivo (`finished` e `alive: false`).

Revisar se um hospedeiro passar a rodar trabalho longo fora do laço do agente (então a fronteira
precisa de novos pontos de checagem).

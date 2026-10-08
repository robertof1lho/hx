# ADR-0036: Onboarding guiado com hx onboard

- **Status:** proposta
- **Data:** 2026-10-08
- **Relacionados:** ADR-0019 (wiki), ADR-0020 (workflow `spec`), ADR-0026 (piso embutido), ADR-0035 (harness grava o ADR proposto)

## Contexto

Depois do `hx init` a pessoa recebia só uma lista estática ("complete os TODO de AGENTS.md…",
`src/cli-commands/init.ts`). Num projeto em andamento, alguém precisava ler o código e preencher
AGENTS.md à mão; num diretório vazio, não havia caminho do "quero construir X" até a primeira
tarefa. O operador também não sabia o que era `[[validation.gates]]` nem como editar o
`.hx/config.toml`, e precisava digitar `hx init`, depois `hx onboard`, depois `hx run`. Os runs do
hx são autônomos e sem aprovação humana, mas o onboarding depende das respostas da pessoa. A
sessão interativa (`src/orchestrator/interactive.ts`) é o loop do `manager` para a TUI, sem
etapas, portões de completude nem saída estruturada; não serve para uma entrevista curta seguida
de escrita verificada.

## Decisão

Um comando `hx onboard [--mode existing|new] [--answers <arquivo>] [--gates]`
(`src/cli-commands/onboard.ts`) que detecta o modo, conduz a entrevista no terminal, configura o
projeto sozinho e encadeia runs comuns. Toda mensagem à pessoa é pt-BR simples; um termo técnico
só aparece explicado na mesma frase ("portões (comandos que o hx roda para conferir o trabalho,
como os testes)").

- **Detecção.** "Existente" quando há arquivo fora dos do hx (`.hx/`, `.ai/`, `docs/`, AGENTS.md,
  CLAUDE.md, `experiments/`, dotfiles; README/LICENSE não contam) ou commit que tocou um caminho
  fora deles. O modo detectado é impresso com a evidência; `--mode` sobrepõe.
- **Entrevista na CLI, entre runs.** O agente devolve as perguntas (com uma sugestão cada) no JSON
  do `output_schema`; a CLI as mostra, lê as respostas do terminal (uma linha cada, vazio = a
  sugestão) ou de `--answers` (`src/cli-commands/asker.ts`: JSON `{description, answers,
  confirm}`, array JSON ou uma por linha) e as passa ao run seguinte no texto da tarefa. Nenhuma
  ferramenta nova no kernel: cada etapa é um run com trace, orçamento, `hx resume` e
  `hx run --revert`.
- **Perfil `onboarder`** (`.ai/agents/onboarder.md`) e workflow `onboard`
  (`src/workflows/onboard.ts`), com a etapa na entrada (`stage`, via `Orchestrator.run(…, {input})`):
  `survey` escreve AGENTS.md e `docs/concepts/estado-atual-do-projeto.md` e lista os comandos de
  verificação; `questions` só pergunta; `foundation` escreve a SPEC de visão e AGENTS.md e devolve
  os ADRs de pilha, os comandos de verificação e a tarefa do esqueleto no JSON. A escrita é
  confinada por fase (`confineWrites`); `docs/adr/` e `.hx/` seguem protegidos, então o harness
  grava os ADRs (`writeProposedAdr`, sempre `proposta`). Um CHECK por código (AGENTS.md sem TODO,
  página, SPEC completa, cabeçalhos TAREFA, lint da wiki) devolve as pendências ao onboarder até o
  teto de correções.
- **Portões configurados pelo harness, nunca só propostos** (`src/cli-commands/onboard-setup.ts`).
  Candidatos = a pilha detectada (`detectStack`) + os comandos do onboarder. Um piso
  determinístico só aceita comando de ferramenta de verificação conhecida (1ª palavra), numa linha,
  sem encadear nem redirecionar. O harness roda cada um uma vez pelo backend do projeto (jail quando
  configurado): saída 0 ou falha de teste de verdade entra como `[[validation.gates]]`; comando
  ausente (127, "command not found", "missing script"…) fica de fora. Nada rodável e nenhum portão:
  `[validation] allow_no_gates = true`. A edição do TOML é cirúrgica (uma linha ou blocos no fim,
  conferida com `Bun.TOML.parse`); o resto do arquivo fica como estava. No projeto novo os
  candidatos ficam em `.ai/onboard/gates.json` e entram depois do esqueleto (no mesmo processo, ou
  com `hx onboard --gates`).
- **Modelo.** Antes do primeiro run, uma chamada mínima (1 token) ao `[models] main`. Sem cota,
  modelo inexistente ou recusado: o harness procura no `/models` do serviço um que responda e
  oferece a troca numa pergunta; sim grava `[models] main` no `.hx/config.toml`. Chave recusada ou
  serviço fora do ar param com a indicação de `hx doctor`. `HX_NO_PREFLIGHT=1` pula a checagem.
- **Projeto existente:** survey → portões → entrevista (3 a 7 perguntas) → workflow `spec` com o
  curador, que transforma as respostas numa SPEC `proposta` com o restante como backlog → primeira
  tarefa (`.ai/onboard/first-task.md`, TAREFA com as linhas de critério da SPEC).
- **Projeto novo:** descrição → questions (até 8) → entrevista → foundation (skill
  `projeto-do-zero`) → o esqueleto é a primeira tarefa.
- **Cadeia guiada** (`src/cli-commands/guided.ts`). `hx init` termina perguntando (num terminal)
  "Quer que eu entenda o projeto e configure tudo agora? [S/n]"; sim roda o onboarding no mesmo
  processo. Sem terminal, `--yes` segue e o resto imprime o próximo comando; `--no-onboard` nunca
  segue. `hx` sem argumentos numa pasta sem hx oferece init + onboarding; numa pasta com hx abre a
  TUI como antes. O fim do onboarding mostra a primeira tarefa numa linha e pergunta "Começo agora?
  [S/n]": sim começa o run (fluxo simples `implement`, com `--spec` no projeto existente; o gerente
  `--agentic` quando a tarefa tem 6 critérios ou mais), não imprime o comando exato.
- **Arquivo de respostas e confirmações.** `--answers` responde também as confirmações
  (`confirm.onboard`, `confirm.model`, `confirm.start`, `confirm.setup`). Confirmação ausente do
  arquivo vale "não": um script nunca começa um run pago por acaso. No terminal, Enter vazio é
  "sim".

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Ferramenta `ask_user` no loop do agente | quebra a premissa de run autônomo, trava `hx_start`/MCP e o resume no meio de uma chamada; a entrevista entre runs dá o mesmo resultado sem tocar o kernel |
| Reusar a sessão interativa do `manager` (TUI) | sem etapas nem verificação de completude; não roda sem TTY nem com `--answers` |
| Reusar `curator` ou `researcher` como onboarder | o curador escreve só `docs/` e não roda testes; o researcher é só leitura com rede. O onboarder precisa de AGENTS.md, `run_command` de inspeção e saída JSON |
| Deixar o modelo gravar os portões, ou só propô-los no relatório | o modelo não edita `.hx/` (protegido) e um portão que não roda reprova todo run; a pessoa não sabe editar o TOML. O harness roda e grava |
| Rodar o primeiro run sem perguntar | os ADRs de pilha ainda são proposta e o run escreve código e gasta; a pergunta custa uma tecla |

## Consequências

Fica fácil: do `hx` (ou `hx init`) até o primeiro run com AGENTS.md preenchido, página de estado
atual, plano, portões e modelo funcionando, sem editar config à mão. O onboarding é testável sem
TTY (`--answers`) e com LLM e executor de comandos falsos. Fica mais difícil: o modo existente
exige git (o workflow `spec` confere o escopo por ele); cada etapa é um run, então um onboarding
custa dois runs além do primeiro; rodar os comandos candidatos leva o tempo da suíte de testes.
Revisar se a pessoa precisar de mais de uma rodada de perguntas, se a detecção errar em monorepos
com só documentação, ou quando o probe de modelo do `hx doctor` existir (o onboarding passa a
reusá-lo).

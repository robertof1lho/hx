# ADR-0024: Modo de permissão auto: agentes decidem dentro do jail e de um piso determinístico

- **Status:** aceito
- **Data:** 2026-10-05
- **Relacionados:** ADR-0006, ADR-0008, ADR-0009, ADR-0016, SPEC-0013 (Q55)

## Contexto
Pedido do operador (2026-10-05): "Ajuste para os projetos poderem rodar com automode, tem
como fazer isso, fazendo com que comandos destrutivos precisem de permissão." O primeiro
desenho pausava a chamada destrutiva e esperava um "sim" do operador por arquivo (`hx
approve`, inclusive via `ssh` quando o hx roda numa VM). Na revisão, o operador decidiu:
"Eu não quero ter que aprovar permissões, apenas um automode está bom para mim, os agentes
mais inteligentes deveriam ter a liberdade de rodar os comandos necessários ou autorizar os
comandos necessários para completar tarefas."

Até aqui havia duas posições: `strict` — allowlist do `run_command` (SPEC-0013 Q04) e hooks
que negam (`security_monitor`, `protected_paths`, ADR-0008) — ou `--yolo --unsafe-yolo`, que
desliga a allowlist (Q28). Comando fora da allowlist voltava `BLOCKED: … Ask the human to
authorize it.`, um beco sem saída. E a SPEC-0013 listava como não objetivo "classificador LLM
como única barreira de aprovação".

## Decisão
**`[permissions] mode = "strict" | "auto"`** (padrão `strict`, igual a antes) e, por run,
`hx run|resume --permission-mode auto`. No `auto` nenhum humano aprova nada durante o run:
**a barreira é o ai-jail (sem rede, escrita confinada) mais um piso determinístico; dentro
dela, o agente decide.** Isso substitui, para este modo, o não objetivo "classificador LLM
como única barreira": não há classificador LLM — o piso e as classes são código
(`src/permissions/policy.ts`), e o julgamento do modelo só atua dentro deles.

Cada chamada é classificada, nesta ordem:

1. **Piso — ninguém passa, nem o gerente, nem com autorização:** escrever ou apagar fora da
   raiz do projeto (comando que não é só-leitura com caminho absoluto/`..`/`~` fora dela;
   `write_file`/`edit_file` fora dela); ler ou escrever `.env*`, arquivos `*credentials*`,
   `~/.ssh` e a config do CLIProxy; `sudo`/`doas`/`su`/`runuser`/`pkexec`; disco e sistema
   (`mkfs*`, `dd of=`, `fdisk`, `parted`, `wipefs`, `shutdown`, `reboot`, `poweroff`, `halt`,
   `systemctl reboot|poweroff|halt`); `git push --force`/`-f`/`+refspec` e push para
   `main`/`master`. Vale através de wrappers (`env`, `timeout`…) e de `bash -c "<script>"`;
   comando que o parser não lê (redirecionamento, `$(`) é varrido pedaço a pedaço.
2. **Destrutivo — só com autoridade ou autorização:** as famílias do Q32 (rm -r/-f,
   kill/pkill/killall, find -delete/-exec), `git push`, `git reset --hard`, `git clean` (exceto
   `-n`), `git checkout`/`git restore` sobre muitos arquivos, `chmod/chown/chgrp -R`, escrita em
   caminho protegido (`config.toml`, `docs/adr/**`, `.git`, `.ai/hooks`, `.ai/*.toml`), comando
   que o parser não lê e qualquer `ask` de hook.
3. **Allowlisted** → roda, como no strict.
4. **O resto** → roda direto.

**Autoridade.** Perfil com `authority: true` no frontmatter (hoje só o `manager`) roda o
destrutivo direto e, no `auto`, recebe a ferramenta `authorize` — injetada pelo
orquestrador, não declarada em `tools:`, porque só existe nesse modo.

**Autorização do gerente (ferramenta, não juízo síncrono).** O filho sem autoridade recebe
`BLOCKED: needs authorization from the manager: <motivo>` e relata o comando exato no
relatório final. O gerente decide e chama `authorize(agent, pattern, reason)`; a próxima
delegação àquele agente (ou a qualquer um, com `*`) passa. `pattern` são os tokens exatos da
parte destrutiva (`rm -rf build`; um `*` final libera o resto: `git push origin *`) ou
`path:<glob>` para caminho protegido. Padrão que cai no piso é recusado. Vale até o fim do run.

**Sem gerente** (workflow `implement`/`spec`, workers): o destrutivo de agente sem autoridade
fica BLOCKED com a explicação; o benigno roda. Workers (ADR-0016) usam a mesma política, sem
gerente: a capacidade de caminhos do jail deles continua valendo.

**Auditoria.** `auto_command` {agent, tool, command|path, classification, authorizedBy}
para todo comando fora da allowlist que roda (`authorizedBy` = `auto`, `authority` ou
`manager:g<n>`); `auto_blocked` {…, reason, floor} para toda recusa; `authorization_granted`
para cada autorização, que também vai a `.ai/runs/<runId>/authorizations.jsonl`.
`hx authorizations [--run <id>] [--json]` lista, só leitura. O observatório lê os eventos
(integração no repositório dele).

**Fora do jail** (`local`, `ssh`, `container`) o `auto` funciona, mas a barreira é só o piso:
o report grava `auto_without_jail` e o `hx doctor` avisa.

**Texto para o modelo** (inglês, `.ai/PROMPTING.md`): no `auto`, uma linha `permissions: auto
— …` no `<run_context>`, diferente para quem tem autoridade, filho com gerente e agente sem
gerente; o perfil `manager` aprende quando e quão estreito autorizar. No `strict`, o BLOCKED da
allowlist passa a dizer como o operador libera (modo auto ou `[tools].allow_commands`).

O limite de inatividade (Q51) não muda: nada espera humano.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Aprovação humana por arquivo (`hx approve`, polling, timeout) — o primeiro desenho | Rejeitada pelo operador: não quer aprovar nada; um run parado esperando alguém é o oposto de "automode" |
| Chamada síncrona ao modelo do gerente para julgar cada pedido do filho | Não determinística e cara por chamada; injetável pelo próprio conteúdo do pedido; difícil de auditar. A ferramenta deixa a decisão explícita no histórico do gerente e no log |
| Autorização por prefixo de tokens (como a allowlist) | `rm -rf build` cobriria `rm -rf build src`; para destrutivo, exato por padrão e `*` só quando o gerente quer |
| Todo agente livre no `auto` | O implementador trabalha com contexto estreito; o gerente vê o plano inteiro — é quem deve liberar o irreversível |
| `auto` só com backend `jail` | O operador usa VMs e ssh; com o aviso `auto_without_jail` a escolha fica visível sem bloquear |

## Consequências
- O run segue sem babá: o agente usa o que precisa no jail; o irreversível passa pelo gerente,
  e o que pode ferir fora do projeto não passa por ninguém.
- A segurança do `auto` é a do jail mais o piso; fora do jail, só o piso — e o piso olha
  tokens, não semântica: um script do projeto chamado por um comando benigno pode fazer o que
  quiser dentro do que o sistema permite (no jail, confinado à raiz e sem rede).
- O piso é conservador: comando com caminho de fora que não está na lista só-leitura é
  recusado; um argumento que só parece caminho (`grep /x/`, padrão `.env`) também.
- O gerente pode errar ao autorizar; o log (`authorization_granted`, `auto_command`) e
  `hx authorizations` deixam a trilha para revisão e para o snapshot/revert (Q25).
- `strict` continua o padrão; nada muda para quem não declara `mode = "auto"`.
- Gatilho para revisar: um destrutivo que passou sem autorização, um `auto_blocked floor` que
  bloqueou trabalho legítimo com frequência, ou autorizações largas demais nos runs reais.

## Emenda (2026-10-13): o laço de correção aprende com o BLOCKED e para sem progresso possível
Runs finance-plan `02bffc` e `0cf6b3` (auto, `implement`, sem gerente): a tarefa pedia mudar um
ADR; cada CORRECT tentou de novo as mesmas edições bloqueadas em `docs/adr/**` (`changed=0`) até
`halted_max_corrections`. A política não muda (o que é protegido, quem tem autoridade); muda o
que o workflow faz com o bloqueio (`src/workflows/authority.ts`):
- **Memória:** cada IMPLEMENT/CORRECT junta os `tool_call_blocked` (que agora trazem `target`,
  o caminho ou comando) de todos os agentes da fase, sem repetir (ferramenta, alvo, motivo
  curto), em `state.data` — o `hx resume` os mantém. O handoff do CORRECT ganha
  `## Already tried and blocked`: não repetir; ponto do revisor que só se cumpre por ali vai ao
  relatório.
- **Parada:** antes de outra rodada (e antes do escalonamento de modelo), o CORRECT_CHECK para
  com `halted_needs_authority` (classe `config`, não retomável) quando o último CORRECT esbarrou
  em algum bloqueio **e** (a) o diff não mudou na rodada, ou (b) todos os bloqueios dela já
  tinham aparecido numa rodada anterior. O report ganha `needsAuthority { targets, reason }`
  e o evento `correction_needs_authority`. Sem bloqueio, o laço segue como antes.
- **Aviso na partida:** no `auto`, num workflow do `main` sem `authority`, a tarefa que cita um
  caminho protegido emite `task_needs_authority { paths }` e o aviso vai ao report. Citar já
  conta (não há leitura de verbo); o run não é bloqueado.

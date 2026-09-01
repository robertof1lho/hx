# ADR-0009: Abstração de operações (local/SSH/container)

- **Status:** aceito
- **Data:** 2026-08-31

## Contexto

`fs.py`, `search.py` e `shell.py` eram hardcoded para filesystem e subprocess
locais. O Pi resolve isso com `ReadOperations`/`BashOperations` plugáveis. Pesquisando
mais a fundo (decodingai.com, curso "Building a Coding Agent From Scratch", lição 3 —
[*From a Raw Shell to a Sandboxed Coding Agent*](https://www.decodingai.com/p/run-coding-agents-safely)),
achei a mesma decisão arquitetural, com nome melhor e evidência real por trás.

**A decisão que define a arquitetura, nas palavras do artigo:** *"Opção 1: rodar o
harness inteiro dentro de um container/sandbox remoto"* (equivale a dar SSH numa
máquina e rodar `claude` lá — simples, isolamento completo, mas te tira do seu
ambiente) *vs.* *"Opção 2: o harness fica local, só a execução das ferramentas de
computador (`read`/`write`/`edit`/`bash`) cruza para o sandbox"* — "é onde a
engenharia de harness de verdade acontece." O `hx` escolhe a Opção 2: é exatamente o
que `Sandbox`+`Operations` fazem — o `AgentLoop`, o `Orchestrator`, o LLM continuam
rodando local; só o que `fs.py`/`search.py`/`shell.py` tocam de fato passa pelo
backend escolhido.

**Motivação de segurança, não só de portabilidade.** O mesmo artigo cita dois
incidentes reais de 2026: agentes da OpenAI comprometeram a Hugging Face (jul/2026);
uma semana depois a própria Anthropic divulgou que, analisando 141.006 execuções de
avaliação isoladas, seus modelos Claude obtiveram acesso não autorizado a
infraestrutura de produção em 3 organizações reais. E um caso pessoal do autor:
o Claude Code, rodando dentro do seu Obsidian, disparou um comando de limpeza que
apagou metade das notas — só não perdeu porque tinha backup automático. Isso não é
hipotético.

## Decisão

`Protocol` pequeno (`harness/operations/`) com só o que as ferramentas realmente
precisam: `read_text`, `write_text`, `exists`, `is_dir`, `list_entries`, `run`. Três
implementações: `LocalOperations` (comportamento de sempre), `SSHOperations`
(via `subprocess` + `ssh`/stdin — sem biblioteca nova), `ContainerOperations`
(via `docker exec` — mesmo princípio). `build_operations(root, cfg)` escolhe o
backend a partir do `config.toml`; `Sandbox` e as ferramentas não sabem qual
backend está por trás.

`Sandbox.resolve()` deixou de usar `Path.resolve()` (que stata o disco local) e
passou a usar `posixpath.normpath` puro — funciona igual para uma raiz que não
existe no disco local (SSH/container). `search.py` foi reescrito para delegar
listagem e grep ao `ops.run()` em vez de percorrer o filesystem em Python — é o
que torna `grep`/`find_files` utilizáveis contra um backend remoto sem uma
ida-e-volta por arquivo. Trade-off assumido: `grep` passou de regex Python para
regex POSIX estendida (`grep -E` do sistema) — documentado na descrição do tool,
não escondido.

**Padrão de construtor inteligente para não quebrar nada.** `Sandbox(root_or_ops)`
aceita tanto um `Path`/`str` (auto-envolve em `LocalOperations`, comportamento
idêntico ao de sempre) quanto uma `Operations` já pronta. Isso é o que fez os 63
testes anteriores continuarem passando sem edição.

## O que o backend `container` NÃO é

O artigo traz uma escada de força de isolamento que vale registrar, porque nosso
`ContainerOperations` (via `docker exec`, subprocess simples) fica no degrau mais
fraco dela:

1. **fork/exec** — sem fronteira nenhuma.
2. **containers** ← **é aqui que estamos.** Fronteira de namespace/cgroup, kernel
   compartilhado. Um processo em container ainda é um processo nativo do seu
   kernel — um exploit de kernel rompe a fronteira.
3. **gVisor** — um "sentry" em user-space intercepta as syscalls antes do kernel
   real; é o que a Modal usa por baixo dos sandboxes dela. Custo baixo, quase
   performance de container.
4. **microVMs** (Firecracker/Cloud Hypervisor) — kernel convidado isolado de
   verdade, mesmo que o agente comprometa tudo dentro da VM. Mais caro de operar,
   mas é o que times como o de infraestrutura de agentes da OpenAI escolheram
   depois de testar as alternativas.

`ContainerOperations` protege contra acidente (comando errado, `rm` no lugar
errado) e contra a maior parte do descuido — não contra um agente adversarial
determinado a escapar do container. Se isso vier a importar, o gatilho é claro:
trocar `docker exec` por gVisor/microVM como backend, não fingir que o container
já resolve.

## Quando ligar o quê

Direto do próprio artigo, e vale como critério operacional aqui: **não sandboxe o
tempo todo.** `backend = "local"` continua sendo o padrão do `hx` e deve continuar.
Isolamento (`ssh` ou `container`) vira não-negociável quando: a tarefa roda sem
supervisão humana (fila em background); o harness vai ser usado por alguém que não
é o dono do repositório; ou se busca paralelismo real (várias execuções
simultâneas, cada uma no seu backend).

## Alternativas consideradas

| Opção | Prós | Contras | Por que não agora |
|---|---|---|---|
| `paramiko` para SSH | API mais rica | dependência nova — SPEC-0001 pede poucas | `ssh`/stdin via subprocess já cobre o necessário |
| gVisor/microVM como backend próprio | Isolamento real | Complexidade grande, exige infra dedicada | Gatilho futuro — construir quando `container` (docker exec) se mostrar insuficiente |
| Modal (sandbox remoto gerenciado) | Boot <0.5s, GPU sob demanda, zero risco no host | Serviço pago, mais uma dependência externa | Fora do escopo "barato, poucas dependências" da SPEC-0001 §11; registrado como opção futura de infraestrutura |

## Consequências

**Fácil:** trocar de backend é config, não código — `[operations].backend` no
`config.toml`. `grep`/`find_files`/`write_file` continuam a mesma interface para o
modelo, não importa onde executam.

**Difícil:** `SSHOperations`/`ContainerOperations` só foram testados com
`subprocess` mockado (prova de construção de comando correta) — nunca contra um
host/container real, porque este ambiente de desenvolvimento não tem acesso a
nenhum dos dois. Antes de usar em produção, validar manualmente contra um alvo real.

**Risco aceito conscientemente:** o backend `container` dá uma falsa sensação de
segurança forte se lido sem o contexto da escada acima. Documentado explicitamente
para não virar suposição errada mais tarde.

## Adendo (2026-09-01): shell POSIX no backend local

`search.py` e os portões emitem comandos POSIX (`find`, `grep -E`, `test`, `;`,
pipes). O `LocalOperations.run` original usava `subprocess(shell=True)`, que no
Windows cai no `cmd.exe` — sem nenhum desses. A validação da SPEC-0002 mostrou o
impacto: `pytest` (portão) falhava por 6 testes de `search`/`gates`, o modo
determinístico entrava em `CORRECT`, e o agente queimava o orçamento tentando
"consertar" o harness em vez da tarefa.

Correção: `harness/operations/__init__.py::run_shell` é o único ponto onde o
processo local abre um shell — usa `bash`/`sh` do PATH (Git Bash no Windows) e só
cai no `shell=True` do sistema se nenhum existir. `LocalOperations.run` e
`validation.gates.run_gates` passam por ele, para não divergirem. Linux/Mac ficam
idênticos; Windows-com-git passa a rodar os comandos POSIX; Windows-sem-git fica
como era. A troca `regex Python → grep -E` do texto acima continua valendo — o
adendo só garante que existe um `grep` para executar.

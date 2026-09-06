# ADR-0014: Funcionalidades e subagentes rodam em worktree git dedicado

- **Status:** aceito
- **Data:** 2026-09-06

## Contexto
O desenvolvimento do `hx` já usa o fluxo `superpowers` (SDD — um subagente
implementador por tarefa, revisão entre tarefas, revisão de branch inteira ao
final). Esse fluxo pressupõe um workspace isolado: o `sdd-workspace` escreve
ledger e artefatos em `.superpowers/sdd/<plano>/`, e as tarefas commitam em
sequência numa branch de feature. Rodar isso direto no `main` mistura trabalho em
andamento com a branch estável, deixa o `main` sujo enquanto uma fase não fecha, e
torna qualquer descarte ("essa fase não vingou") um `git reset` arriscado em vez
de um `git worktree remove`.

Até aqui isso era hábito, não regra escrita — nenhum ADR, README ou CLAUDE.md
mencionava worktree. Sessões novas do Claude Code começam sem esse contexto.

## Decisão
Toda funcionalidade nova, port de fase (SPEC-000x) e execução de SDD acontece
num **worktree git dedicado**, criado a partir do `main` atualizado, numa branch
de feature nomeada (`ts-fase-N`, `wip/<assunto>`, etc.). O `main` só recebe
merge — nunca commits diretos de trabalho em andamento.

- O worktree é criado com o skill `superpowers:using-git-worktrees` (ou
  `git worktree add`) no início do trabalho, antes da primeira tarefa.
- Subagentes implementadores herdam o worktree do controlador; não criam os
  seus. O isolamento é de branch/working-tree, não de processo.
- Fecha-se com `superpowers:finishing-a-development-branch`: merge `--no-ff` no
  `main`, depois `git worktree remove` + `git branch -d`.
- **Exceções, sem worktree:** edição de um único arquivo de doc/config, hotfix de
  uma linha, ou quando o operador declara explicitamente "trabalhe no lugar"
  nesta sessão. A exceção é do operador, não do agente — na dúvida, cria o
  worktree.

## Alternativas consideradas
| Opção | Isolamento | Troca de contexto | Descarte | Custo |
|---|---|---|---|---|
| Commits direto no `main` | nenhum | zero | `git reset` arriscado | `main` sujo entre fases |
| Branch de feature no mesmo working-tree | de branch | `git checkout` (mexe nos arquivos) | `git branch -D` | stash/checkout a cada ida-e-volta |
| **Worktree dedicado** | de branch **e** de working-tree | `cd` para outra pasta | `git worktree remove` | um diretório a mais em disco |

## Consequências
**Fácil:** o `main` fica sempre limpo e testável; comparar a fase em andamento com
o `main` é abrir duas pastas; abandonar uma linha de trabalho é remover um
diretório; o fluxo SDD roda como foi desenhado.

**Difícil:** um passo de setup a mais no começo de cada tarefa; o operador precisa
saber em qual pasta está. Mitigado por o skill fazer o trabalho e por esta regra
estar no `CLAUDE.md` (lido toda sessão).

**Reversão:** voltar a "branch no mesmo working-tree" é só parar de rodar o
`git worktree add` — nada no código depende disto.

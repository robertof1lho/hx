# ADR-0005: Skills importadas de terceiros, e a distinção eager/lazy

- **Status:** aceito
- **Data:** 2026-08-30

## Contexto

O repositório `mattpocock/skills` (MIT, ~240k estrelas) oferece disciplinas de
engenharia como `SKILL.md` — mesmo formato de frontmatter (`name`/`description`) que
o nosso `skills/loader.py` já lê. Duas coisas não mapeiam direto:

1. Ele distingue skills **user-invoked** (comando que o humano digita, tipo
   orquestração de um fluxo inteiro) de **model-invoked** (disciplina reutilizável que
   o agente abre sozinho). Nosso harness é headless por padrão — não há humano
   digitando `/comando` durante um `hx run`. As skills user-invoked de lá (`grill-me`,
   `to-tickets`, `triage`, `wayfinder`) pressupõem interação de ida-e-volta com um
   humano ou um rastreador de issues (GitHub/Linear) que não temos.
2. A skill `code-review` de lá assume o tool nativo `Agent` do Claude Code para rodar
   duas sub-revisões em paralelo. Nosso `delegate` é sequencial e aponta para perfis
   nomeados em `.ai/agents/` — não existe "sub-agente genérico ad-hoc".
3. Nosso `reviewer` roda em `runtime: claude_agent` (ADR-0004) — ele NÃO tem acesso ao
   nosso tool `skill_open`, porque dentro de um `claude -p` as ferramentas são as do
   Claude Code, não as nossas. Uma skill nossa só chega lá se for **entregue via
   `--append-system-prompt`**, não catalogada para abertura sob demanda.

## Decisão

**Importar por reescrita, não por cópia.** Adaptamos cinco disciplinas para o nosso
vocabulário, tools e idioma, como arquivos novos em `.ai/skills/`: `tdd`,
`diagnostico-de-bugs`, `revisao-dois-eixos` (duas passadas sequenciais em vez de dois
sub-agentes paralelos — menos um componente, mesmo benefício de não deixar um eixo
mascarar o outro), `pesquisa-com-evidencias`, mais duas de apoio (`modelo-de-dominio`,
`modulos-profundos`) e o artefato `.ai/CONTEXT.md` que a primeira mantém.

**`eager_skills` no frontmatter do perfil** (novo campo) resolve o problema do
`reviewer`: o corpo da skill listada ali é concatenado ao `system_prompt` na
construção do perfil, ANTES de rodar, pelos dois runtimes igualmente
(`Orchestrator.with_eager_skills`). Uma skill eager custa tokens toda vez, então só
faz sentido para uma skill que o perfil vai quase sempre precisar:

| Perfil | Skill eager | Por quê eager e não lazy |
|---|---|---|
| `main` | `tdd` | usado na maioria das tarefas com comportamento verificável |
| `researcher` | `pesquisa-com-evidencias` | é a única disciplina que ele segue |
| `reviewer` | `revisao-dois-eixos` | **obrigatório** — `runtime=claude_agent` não tem `skill_open` |

`diagnostico-de-bugs` e `modulos-profundos` ficam **lazy** (catálogo, abertas via
`skill_open`): úteis, mas não em toda tarefa — pagar o custo só quando o `main` decidir
que precisa preserva a divulgação progressiva do ADR-0002.

## O que ficou de fora, e por quê (mapeado aos gatilhos da SPEC-0001 §7)

| Skill de origem | Por que não agora | Gatilho para reconsiderar |
|---|---|---|
| `triage`, `wayfinder`, `to-tickets` | dependem de rastreador de issues (GitHub/Linear) | quando integrarmos uma ferramenta de tracker |
| `grill-me`, `grill-with-docs`, `to-questionnaire` | interview humano-agente síncrono; nosso `main` roda headless | se abrirmos um modo interativo antes do `hx run` |
| `handoff` | já cobrimos com `state.json`/`NOTES.md`/`report.json` | se handoff entre execuções distintas virar necessidade real |
| `improve-codebase-architecture` | scan periódico pesado, produz HTML — mais componente que o MVP precisa | quando `hx check` não bastar para saúde arquitetural |
| `wizard`, `prototype` | geram artefato para humano executar/decidir interativamente, fora do loop determinístico | caso surja uma tarefa recorrente desse tipo |
| `writing-for-agents` | meta-skill sobre como escrever skills — útil para nós humanos escrevendo `.ai/`, não para o agente em runtime | referência de leitura ocasional, não integrada |

## Consequências

**Fácil:** trocar `eager_skills` para `lazy` (ou vice-versa) editando uma linha de
frontmatter — reversível sem tocar código. Adicionar a próxima skill adaptada é criar
uma pasta.

**Difícil:** skills eager não testadas com `hx doctor`/testes unitários que confiram o
texto esperado no prompt (feito para as três aqui — ver `tests/test_eager_skills.py`)
podem divergir silenciosamente do que o perfil realmente recebe.

**Cuidado de manutenção:** o conteúdo é nosso, não um espelho automático do upstream.
Se `mattpocock/skills` evoluir a disciplina, a atualização aqui é manual.

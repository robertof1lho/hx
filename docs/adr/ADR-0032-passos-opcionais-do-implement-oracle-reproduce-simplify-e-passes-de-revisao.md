# ADR-0032: Passos opcionais do implement: oracle, REPRODUCE, SIMPLIFY e passes de revisão

- **Status:** aceito
- **Data:** 2026-10-08
- **Relacionados:** ADR-0003 (orquestrador determinístico), ADR-0030 (juízes fora da família do
  implementador), ADR-0031 (revisão inconclusiva não aprova), SPEC-0013 (Q34 saída estruturada,
  Q36 fase PLAN confinada)

## Contexto

Cinco perfis novos chegaram em `.ai/agents/` com `output_schema` (`oracle`, `test-engineer`,
`simplifier`, `security-reviewer`, `silent-failure-hunter`), mas o workflow `implement` só
chamava `main` e `reviewer`: os perfis existiam apenas via `delegate`/`spawn_team`, à escolha do
modelo. O desenho (pesquisa `agentes/novos-papeis/CONSOLIDADO/DESENHO.md`) recomenda ligá-los ao
fluxo por regra de código, cada um num ponto fixo, e o custo de cada um (uma ou mais chamadas a
um modelo forte por run) pede que o operador escolha.

## Decisão

Quatro passos opcionais no `implement`, **todos desligados por padrão** e ligados em
`[workflow]` do `.hx/config.toml` (validado em `src/config/sections.ts`, chave desconhecida ou
tipo errado falha a carga; documentado comentado no template do `hx init`). O código decide
quando cada passo roda e o que o resultado significa; o modelo entrega só o JSON do schema.
Um passo que falha (erro de LLM, `BLOCKED:` de família, schema inválido, perfil ausente) vira
evento e o run segue sem ele; só `BudgetExceeded` continua parando o run.

1. **oracle** (`oracle_after_corrections = N`, 0 desliga, N ≤ `max_correction_loops`): no
   CORRECT_CHECK em que o laço chega a N (uma vez por rodada de escalada), o `oracle` recebe a
   tarefa e, no `<handoff>`, o motivo da correção (saída do portão ou notas do revisor), o diff e
   as notas do run. O JSON (`assessment`, `diagnosis`, `next_steps`, `verify_with`,
   `confidence`) entra como `## Advisor` no handoff do CORRECT seguinte. `blocker` com
   `confidence: high` encerra o run com o desfecho novo **`halted_advisor_blocker`** (classe
   `agent`). Eventos: `oracle_call`, `oracle_advice`, `oracle_blocker`, `oracle_failed`.
2. **REPRODUCE** (`reproduce = true`, `test_paths`): fase antes do IMPLEMENT (depois do PLAN
   com `--plan`). O `test-engineer` escreve só em `test_paths` (globs; `confineWrites` ganhou a
   variante por glob) e roda só os comandos do projeto sem git de escrita, sem encadear nem
   redirecionar. O orquestrador reexecuta cada comando relatado e mantém o teste só quando o
   comando é permitido, o arquivo está em `test_paths`, o relato diz `fails_on_assertion` e a
   saída é ≠ 0; os outros caem com nota. No VALIDATE, os comandos mantidos são portões extras
   depois dos do projeto, e os arquivos mantidos ficam congelados (sha256 e cópia em
   `<runDir>/reproduce/`): editado → portão `reproduce-integrity` vermelho e o orquestrador
   restaura o arquivo. Eventos: `reproduce_start`, `reproduce_test_dropped`, `reproduce_done`,
   `reproduce_failed`, `reproduce_tests_edited`.
3. **SIMPLIFY** (`simplify = true`): depois do primeiro VALIDATE verde que leva ao REVIEW (uma
   vez por run; sem revisão, não roda). Snapshot dos arquivos do diff (menos os congelados), o
   `simplifier` confinado a eles, os portões de novo; vermelho ou falha do agente restaura o
   snapshot e segue ao REVIEW com o estado de antes — nunca ao CORRECT. Eventos:
   `simplify_start`, `simplify_done`, `simplify_reverted`, `simplify_failed`, `simplify_skipped`.
4. **Passes de revisão** (`review_passes = ["security", "silent-failure"]`): na fase REVIEW, uma
   regra sobre o diff (`selectReviewPasses`) decide cada passe — `security` quando o diff toca
   `operations/`, `permissions/`, auth, segredos, `.env`, `src/tools/{shell,web,fs}.ts` ou
   adiciona `Bun.spawn`/`exec`/`fetch`/`eval`/`shell`/`process.env`/segredo/auth/permission;
   `silent-failure` quando adiciona `catch`, `?? `, `|| ""` e afins, retorno vazio,
   fallback/retry, ou muda `src/tools/`. Diff indisponível roda todos. Os selecionados rodam em
   paralelo com o `reviewer`. O veredito é calculado em código: um passe com `verdict: BLOCK` e
   achado `critical`/`high` reprova, e os achados viram notas do CORRECT; passe que falhou não
   aprova nem reprova; revisão inconclusiva continua `halted_unreviewed` (ADR-0031). Eventos:
   `review_pass_selected`, `review_pass`, `review_verdict`.

O REPRODUCE e o SIMPLIFY leem e escrevem os arquivos do projeto no host: com backend `ssh` ou
`container` eles não rodam (`workflow_step_unsupported`), como o portão da wiki.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Deixar os perfis só para `delegate`/`spawn_team` | O modelo decide se e quando chamá-los; nada garante o fail-before, o rollback ou o disparo por diff, e o `hx eval` não consegue contar |
| Ligar os passos por padrão | Cada passo custa chamadas a um modelo forte por run, e o efeito no hx ainda não foi medido; o operador liga por projeto |
| Aceitar o veredito `BLOCK` do passe como veio | O código recalcula pela severidade (BLOCK sem achado critical/high não reprova), como o `reviewer` já não decide sozinho o desfecho |
| SIMPLIFY vermelho vai ao CORRECT | Levaria o run a corrigir uma mudança que ninguém pediu; restaurar o snapshot devolve o estado verde de antes |
| Confiar no `observed` do `test-engineer` para o fail-before | É o relato do modelo; o orquestrador reexecuta o comando e só a saída ≠ 0 conta |
| Disparo dos passes por LLM (triagem) | Mais uma chamada e um julgamento não reproduzível; a regra de diff é barata, auditável e testável |

## Consequências

- O operador liga cada passo em `[workflow]`; desligado, o `implement` é o de antes (mesmas
  fases, mesmos eventos), e este repositório os mantém desligados.
- `Ctx.gates(specs?)` roda portões ad hoc com o mesmo teto dos do projeto; `Ctx.agent` aceita
  `commands` para manter o `run_command` numa fase confinada.
- Novo desfecho `halted_advisor_blocker`. O SIMPLIFY roda uma vez por run, então uma correção
  depois de uma reprovação não é simplificada de novo.
- Revisar quando houver baseline do `hx eval` com os passos ligados: se o oracle não reduzir
  `halted_max_corrections`, ou se os passes gerarem reprovações falsas, ajustar N ou a regra
  do diff.

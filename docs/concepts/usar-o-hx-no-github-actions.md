---
title: Usar o hx no GitHub Actions
type: concept
status: vigente
updated: 2026-10-07
confidence: medium
summary: Como rodar o hx na CI pela action composta da raiz (run, review, fix-ci), com um workflow de exemplo completo, e como o `hx review` avulso julga um PR ou um intervalo de commits.
sources: docs/spec/SPEC-0015-integracao-com-github-revisao-de-pr-imagem-feedback-por-edicao-hooks-checkpoints-retomada-e-cliente-mcp.md, action.yml, src/cli-commands/review.ts
---

# Usar o hx no GitHub Actions

A SPEC-0015 (D5, D6) leva o hx para a CI de duas formas: o comando `hx review`, que roda o
perfil `reviewer` (família de modelo diferente da do executor) sobre qualquer diff, e a action
composta `action.yml` na raiz do repositório, que instala o executável da release e roda
`hx run`, `hx review` ou `hx fix-ci`.

## `hx review` avulso

```bash
hx review                          # HEAD~1..HEAD (sem esse commit: o diff staged + working tree)
hx review --diff main..HEAD        # qualquer intervalo do git
hx review --pr 7                   # lê o diff por `gh pr diff 7` (título e descrição entram na tarefa)
hx review --pr 7 --comment         # publica por `gh pr review 7 --comment --body-file -`
hx review --pr 7 --verdict-as-review   # --approve / --request-changes conforme o veredito
hx review --diff a..b --task "o que a mudança deve fazer"
```

- A primeira linha da saída é `APPROVED` ou `REJECTED`; abaixo vêm as notas do revisor.
- Código de saída: `0` APPROVED, `1` REJECTED, `2` uso errado ou diff indisponível/vazio.
- Revisão que não conclui (orçamento, iterações, sem veredito) **falha fechado**: sai como
  `REJECTED` com a nota "revisão sem veredito". No workflow `implement` a mesma situação não
  barra o run, porque lá os portões determinísticos já passaram; aqui nenhum portão rodou.
- Falha ao publicar no PR vira saída `1`, mesmo com APPROVED.
- O run fica em `.ai/runs/<id>/` com `events.jsonl` e `report.json` (`workflow: "review"`).
- O revisor recebe o diff injetado e a instrução de que nenhum portão rodou; ele ainda pode
  ler arquivos do checkout, que na CI deve ser o head do PR.

## A action

Entradas (`action.yml`):

| Entrada | Padrão | Para quê |
|---|---|---|
| `mode` | `run` | `run` (tarefa headless), `review` ou `fix-ci` |
| `task` | vazio | tarefa do `run` (formato TAREFA); no `review`, o que a mudança deve fazer |
| `pr` | vazio | número do PR para `review` e `fix-ci` |
| `comment` | `true` | no `review` com `pr`, publica o veredito como comentário de revisão |
| `version` | `latest` | tag da release a instalar (`v1.2.3`) |
| `proxy-url` | vazio | endpoint compatível com OpenAI, gravado como `[llm].base_url` no config global |
| `api-key` | obrigatória | chave do endpoint, exposta ao hx como `HX_PROXY_KEY` |
| `github-token` | `github.token` | `gh` (download da release, diff e comentário do PR) |
| `working-directory` | `.` | raiz do projeto |

Saídas: `report` (caminho do `report.json` do run, vazio se não houver) e `exit-code`.

O que ela faz: escolhe `hx-linux-x64`, `hx-linux-arm64` ou `hx-windows-x64.exe` pelo
`runner.os`/`runner.arch`, baixa com `gh release download` (funciona com repositório privado),
põe no `PATH`, grava um config global num `HX_HOME` temporário e roda o hx preservando o código
de saída.

Cuidados:

- **Segredos só por `secrets.*`.** A chave chega ao hx só pelo `env:` do passo; nenhum script
  interpola `${{ … }}` (as entradas viram variáveis de ambiente, o que também evita injeção de
  shell pela tarefa ou pelo número do PR).
- **`proxy-url` perde para o projeto.** O config do projeto vence o global; se o repositório
  fixa `[llm].base_url`, a entrada não tem efeito. O endpoint precisa ser alcançável do runner
  (um CLIProxy em `127.0.0.1` da sua máquina não é).
- **Sandbox.** Runners do GitHub não têm ai-jail: declare `[operations] backend = "local"` (o
  runner já é descartável) ou `"container"` no config do projeto.
- **Permissões do token.** `review` com comentário precisa de `pull-requests: write`; `run` e
  `fix-ci` que empurram commit precisam de `contents: write`.

## Workflow de exemplo

`.github/workflows/hx.yml` com revisão de todo PR e uma tarefa disparada à mão:

```yaml
name: hx

on:
  pull_request:
    types: [opened, synchronize]
  workflow_dispatch:
    inputs:
      task:
        description: Tarefa para o hx (formato TAREFA)
        required: true

jobs:
  review:
    if: github.event_name == 'pull_request'
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - id: hx
        uses: robertof1lho/hx@v1.2.3
        with:
          mode: review
          pr: ${{ github.event.pull_request.number }}
          version: v1.2.3
          proxy-url: ${{ vars.HX_PROXY_URL }}
          api-key: ${{ secrets.HX_PROXY_KEY }}
      - if: always() && steps.hx.outputs.report != ''
        uses: actions/upload-artifact@v4
        with:
          name: hx-review-report
          path: ${{ steps.hx.outputs.report }}

  run:
    if: github.event_name == 'workflow_dispatch'
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v4
      - run: |
          git config user.name "hx-bot"
          git config user.email "hx-bot@users.noreply.github.com"
      - id: hx
        uses: robertof1lho/hx@v1.2.3
        with:
          mode: run
          task: ${{ inputs.task }}
          version: v1.2.3
          proxy-url: ${{ vars.HX_PROXY_URL }}
          api-key: ${{ secrets.HX_PROXY_KEY }}
      - if: always() && steps.hx.outputs.report != ''
        uses: actions/upload-artifact@v4
        with:
          name: hx-run-report
          path: ${{ steps.hx.outputs.report }}
```

Para `fix-ci`, troque `mode: fix-ci` e passe `pr:`; o comando em si é descrito na SPEC-0015 (D4).

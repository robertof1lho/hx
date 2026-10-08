# ADR-0038: Ambiente do projeto pronto antes do primeiro run: presets de pilha, setup das dependências com rede pelo harness e commit hx init

- **Status:** proposta
- **Data:** 2026-10-08
- **Relacionados:** ADR-0028 (comandos e rede vêm do projeto), ADR-0037 (onboarding guiado), ADR-0009 (operações e jail), SPEC-0013 Q50 (rede como permissão do perfil), SPEC-0014 R1 (commit sem portões)

## Contexto

O operador rodou `hx onboard` num diretório vazio (`~/finance-plan`). A fundação escreveu ADRs de
pilha (Python 3.12 com uv, FastAPI, pytest/ruff/mypy) e o esqueleto rodou como `hx run --agentic`,
que terminou `halted_commit_failed` (run `20261008T225111-c087e1`). Quatro causas, todas de
ambiente, nenhuma do modelo:

1. **Allowlist.** Sem `[tools].allow_commands`, o padrão só libera `git status/diff/add/commit`,
   `ls` e `cat` mais os comandos dos portões; sem portões, `python -m pytest`, `ruff` e `mypy`
   eram `BLOCKED` e o implementador devolveu `NEEDS_CONTEXT`.
2. **Sem portões.** O onboarding só configurava os portões depois que o esqueleto existisse (os
   candidatos não rodam antes), e o `commit` agêntico recusa sem portão (`allow_no_gates = false`).
   Ovo e galinha: o esqueleto não podia commitar porque não havia portão, e não havia portão porque
   não havia esqueleto.
3. **Sem dependências.** Os agentes rodam no ai-jail com `--no-network` (Q50); ninguém instalava
   `fastapi`, `pytest`, `ruff` ou `mypy`.
4. **Sem commit.** O repositório não tinha nenhum commit; o `git add -A` do primeiro commit agêntico
   levaria `.hx/`, `.ai/`, `docs/`, AGENTS.md e CLAUDE.md junto com o esqueleto.

## Decisão

**1. Presets de pilha** (`src/config/stack-presets.ts`). Cada pilha conhecida — `python-uv`,
`python-pip`, `node-npm`, `node-pnpm`, `bun`, `go`, `rust` — tem allowlist, portões, comandos de
setup, manifestos que disparam o setup, entradas do `.gitignore` e o diretório do ambiente (`.venv`,
`node_modules`). A pilha vem dos manifestos (lockfile decide o gerenciador); sem manifesto, ou com
um ambíguo (`package.json` sem lockfile), vem do texto dos ADRs e depois do AGENTS.md, desde que da
mesma família. Quem chama pode passar a pilha explícita.

| Pilha | Portões | Setup | Manifestos |
|---|---|---|---|
| `python-uv` | `uv run pytest -q`, `uv run ruff check .`, `uv run mypy src` | `uv sync --all-extras --all-groups` | `pyproject.toml`, `uv.lock` |
| `python-pip` | `.venv/bin/python -m pytest -q`, `… -m ruff check .`, `… -m mypy src` | `python3 -m venv .venv`, `.venv/bin/python -m pip install -e ".[dev]"` | `pyproject.toml`, `requirements*.txt` |
| `node-npm` | `npm run lint`, `npm test` | `npm install` | `package.json`, `package-lock.json` |
| `node-pnpm` | `pnpm run lint`, `pnpm test` | `pnpm install` | `package.json`, `pnpm-lock.yaml` |
| `bun` | `bun x tsc --noEmit`, `bun test` | `bun install` | `package.json`, `bun.lock(b)` |
| `go` | `go vet ./...`, `go test ./...` | `go mod download` | `go.mod`, `go.sum` |
| `rust` | `cargo clippy`, `cargo test` | `cargo fetch` | `Cargo.toml`, `Cargo.lock` |

**2. Setup das dependências pelo harness, com rede** (`[setup]`, `src/validation/setup.ts`).
`[setup] stack = "…"` preenche `commands` e `manifests` do preset; os dois podem ser declarados à
mão; `timeout_s` padrão 900. Chave desconhecida falha fechado. Regras:

- Quem roda é o harness, nunca o modelo: os comandos vêm do config, não de uma ferramenta.
- Roda antes da primeira rodada de portões do run e de novo sempre que o hash dos manifestos mudou
  desde o último setup bem-sucedido (estado em memória, um `EnvSetup` por run; a primeira chamada
  de cada run sempre roda, porque o ambiente pode ter sido apagado). Manifesto nenhum ainda no disco
  (esqueleto por fazer): não roda. Também roda antes do `run_command` do agente, pelo mesmo hash —
  um `pyproject.toml` novo ganha `.venv` antes do `uv run pytest` do implementador.
- Rede: no jail, a cópia `JailOperations.withNetwork()` no modo do orquestrador troca
  `--no-network` por `--network` só nesse processo (o ai-jail 1.21 não tem meio-termo; a allowlist
  SOCKS da Q38 não serve a gerenciadores de pacote). Local, ssh e container usam a rede da própria
  máquina. Agentes, portões e workers seguem sem rede; worker (com capacidades) nunca recebe
  `withNetwork()`.
- Eventos `setup_start` (comandos, como a rede chega, motivo), `setup_done`, `setup_failed`.
- Falha vira o portão `setup` reprovado (os outros nem rodam), com texto simples: o que falhou,
  que os agentes não têm rede, e que corrigir o manifesto faz o harness tentar de novo.

**3. Portões antes do esqueleto.** No projeto novo, logo depois da fundação, o `hx onboard` chama
`applyStackPreset(cfg)` (`src/cli-commands/stack-setup.ts`): grava os portões do preset,
`[tools].allow_commands` (o que havia, ou o padrão, mais a allowlist da pilha e todo comando de
portão) e `[setup]`, e completa o `.gitignore`. Edição cirúrgica do `.hx/config.toml` (acrescenta
ou troca só a chave tocada, arrays em várias linhas inclusive; só grava se o TOML continua válido)
e o `cfg` em memória é atualizado junto. A tarefa do esqueleto passa a ter portões que ela mesma faz
passar; o commit não é mais recusado. Pilha não reconhecida: o fluxo antigo (portões depois do
esqueleto). No projeto existente, a detecção de portões que roda os comandos continua; o preset
entra só com allowlist e setup (`gates: false`).

**4. Commit "hx init" no início do run** (`src/orchestrator/initial-commit.ts`). Num repositório
git sem nenhum commit, antes do trabalho do primeiro run que commita (`implement`, `--agentic` e os
demais; `spec` e `onboard` ficam de fora), o harness commita no host só `.hx/`, `.ai/` (sem
`.ai/runs`), `docs/`, AGENTS.md, CLAUDE.md, `.gitignore` e `.mcp.json`, com `--no-verify`, sem
hooks e com a identidade da Q52. O lugar é o início do run, não o onboarding: cobre também quem faz
`hx init` e vai direto ao `hx run`, e no onboarding pega a fundação (ADRs, AGENTS.md) inteira, já
que os runs `onboard` não commitam. Evento `hx_init_commit` (ou `hx_init_commit_failed`).

**5. `hx doctor`** mostra a pilha detectada, os comandos de setup e se o ambiente está pronto
(`.venv` ou `node_modules` existe), com uma ação por problema.

## Alternativas consideradas

| Alternativa | Por que não |
|---|---|
| Deixar o agente instalar com rede | Rede no shell do agente desfaz a Q50; um prompt injetado baixaria o que quisesse |
| Gateway SOCKS da Q38 com allowlist de registries | uv/npm/cargo não falam SOCKS de forma confiável; o ai-jail 1.21 só tem `--network` ou `--no-network` |
| Setup no host, fora do jail | O jail com `--network` funciona (medido: `uv sync` em 2026-10-08) e mantém segredos mascarados e a home privada; o host fica só para backend `local` |
| `allow_no_gates = true` até o esqueleto existir | O esqueleto entregaria sem nada conferido, exatamente o que a SPEC-0014 R1 proíbe |
| Commit "hx init" no `hx onboard` | Não cobre `hx init` → `hx run`; e outro trabalho em curso no onboarding pedia mudança mínima ali |
| Persistir o hash do setup em `.ai/` | Arquivo novo entraria no `git add -A` do commit agêntico; o hash em memória basta (o setup é idempotente) |

## Consequências

- Um projeto novo de pilha conhecida chega ao primeiro run com allowlist, portões, dependências e
  um commit limpo. O preço é tempo: o setup roda uma vez por run (o `uv sync` sem mudança leva
  segundos).
- O setup roda com rede código do projeto (build backend do `pyproject.toml`, scripts `postinstall`):
  o manifesto pode ter sido escrito pelo modelo. Mitigação: o comando é fixo, roda no jail (segredos
  mascarados, home privada) e só nessa etapa. Gatilho para revisar: um ai-jail com egress por
  domínio para gerenciadores de pacote, ou um incidente de dependência maliciosa.
- Adiado: setup nos worktrees do best-of-N (`select: "best"`) e nos workers com shell próprio; preset
  para outras pilhas (poetry, yarn, Make); o onboarding passar a pilha explícita que a fundação
  escolheu em vez de detectá-la do texto.

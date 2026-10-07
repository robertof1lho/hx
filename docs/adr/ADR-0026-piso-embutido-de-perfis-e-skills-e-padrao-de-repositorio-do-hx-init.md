# ADR-0026: Piso embutido de perfis e skills e padrão de repositório do hx init

- **Status:** aceito
- **Data:** 2026-10-06
- **Relacionados:** ADR-0016, ADR-0018, ADR-0019, ADR-0020, RESEARCH-0004

## Contexto

O ADR-0018 fez do hx um executável que roda em qualquer projeto, mas os perfis e as skills
padrão só existiam se `hx init` baixasse o pacote da release. O repositório é privado (download
anônimo dá 404), só há uma prerelease (o endpoint "latest" do GitHub a ignora) e um `.hx/lib`
antigo não traz perfis novos (a rc1 não tem `reader`). Na prática, um projeto novo podia ficar
sem `main` e sem `manager`. Além disso, `hx init` não preparava o repositório para agentes: sem
instruções, sem glossário, sem wiki. O operador pediu que os perfis de orquestração,
implementação, leitura, pesquisa e revisão/teste e as skills de implementação e gestão de
projeto existam sempre, e que todo projeto iniciado tenha um padrão de repositório com LLM-wiki
própria (RESEARCH-0004).

## Decisão

1. **Piso embutido.** Os perfis (`manager`, `main`, `implementer`, `reader`, `researcher`,
   `reviewer`, `curator`) e as skills de `.ai/` são a camada mais baixa de todo projeto
   (`src/config/builtin-floor.ts`). No código-fonte, o piso é o `.ai/` do checkout; no binário,
   `scripts/build.mjs` embute os arquivos e eles são gravados uma vez em
   `$HX_HOME/builtin/<hash>/`. Ordem: piso embutido < `.hx/lib` (release fixada) <
   `~/.hx` < `.ai/` do projeto < `.agents/`. A release fixada vence por nome; o piso só preenche
   o que falta.
2. **O tester é o reviewer.** Não existe perfil `tester`: o `reviewer` roda os testes e julga
   cada critério.
3. **`AGENTS.md` na raiz é a fonte única de instruções.** O hx o injeta, o Claude Code o lê pelo
   `@AGENTS.md` do `CLAUDE.md`, e Codex e outras ferramentas o leem direto. O `CLAUDE.md` só
   acrescenta regras de operador. O hx continua lendo .ai/AGENTS.md, por compatibilidade.
4. **`hx init` monta o padrão de repositório** (`src/cli-commands/project-template.ts`), sem
   sobrescrever nada: `AGENTS.md` com os comandos detectados, `CLAUDE.md`, `.ai/CONTEXT.md`,
   `.ai/agents/`, `.ai/skills/`, `experiments/`, a wiki (`hx wiki init`, agora com o modelo
   `TAREFA`) e a página de entrada `docs/concepts/visao-geral-e-por-onde-comecar.md`.
5. **Release opcional no init.** Sem versão explícita, uma falha de download vira aviso e o init
   segue com o piso; versão pedida que falha continua sendo erro. `--offline` pula o download.
6. **Índice com uma linha por página.** `docs/index.md` traz o resumo de cada ADR, spec e
   pesquisa: o `summary` do frontmatter ou a primeira frase da seção que decide a página.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Exigir `hx init` com download para ter perfis | Repo privado, prerelease e offline deixavam o projeto sem `main`; e um `.hx/lib` antigo perdia perfis novos |
| Embutir os perfis como strings TypeScript escritas à mão | Duplicaria `.ai/agents` e `.ai/skills`; o build gera o módulo a partir da mesma fonte |
| Ler os perfis embutidos direto da memória, sem gravar em disco | As skills têm anexos lidos por caminho (`skill_open(..., file=...)`, `read_file`); precisam ser arquivos reais |
| Manter .ai/AGENTS.md como canônico | Ferramentas fora do hx não o encontram, e o Claude Code ignora `AGENTS.md` quando há `CLAUDE.md` sem import |
| Criar um perfil `tester` | Duplicaria o `reviewer`, que já roda os testes e julga cada critério (decisão do operador) |

## Consequências

- Todo projeto tem a equipe padrão e as skills padrão, com ou sem release, e um repositório que
  qualquer agente sabe navegar a partir de `AGENTS.md` e `hx wiki orient`.
- Mudar um perfil ou skill padrão muda todos os projetos sem `.hx/lib` na próxima build: o piso
  é parte do produto e entra no `bun run check` (teste PP.5/PP.6).
- `$HX_HOME/builtin/` acumula uma pasta por hash de build; limpeza é manual por enquanto.
- Gatilho para revisar: se o piso passar de ~1 MB ou se projetos precisarem fixar versões de
  skills isoladas, separar o piso por pacote versionado.

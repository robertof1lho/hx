# ADR-0040: TUI do observatório embutida no binário do hx

- **Status:** proposta
- **Data:** 2026-10-09
- **Relacionados:** ADR-0039 (observatório no repositório do hx), ADR-0027 (binário autossuficiente), ADR-0026 (piso embutido)

## Contexto
Desde a ADR-0039, `hx observatorio` só funcionava do checkout: rodava `bun run tui` em
`observatorio/`, que compila a TUI (Go) e sobe a API com `bun src/server.ts`. No binário
instalado (ADR-0027) não há `observatorio/` nem Bun, e o comando só explicava que era preciso
clonar o repositório. O operador quer o observatório no binário. A API é TypeScript sem
dependências e o `bun build --compile` a leva junto; a TUI é Go e precisa de um executável
próprio por sistema e arquitetura.

## Decisão
O binário do hx leva as duas metades do observatório:

- **API:** `hx observatorio serve [observatorio.toml]` sobe a API do observatório no próprio
  processo. A config padrão é `$HX_HOME/observatorio.toml`. O comando põe o executável em `HX_EXE`,
  e a API usa esse executável para pausar, continuar e apagar runs quando não há o fonte do hx.
- **TUI:** `scripts/build.mjs` compila a TUI para o GOOS/GOARCH de cada alvo, sem cgo e só com o
  `vendor/`, e a embute por `import … with { type: "file" }` (`src/_observatorio-tui.ts`, gerado
  e apagado no build). Na primeira vez, `hx observatorio` grava a TUI em
  `$HX_HOME/observatorio/<hash>/`, com escrita atômica e um diretório por versão. Depois a lança
  com `HX_OBSERVATORIO_EXE`, e o launcher Go sobe a API por `<hx> observatorio serve` em vez de
  `bun src/server.ts`.
- Do checkout, nada muda: `bun run tui` em `observatorio/`.
- `HX_BUILD_NO_TUI=1` compila sem a TUI. Nesse caso, o `hx observatorio` do binário explica e
  sai com 2.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Publicar a TUI como artefato separado da release | Seriam dois downloads e duas versões que podem divergir; o binário deixaria de ser autossuficiente (ADR-0027) |
| Reescrever a TUI em TS (ink, como `src/tui/`) | É um trabalho grande e duplica uma TUI que já funciona e tem testes |
| Baixar a TUI na primeira execução | Precisa de rede e de um lugar para publicar, e tira a garantia de que a TUI é a do mesmo commit |

## Consequências
- O binário cresce cerca de 8 MB por alvo, e o build e a CI passam a precisar do Go
  (`actions/setup-go` com a versão de `observatorio/tui/go.mod`).
- A TUI extraída fica em `$HX_HOME/observatorio/<hash>/`. As versões antigas ficam lá, como no
  piso embutido.
- Revisar se a TUI ganhar dependência de cgo, se o binário passar de um limite de tamanho que
  incomode a distribuição, ou se a TUI for reescrita em TS.

## Objetivo
Alinhar a sala 05 Simulados ao contrato de design `.ai/design.md`.

## Contexto
- Arquivos de partida: `src/rooms/Simulados.tsx`, `src/styles.css`.
- Contrato: `.ai/design.md` (seções "Componentes e estados" e "Acessibilidade").
- Desvios conhecidos: o histórico é uma grade de `div role="row"`
  (`src/rooms/Simulados.tsx:177`); as barras de desempenho não expõem valor a leitor de
  tela (`:161`); erros de responder/finalizar são engolidos (`catch { return }` em
  `:71` e `:80`); `Gerar simulado` e `Finalizar` são ambos primários (`:101`, `:143`).

## Escopo
- Altere: `src/rooms/Simulados.tsx`, `src/styles.css`.
- Leia à vontade: `.ai/design.md`.
- Permanece como está: as demais salas em `src/rooms/`, `server/`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| C1 | Histórico em `<table>` semântica com `<th scope="col">` | `src/rooms/Simulados.tsx` |
| C2 | Barras de desempenho com `role="progressbar"`, `aria-valuenow`, `aria-valuemin`, `aria-valuemax` e nome acessível (`aria-label` ou `aria-labelledby`) no mesmo elemento | `src/rooms/Simulados.tsx` |
| C3 | Erros exibidos com `role="alert"`, sem `catch { return }` | `src/rooms/Simulados.tsx` |
| C4 | `Finalizar` deixa de ser `button-primary` (um primário por tela) | `src/rooms/Simulados.tsx` |
| C5 | Portões verdes | `bun test src server` e `bun run build` |

## Pronto quando
- Cada critério tem estado: **feito** (arquivo:linha) ou **já cumpria**.
- Portões verdes: `bun test src server`, `bun run build`.

## Relatório
Tabela critério → estado → evidência; arquivos alterados; suposições.

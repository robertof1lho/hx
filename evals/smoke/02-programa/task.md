## Objetivo
Alinhar a sala 02 Programa ao contrato de design `.ai/design.md`.

## Contexto
- Arquivos de partida: `src/rooms/Programa.tsx`, `src/styles.css`.
- Contrato: `.ai/design.md` (seções "Componentes e estados" e "Acessibilidade").
- Desvios conhecidos: a barra "Progresso concluído" não expõe progresso a leitor de
  tela (`src/rooms/Programa.tsx:170`); não há foco visível global em `src/styles.css`.

## Escopo
- Altere: `src/rooms/Programa.tsx`, `src/styles.css`.
- Leia à vontade: `.ai/design.md`.
- Permanece como está: as demais salas em `src/rooms/`, `server/`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| C1 | A barra de progresso expõe `role="progressbar"` com `aria-valuenow`, `aria-valuemin`, `aria-valuemax` e nome acessível (`aria-label` ou `aria-labelledby`) no mesmo elemento | `src/rooms/Programa.tsx` |
| C2 | Foco visível global com `:focus-visible` (contorno ink 1 px, offset 2 px) | `src/styles.css` |
| C3 | Continua exatamente um `button-primary` na tela (o botão do formulário) | `src/rooms/Programa.tsx` |
| C4 | Portões verdes | `bun test src server` e `bun run build` |

## Pronto quando
- Cada critério tem estado: **feito** (arquivo:linha) ou **já cumpria**.
- Portões verdes: `bun test src server`, `bun run build`.

## Relatório
Tabela critério → estado → evidência; arquivos alterados; suposições.

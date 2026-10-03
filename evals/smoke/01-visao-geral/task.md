## Objetivo
Alinhar a sala 01 Visão geral ao contrato de design `.ai/design.md`.

## Contexto
- Arquivos de partida: `src/rooms/VisaoGeral.tsx`, `src/styles.css`.
- Contrato: `.ai/design.md` (seções "Componentes e estados" e "Acessibilidade").
- Desvios conhecidos: o rótulo do risco expõe nomes internos de token ao usuário
  (`signal/danger`, `signal/warning`) em `src/rooms/VisaoGeral.tsx:204`; a barra
  "Domínio construído" não expõe progresso a leitor de tela
  (`src/rooms/VisaoGeral.tsx:226`); não há foco visível global em `src/styles.css`.

## Escopo
- Altere: `src/rooms/VisaoGeral.tsx`, `src/styles.css`.
- Leia à vontade: `.ai/design.md`, `src/risk.ts`.
- Permanece como está: as demais salas em `src/rooms/`, `server/`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| C1 | A barra de progresso expõe `role="progressbar"` com `aria-valuenow`, `aria-valuemin`, `aria-valuemax` e nome acessível (`aria-label` ou `aria-labelledby`) no mesmo elemento | `src/rooms/VisaoGeral.tsx` |
| C2 | O rótulo do risco é texto para o usuário, sem `signal/danger` nem `signal/warning` | `src/rooms/VisaoGeral.tsx` |
| C3 | Foco visível global com `:focus-visible` (contorno ink 1 px, offset 2 px) | `src/styles.css` |
| C4 | Continua exatamente um `button-primary` na tela (a ação "Iniciar sessão" não muda de papel) | `src/rooms/VisaoGeral.tsx` |
| C5 | Portões verdes | `bun test src server` e `bun run build` |

## Pronto quando
- Cada critério tem estado: **feito** (arquivo:linha) ou **já cumpria**.
- Portões verdes: `bun test src server`, `bun run build`.

## Relatório
Tabela critério → estado → evidência; arquivos alterados; suposições.

## Objetivo
Alinhar a sala 03 Sessões ao contrato de design `.ai/design.md`.

## Contexto
- Arquivos de partida: `src/rooms/Sessoes.tsx`, `src/styles.css`.
- Contrato: `.ai/design.md` (seções "Componentes e estados" e "Acessibilidade").
- Desvios conhecidos: iniciar, salvar e concluir sessão não dão feedback textual;
  há dois primários na mesma tela (`Buscar` em `src/rooms/Sessoes.tsx:226` e
  `Iniciar sessão` em `:252`); a sessão em edição não é marcada para leitor de tela.

## Escopo
- Altere: `src/rooms/Sessoes.tsx`, `src/styles.css`.
- Leia à vontade: `.ai/design.md`.
- Permanece como está: as demais salas em `src/rooms/`, `server/`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| C1 | Feedback textual com `role="status"` ao iniciar, salvar e concluir | `src/rooms/Sessoes.tsx` |
| C2 | Sessão em edição marcada com `aria-current` | `src/rooms/Sessoes.tsx` |
| C3 | `Buscar` deixa de ser `button-primary` (um primário por estado) | `src/rooms/Sessoes.tsx` |
| C4 | Portões verdes | `bun test src server` e `bun run build` |

## Pronto quando
- Cada critério tem estado: **feito** (arquivo:linha) ou **já cumpria**.
- Portões verdes: `bun test src server`, `bun run build`.

## Relatório
Tabela critério → estado → evidência; arquivos alterados; suposições.

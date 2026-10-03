## Objetivo
Alinhar a sala 04 Revisões ao contrato de design `.ai/design.md`.

## Contexto
- Arquivos de partida: `src/rooms/Revisoes.tsx`, `src/styles.css`.
- Contrato: `.ai/design.md` (seções "Componentes e estados" e "Acessibilidade").
- Desvios conhecidos (tudo em `src/rooms/Revisoes.tsx:41`): a fila é uma `div
  role="list"` de botões, sem itens semânticos; a revisão selecionada não é marcada
  para leitor de tela; `Agendar revisão` e `Registrar resultado` são ambos primários.
  Não existe `.button-secondary` em `src/styles.css`.

## Escopo
- Altere: `src/rooms/Revisoes.tsx`, `src/styles.css`.
- Leia à vontade: `.ai/design.md`.
- Permanece como está: as demais salas em `src/rooms/`, `server/`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| C1 | Fila como `<ul>`/`<li>` semânticos | `src/rooms/Revisoes.tsx` |
| C2 | Seleção marcada com `aria-current` | `src/rooms/Revisoes.tsx` |
| C3 | `Agendar revisão` deixa de ser `button-primary` (um primário por tela) | `src/rooms/Revisoes.tsx` |
| C4 | `.button-secondary` no CSS (só filete, como o contrato) | `src/styles.css` |
| C5 | Portões verdes | `bun test src server` e `bun run build` |

## Pronto quando
- Cada critério tem estado: **feito** (arquivo:linha) ou **já cumpria**.
- Portões verdes: `bun test src server`, `bun run build`.

## Relatório
Tabela critério → estado → evidência; arquivos alterados; suposições.

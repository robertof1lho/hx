# docs/research — deliberações e pesquisas

Notas de investigação que **informam** decisões, mas não são a decisão em si.

- Uma pesquisa responde uma pergunta ("dá para usar X?", "vale a pena Y?") com
  fontes rastreáveis. Não obriga a nada.
- Quando uma pesquisa leva a uma escolha cara de reverter, a escolha vira um
  **ADR** (`docs/adr/`), que pode citar a pesquisa. Quando leva a construir algo,
  vira um **SPEC** (`docs/spec/`).

## Convenção

`RESEARCH-NNNN-slug.md`, numeração sequencial. Cabeçalho no estilo da casa:
`Status`, `Data`, `Pergunta`, `Método`. Densidade acima de cobertura; cada
afirmação com fonte; fato separado de inferência; seção final de `Fontes`.

## Índice

| # | Tema | Status | Conclusão em uma linha |
|---|---|---|---|
| [0001](RESEARCH-0001-gemini-student-como-backend.md) | Cota Gemini de estudante como backend de modelo (CLIProxyAPI / Antigravity) | concluída | Só ajuda se a oferta for AI Pro (EUA); AI Plus quase não destrava nada; todo caminho OAuth via proxy tem risco alto de ban da conta Google. |
| [0002](RESEARCH-0002-linguagem-da-tui.md) | Fazer a TUI da SPEC-0003 em C/C++/baixo nível? | concluída | Não — otimiza ms/MB que a latência do LLM esconde e força uma fronteira de IPC. Manter `prompt_toolkit` + `rich`. |

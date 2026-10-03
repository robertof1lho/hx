---
name: wiki
description: Como ler, escrever e manter a wiki de conhecimento do projeto em docs/ (ADRs, SPECs, pesquisas, conceitos, fontes brutas). Use ao documentar, especificar, ingerir uma fonte ou antes de criar qualquer página.
---
# Wiki do projeto

A documentação em `docs/` é uma wiki mantida por agentes: conhecimento **compilado uma vez**
e atualizado, não redescoberto a cada sessão. O esquema completo está em `docs/WIKI.md`;
esta skill é o procedimento. Você nunca edita `docs/index.md` nem `docs/log.md` à mão.

## Antes de qualquer coisa
1. `hx wiki orient` — páginas, propostas em aberto, saúde do lint, log recente.
2. Leia `docs/index.md`. Abra só o que a tarefa pede.
3. **Procure antes de criar.** Página duplicada é o erro mais comum.

## Especificar (fluxo de spec)
1. `hx wiki new spec "<título>"` — numera, preenche o template e registra no log.
2. Preencha **Problema** (com evidência arquivo:linha), **Decisões** (IDs D1…) e
   **Critérios** na tabela `| # | Critério | Como se verifica |`. Critério sem "Como se
   verifica" não é critério.
3. Decisão cara de reverter vira ADR (`hx wiki new adr`) e a spec a cita.
4. Status `proposta` até existir código. Ao implementar: `implementada` (ou `parcial`, se faltou
   critério), com a evidência no próprio texto do status.

Autônomo: `hx run --workflow spec "<pedido>"` desenvolve a spec (curador); `hx run --spec SPEC-NNNN
"<tarefa>"` implementa e **exige** fechar a spec. Nas duas, o harness regenera o índice e escreve
o log: não rode `hx wiki index` nem `hx wiki log` dentro de uma run.

## Ingerir uma fonte
1. Obtenha o texto (fetch, paste) num arquivo temporário.
2. `hx wiki ingest <arquivo> --url <origem>` — grava em `docs/raw/` com sha256. **Nunca edite
   `docs/raw/`**; correção vai na página compilada.
3. Compile: atualize ou crie o conceito (`hx wiki new concept "<tema>"`), liste a fonte em
   `sources` e preencha `summary`. Se a fonte contradiz uma página, registre as duas posições
   com data e fonte e marque `status: contestado`. Não sobrescreva em silêncio.

## Substituir, não apagar
Página nova: `- **Supersede:** ID`. Página antiga: status `substituído por ID`. A antiga fica.

## Fechar o trabalho
1. Fora de uma run: `hx wiki index` e `hx wiki lint`. Erro reprova; aviso orienta. Dentro de
   uma run, o portão `wiki-regressao` reprova o que **a run** piorou (o backlog antigo não conta).
2. Mudou código que alguma página cita? O lint acusa `caminho-quebrado`, e o revisor recebe a
   lista de páginas afetadas; atualize a página.
3. Exceção consciente: `<!-- wiki-lint-ignore: regra -->` na própria página, com o motivo ao lado.

## O que não vai na wiki
Contratos, tipos, lógica e exemplos de uso ficam no código e nos testes. Se você está
explicando código na wiki, melhore a docstring. A wiki guarda decisão, porquê, glossário,
restrições de ambiente e padrões de depuração: o que envelhece mais devagar que o código.

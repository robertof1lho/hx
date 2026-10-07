# SPEC-{{NUMBER}} — {{TITLE}}

- **Status:** proposta
- **Data:** {{DATE}}
- **Depende de:**
- **Fontes:**

## 1. Problema
O que falha ou falta hoje, com evidência (arquivo:linha, run, relato). Sem solução aqui.

## 2. Domínio
- **Contexto:** <contexto delimitado listado em docs/domain/mapa-de-contextos.md; — se o projeto tem um só>
- **Termos:** <termos do glossário que a spec usa ou cria, separados por vírgula>

História de domínio opcional: frases numeradas no vocabulário dos termos (ator, verbo, objeto).
Termo novo entra no glossário (.ai/CONTEXT.md) pela skill modelo-de-dominio.

## 3. Decisões
Cada decisão com ID (D1, D2…) e o porquê. A que for cara de reverter vira ADR e é citada aqui.

## 4. Modelo (opcional)
Só quando a spec cria ou muda regra de negócio; senão, apague a seção. Uma tabela por agregado,
e cada invariante cita o ID do critério que a verifica.

### Agregado <Nome>
| Invariante | Comando | Evento | Estados |
|---|---|---|---|
| <regra que nunca quebra> (F1) | <ação que a protege> | <fato no passado> | <estado → estado> |

## 5. Critérios de aceite
Comportamento pode seguir a forma EARS: QUANDO <gatilho>, O SISTEMA DEVE <resposta>.

| # | Critério | Como se verifica |
|---|---|---|
| F1 | <comportamento observável> | <teste nomeado, comando com saída esperada ou arquivo:linha> |

## 6. Plano (opcional)
Só quando o trabalho se divide em tarefas; senão, apague a seção. Todo critério cai numa tarefa;
tarefas da mesma onda (mesmas dependências satisfeitas) não alteram o mesmo arquivo.

| T# | Critérios | Altere | Depende |
|---|---|---|---|
| T1 | F1 | <arquivos que a tarefa altera> | — |

## 7. Fora de escopo
O que esta spec deliberadamente não faz, e o gatilho para fazer depois.

## 8. Riscos e perguntas abertas
O que ainda pode mudar a decisão. Pergunta que só o dono do produto responde vai aqui.

# Modelo de tarefa de implementação

Fonte única do formato de tarefa dada a um agente: prompt de subagente, `hx run
"<tarefa>"` e `hx run --ui`. Espelha os critérios de aceite das specs (`| # | Critério |
Como se verifica |`): o agente recebe o mesmo contrato verificável que a spec define.

Os perfis em `.ai/agents/` tratam a seção **Critérios** como a definição de pronto e a
seção **Escopo** como o perímetro de escrita. Por isso as duas são obrigatórias.

## Formato

```markdown
## Objetivo
Uma frase: o resultado observável que a tarefa entrega.

## Contexto
- Arquivos de partida (caminho exato): onde o código relevante está.
- Spec/ADR de origem, se houver (só o caminho — o agente lê).
- O que já se sabe: desvios observados, com arquivo:linha.

## Escopo
- Altere: <arquivos ou diretórios>.
- Leia à vontade: <o que serve de referência>.
- Permanece como está: <o que outra frente ou outra decisão possui>.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| C1 | <comportamento ou propriedade> | <teste nomeado, comando ou inspeção arquivo:linha> |

Herde os IDs da spec quando a tarefa implementa uma (F28, D11…); crie IDs locais só
para critérios que a spec não tem.

Tarefa que implementa uma spec: passe `hx run --spec SPEC-NNNN` e inclua um critério
`| W1 | A SPEC-NNNN sai de 'proposta' com evidência | portão wiki-regressao verde |`; o harness
exige o fechamento da spec e as páginas que citam o código alterado vão ao revisor.

## Pronto quando
- Cada critério tem estado: **feito** (arquivo:linha + como verificou) ou **já
  cumpria** (arquivo:linha que mostra).
- Portões verdes: <comandos, ex. `bun run check`>.

## Relatório
Tabela critério → estado → evidência; arquivos alterados; suposições.
```

## Regras de escrita

- **Critério verificável:** cada linha diz como provar — teste nomeado, comando com
  saída esperada ou arquivo:linha. "Melhorar a acessibilidade" não é critério;
  "barra de progresso expõe `role=progressbar` com `aria-valuenow`" é.
- **Escopo em positivo:** diga o que alterar e o que permanece; o agente escreve
  dentro do perímetro de **Altere**.
- **Contexto aponta, não copia:** caminho da spec, do contrato de design ou do
  código. O hx já injeta `AGENTS.md`, `CONTEXT.md` e, em `--ui`, o `.ai/design.md`;
  repetir esse conteúdo na tarefa cria duas fontes para a mesma regra.
- **Desvios conhecidos com arquivo:linha:** encurtam a exploração. Sem eles, o agente
  gasta o orçamento procurando.

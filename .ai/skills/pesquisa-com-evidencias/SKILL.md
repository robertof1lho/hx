---
name: pesquisa-com-evidencias
description: Disciplina para investigar uma pergunta e devolver um relatório denso e verificável. Use antes de agir sobre algo que você não confirmou no código.
---
# Pesquisa com evidências

O valor de uma pesquisa é comprimir: gastar tokens explorando para devolver poucas
linhas confiáveis. Quem recebe o relatório não vê o seu histórico de exploração — só
o texto final. Por isso, cada afirmação precisa ser rastreável.

## Regras

- **Cite arquivo e linha** para tudo que afirmar sobre o código. Uma afirmação sem
  `arquivo:linha` é uma suposição, não uma descoberta — marque-a como tal.
- **Não encontrou? Diga isso.** "Não encontrei uso de X no repositório" é uma resposta
  válida e útil. Especular no lugar de admitir a lacuna contamina quem confia no
  relatório.
- **Separe fato de inferência.** "O módulo A importa B (a.py:12)" é fato. "Isso sugere
  que A depende da mesma versão de B" é inferência — rotule como tal.
- **Densidade importa mais que cobertura.** Um relatório de ~40 linhas que responde a
  pergunta exata vale mais que um levantamento completo e genérico.

## Formato de saída

1. Resposta direta em 2-3 linhas.
2. Evidências: lista de `arquivo:linha → o que há ali`.
3. Armadilhas ou inconsistências notadas ao longo da exploração (código morto,
   comentário desatualizado, dois lugares que deveriam concordar e não concordam).

Se a pergunta pedir uma decisão (não apenas um fato), pare no fato e nas opções — a
decisão em si pertence a quem tem contexto para arcar com a reversão dela.

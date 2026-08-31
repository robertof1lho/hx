---
name: modulos-profundos
description: Vocabulário e disciplina para projetar módulos profundos — muita funcionalidade atrás de uma interface pequena. Use ao decidir onde colocar uma nova peça de comportamento.
---
# Módulos profundos

Um módulo profundo esconde bastante comportamento atrás de uma interface pequena. Um
módulo raso expõe quase tanta complexidade na interface quanto tem por dentro — e
nesse caso a interface não paga o custo cognitivo de existir.

## Perguntas para fazer antes de adicionar uma função pública ou um parâmetro

- Esta interface está crescendo para acomodar um caso específico, ou generalizando
  de verdade? Parâmetro que só um chamador usa é sinal de generalidade especulativa.
- Quem usa este módulo precisa saber como ele funciona por dentro para usá-lo direito?
  Se sim, a interface está rasa demais — vazou implementação.
- Esta mudança cabe dentro do módulo existente, ou está empurrando uma responsabilidade
  nova para dentro de um módulo que já tem a sua?

## Onde colocar uma costura nova

Coloque a costura testável (ver skill `tdd`) na fronteira que já é a interface natural
do módulo — não crie uma fronteira nova só para tornar algo testável. Se a única forma
de testar exige abrir o módulo, isso é sinal de que a interface pública está incompleta,
não que o teste precisa ser mais invasivo.

## Sinal de alerta

Se explicar uma função exige explicar três outras por baixo, a interface não está
escondendo nada — está apenas nomeando a complexidade em vez de reduzi-la.

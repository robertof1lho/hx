---
name: diagnostico-de-bugs
description: Loop disciplinado para bugs difíceis e regressões de performance. Use quando a correção normal falhar mais de uma vez ou o bug for intermitente.
---
# Diagnóstico de bugs difíceis

Disciplina em fases. Só pule uma fase com justificativa explícita registrada via
`note_append`. Se você se pegar lendo código para formar uma teoria antes de ter um
comando que reproduz o bug, pare — esse é exatamente o atalho que esta skill existe
para evitar.

## Fase 1 — Construir um loop de feedback

**Esta é a parte que importa.** O resto é mecânico. Com um sinal apertado de
sucesso/falha que fica vermelho especificamente neste bug, bisseção, hipótese e
instrumentação resolvem sozinhas. Sem ele, ler código não ajuda.

Formas de construir um, mais ou menos nesta ordem de preferência:
1. Teste que falha na costura mais próxima do bug (unitário, integração, ponta a ponta).
2. Script de CLI/HTTP contra o comportamento atual, comparando com uma saída conhecida.
3. Repetir uma entrada capturada (payload, requisição, evento) isolando o trecho de
   código que falha.
4. Loop de bisseção: se o bug surgiu entre dois estados conhecidos (commit, versão),
   automatize "volte ao estado X, verifique, repita" — vira `git bisect run`.
5. Loop diferencial: rode a mesma entrada na versão antiga e na nova, compare a saída.

Aperte o loop depois de tê-lo: mais rápido (evite setup desnecessário), mais
específico (assert no sintoma exato, não em "não quebrou"), mais determinístico
(fixe tempo, seed, isolamento de rede/disco). Um loop de 30s instável vale quase
nada; um de 2s determinístico é uma vantagem real.

**Bug intermitente:** o objetivo não é reprodução limpa, é taxa de reprodução mais
alta. Rode o gatilho repetidas vezes, aumente estresse, estreite janelas de tempo.
Um bug que falha 1% das vezes não é depurável; um que falha 50% é.

**Critério de conclusão da Fase 1:** você tem UM comando (script, teste, chamada) que
já rodou pelo menos uma vez, cuja saída você registrou, e que é: capaz de ficar
vermelho especificamente neste bug, determinístico, rápido, executável sem humano.
Sem isso, não avance para a Fase 2.

## Fase 2 — Reproduzir e minimizar

Rode o loop, confirme que o sintoma é o mesmo que foi relatado (não um parecido).
Depois, reduza a entrada ao menor cenário que ainda fica vermelho — corte uma coisa
por vez, rerrodando a cada corte. Pare quando cada elemento restante for necessário
(removê-lo faz o loop ficar verde). Isso reduz o espaço de hipóteses da Fase 3 e vira
o teste de regressão da Fase 5.

## Fase 3 — Hipotetizar

Gere de 3 a 5 hipóteses ranqueadas ANTES de testar qualquer uma — uma hipótese só
ancora no primeiro palpite plausível. Cada hipótese precisa ser falsificável: "se X
for a causa, então Y deveria eliminar o bug." Se não dá para formular a previsão, é
um chute, não uma hipótese.

## Fase 4 — Instrumentar

Cada sonda mapeia para uma previsão específica da Fase 3. Mude uma variável por vez.
Prefira debugger/REPL a log; se usar log, marque cada linha com um prefixo único
(`[DEBUG-xxxx]`) para que a limpeza no final seja um `grep` só. Para regressão de
performance, meça antes de teorizar: estabeleça uma linha de base e bissecte.

## Fase 5 — Corrigir e testar a regressão

Escreva o teste de regressão ANTES da correção, mas só se existir uma costura correta
para ele — uma que exercite o padrão real do bug, não uma simplificação que dá falsa
confiança. Se não existir costura correta, isso É o achado: registre que a arquitetura
está impedindo travar esse bug e sinalize para revisão arquitetural depois da correção.

## Fase 6 — Limpeza

Antes de declarar concluído: o reproduzir original não reproduz mais; o teste de
regressão passa (ou a ausência de costura foi documentada); toda instrumentação
`[DEBUG-...]` foi removida; a hipótese correta está registrada no resumo da tarefa
(via `note_append`) para quem depurar o próximo bug parecido.

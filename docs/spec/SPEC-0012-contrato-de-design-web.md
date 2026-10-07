# SPEC-0012 — Fase 8a: contrato de design web declarativo

- **Status:** implementada (8a.1–8a.4; 8a.4 finalizado, informado pelo operador em 2026-10-07)
- **Data:** 2026-09-14
- **Depende de:** ADR-0002, ADR-0014, ADR-0016, ADR-0017
- **Implementação prevista:** TypeScript estrito, zero dependência de runtime no núcleo

## 1. Problema

Em projetos web, requisitos de produto não descrevem por si só a experiência visual.
Sem uma fonte versionada para direção visual, os agentes recebem instruções incompletas
ou contraditórias e não existe um critério comum para implementar e revisar frontend.

## 2. Objetivo e não objetivos

### Objetivo

Permitir que um projeto declare, em `<projeto>/.ai/design.md`, a intenção visual, regras de
layout, componentes, estados e restrições de acessibilidade de uma aplicação web. O
`hx` deve descobrir o contrato sem carregar seu corpo sempre, disponibilizá-lo para
tarefas de UI e reportar sua aplicação no resultado do run.

### Não objetivos

- Não gerar CSS, JSX, tokens executáveis ou biblioteca de componentes.
- Não impor framework, CSS framework, fonte, tema ou design system.
- Não validar automaticamente aparência por screenshot nesta fase.
- Não transformar requisitos narrativos em uma autorização para escrita, rede ou
  comandos; capabilities e sandbox permanecem independentes.
- Não bloquear tarefas sem UI quando não houver contrato.

## 3. Linguagem ubíqua

| Termo | Significado |
|---|---|
| **Contrato de design** | Arquivo `<projeto>/.ai/design.md` com direção visual e critérios de frontend do projeto. |
| **Resumo de design** | Versão curta, determinística e sem Markdown livre usada no catálogo de contexto. |
| **Tarefa de UI** | Tarefa que cria ou altera interface renderizada, estilos, componentes ou fluxos visuais. |
| **Regra negativa** | Restrição explícita: algo que a interface não pode usar ou fazer. |
| **Critério visual** | Condição revisável de layout, tipografia, cores, estados ou acessibilidade. |

## 4. Formato do contrato

`<projeto>/.ai/design.md` é opcional. Quando presente, deve usar as seções abaixo, nesta ordem.
Cada seção pode conter texto e listas. Seções vazias devem declarar `Não aplicável`.

```md
# Nome da direção visual

## Produto e público
- O que a aplicação ajuda a pessoa a fazer.
- Contexto de uso, dispositivo prioritário e nível de atenção disponível.

## Direção visual
- Adjetivos que definem a aparência e o tom.
- Referências conceituais, sem depender de marcas ou imagens externas.

## Tokens e tipografia
- Paleta, contraste, escala de espaçamento, bordas, sombras e famílias tipográficas.
- Quando houver valor exato, registrar unidade e uso esperado.

## Layout e responsividade
- Hierarquia de informação, largura, densidade, grids e comportamento mobile.

## Componentes e estados
- Componentes que devem existir; estados vazio, carregando, erro, foco, desabilitado
  e sucesso relevantes para cada fluxo.

## Conteúdo e interação
- Tom da microcopy, rótulos, feedback e interações críticas.

## Acessibilidade
- Requisitos de semântica, teclado, foco, contraste e redução de movimento.

## Restrições
- Decisões negativas explícitas, por exemplo: sem gradientes, sem carrosséis, sem
  elementos decorativos que escondam o progresso.

## Critérios de revisão
- Checklist visual específico do projeto que uma pessoa ou reviewer pode verificar.
```

O parser aceita somente UTF-8, máximo de 32 KiB e cabeçalhos `##` da lista. Cabeçalho
desconhecido, duplicado ou faltante produz diagnóstico em `hx doctor`; não impede
execuções que não sejam de UI. A primeira linha H1 e a seção `Direção visual` formam
o resumo de design, limitado a 800 caracteres.

## 5. Descoberta e contexto

O `hx` adiciona `DesignContract` ao contexto carregado do projeto:

```ts
type DesignContract = {
  path: ".ai/design.md";
  title: string;
  summary: string;
  sections: ReadonlyMap<DesignSection, string>;
  diagnostics: readonly DesignDiagnostic[];
};
```

No início de todo run, o catálogo contém apenas `title`, `summary`, existência e
diagnósticos. O corpo não entra automaticamente no histórico. Uma tarefa é de UI
quando a descrição inclui o marcador `ui` ou quando o workflow/perfil a declara como
tal; a classificação não é decidida pelo modelo.

Para uma tarefa de UI válida, o loop carrega o contrato inteiro no contexto antes do
planejamento. Workers que alterem UI recebem a mesma versão limitada a 32 KiB, desde
que a política efetiva permita leitura de `<projeto>/.ai/design.md`. Reviewers de UI recebem o
contrato e o diff. Sem permissão, o spawn falha antes do modelo, em vez de omitir o
contrato silenciosamente.

Nesta primeira fase, `hx run --ui "..."` é o marcador explícito de CLI. Workflows
podem marcar metadados `ui: true`. A detecção automática poderá ser considerada se
o marcador resultar em atrito repetido.

## 6. Revisão e relatório

O reviewer de uma tarefa de UI recebe uma instrução adicional para verificar:

1. aderência aos critérios de revisão e restrições negativas;
2. cobertura dos estados declarados para o fluxo alterado;
3. semântica, foco por teclado e contraste onde o contrato os exige;
4. inconsistências entre UI alterada e tokens/layout documentados.

O resultado do run inclui:

```json
{
  "design": {
    "contractPath": ".ai/design.md",
    "title": "Planejador de estudos sóbrio e focado",
    "applied": true,
    "diagnostics": []
  }
}
```

Isso registra contexto usado, não prova automaticamente a qualidade visual.

## 7. Caso de validação: planejador de estudos de sistemas operacionais

A primeira aplicação que exerce este contrato é um novo repositório irmão do `hx`.
Ela organiza estudos para uma prova de sistemas operacionais em **2026-10-02**.

### 7.1 Stack e persistência

- frontend React + Vite e TypeScript;
- backend local Bun + TypeScript, com API HTTP e SQLite;
- execução offline; a base SQLite é local e não deve entrar no Git;
- nenhum login, sincronização remota ou deploy é necessário na primeira versão.

### 7.2 Fluxos iniciais

- cadastrar tópicos de sistemas operacionais e sessões de estudo;
- planejar sessões entre a data atual e 2026-10-02;
- concluir/reabrir sessões e acompanhar progresso por tópico e por período;
- agendar e registrar revisões;
- cadastrar simulados, data, resultado, notas e pontos a retomar;
- apresentar um dashboard que evidencie a próxima ação e o risco de atrasar o plano.

### 7.3 Contrato inicial da demo

- direção: sóbria, focada, clara e densa sem parecer administrativa;
- prioridade: próxima sessão, progresso até a prova e decisões de planejamento;
- layout: conteúdo em coluna legível, dashboard de resumo e formulários sem excesso de
  modais; responsivo para uso em desktop e celular;
- componentes: navegação simples, cards de sessão/revisão/simulado, progresso textual
  e visual, estados vazio/erro/carregando/foco;
- acessibilidade: HTML semântico, foco visível, teclado, contraste AA e nenhum estado
  transmitido somente por cor;
- restrições: sem gradientes, carrosséis, gamificação, animações decorativas ou excesso
  de cards concorrentes;
- microcopy: direta, em português brasileiro, focada em ação e sem linguagem de culpa.

O repositório da demo inicia com `<projeto>/.ai/design.md` contendo esse contrato e com uma
especificação local de domínio/API antes da implementação.

## 8. Fatiamento de implementação

| Incremento | Entrega | Critério de saída |
|---|---|---|
| **8a.1 — Modelo** | parser, tipo `DesignContract`, diagnósticos e `hx doctor` | arquivo válido, ausente e inválido têm comportamento determinístico |
| **8a.2 — Contexto** | catálogo, marcador `--ui` e injeção limitada em loops/workers | tarefa UI vê contrato; tarefa comum não carrega corpo |
| **8a.3 — Revisão** | checklist de UI e bloco `design` no report | reviewer recebe contrato/diff e run registra aplicação |
| **8a.4 — Demo** | planejador de estudos local com contrato preenchido | fluxos de sessões, revisões e simulados funcionam contra API SQLite |

## 9. Critérios de aceite

| ID | Critério | Como se verifica |
|---|---|---|
| F38 | `<projeto>/.ai/design.md` ausente mantém comportamento atual; arquivo válido é descoberto sem carregar corpo completo. | `test/design/contract.test.ts`: "F38: ausente devolve null…", "F38: catálogo traz título/resumo/diagnósticos, nunca o corpo"; `test/orchestrator/design.test.ts`: "F38: design.md ausente — prompt idêntico…" |
| F39 | Parser aceita o formato definido, limita tamanho e emite diagnósticos determinísticos para seções inválidas. | `contract.test.ts`: os 5 testes "F39: …" (formato válido, resumo ≤ 800, seções inválidas, seção vazia/H1, 32 KiB/UTF-8) |
| F40 | `hx doctor` apresenta título/resumo/diagnósticos sem imprimir conteúdo fora do contrato. | `test/cli.test.ts`: "F40: hx doctor sem .ai/design.md informa ausência", "F40: hx doctor com design.md inválido lista diagnósticos sem imprimir o corpo" |
| F41 | `hx run --ui` e workflows `ui: true` carregam o contrato antes de planejar; runs comuns não o carregam. | `test/orchestrator/design.test.ts`: "F41: hx run --ui carrega o contrato inteiro…", "F41: workflow ui: true…", "F38/F41: run comum com contrato vê só o catálogo…" |
| F42 | Worker/reviewer de UI recebe o mesmo contrato somente se sua capacidade permite ler `<projeto>/.ai/design.md`; caso contrário, o spawn falha. | `design.test.ts`: "F42: reviewer de UI sem permissão de leitura falha antes do modelo", "F42: worker de UI sem read_paths…", "F42: readAllowed…" |
| F43 | Review de UI usa restrições, estados, acessibilidade e critérios documentados. | `design.test.ts`: "F43: checklist cobre restrições, estados, acessibilidade e tokens/layout", "F43/F44: reviewer de UI recebe contrato + checklist…" |
| F44 | `report.json` registra título, caminho, diagnósticos e se o contrato foi aplicado. | `design.test.ts`: "F44: bloco de report com caminho, título, aplicado e diagnósticos", "F43/F44: …", "U1–U3: …" (review inconclusivo/sem veredito/rejeitado) |
| F45 | A demo usa React/Vite + API Bun/SQLite local, tem sessões, revisões, simulados e planejamento até 2026-10-02. | inspeção do repo `os-study-planner` (React/Vite + `server/` Bun/SQLite) e `hx doctor --root` (design ok) |
| F46 | A demo atende ao seu `<projeto>/.ai/design.md`, inclusive visual sóbrio/focado, responsividade e requisitos básicos de acessibilidade. | `hx run --ui` por sala na demo com portões `bun test` + `bun run build` verdes e `report.json` → `design.applied: true`; revisão contra `<projeto>/.ai/design.md` |

## 10. Fases posteriores

1. Classificação determinística mais ergonômica de tarefas UI, se `--ui` se tornar
   repetitivo.
2. Preview/screenshot e avaliação visual, somente após definir ambiente reproduzível.
3. Exportação de tokens para formatos de framework, se múltiplos projetos repetirem os
   mesmos tokens.
4. Editor visual, integração com ferramentas de design ou biblioteca de componentes,
   apenas com demanda concreta.

## 11. Decisões de implementação (8a.1–8a.3)

Onde o texto acima era ambíguo, a implementação escolheu o menor default reversível:

- **Marcador de UI:** só `hx run --ui` e `ui: true` no objeto `Workflow`. O marcador
  `ui` dentro da descrição da tarefa não é interpretado (evita falso positivo em texto
  livre); pode ser somado depois.
- **Contrato inválido em tarefa de UI:** o run não falha; o corpo não é injetado,
  `design.applied = false`, os diagnósticos vão para `report.json` e o evento
  `design_not_applied` é emitido. Runs sem UI veem apenas o catálogo.
- **Catálogo:** entra em todo bloco de contexto quando o arquivo existe (título, resumo,
  diagnósticos, sem corpo). Ausente, o prompt é byte a byte o de antes.
- **Permissão (F42):** worker de UI exige que os `read_paths` efetivos (política ∩
  grant) cubram `<projeto>/.ai/design.md`; reviewer de UI com `tools` explícitas exige `read_file`.
  Em ambos, o erro é lançado antes de qualquer chamada ao modelo.
- **Diff do reviewer:** o reviewer recebe o contrato e o checklist inline e é instruído a
  ler a mudança com `git diff` (como já fazia); o diff não é pré-computado no prompt.
- **report.json:** chave própria `design` (só quando há contrato ou a tarefa é de UI),
  com `review` sempre que o reviewer de UI rodou: `{ checklist: true, approved, status }`.
  Com veredito, `approved: true|false` e `status: "approved"|"rejected"` (formato
  anterior preservado). Sem conclusão, `approved: null` e `status: "inconclusive"`
  (com `reason`: `max_iterations`, `budget_exceeded`, `interrupted`…) ou
  `status: "no_verdict"` (sem APROVADO/REPROVADO na 1ª linha). O run segue nos dois
  casos (portões já passaram), mas o report registra que a checklist não concluiu.
- **Orçamento do reviewer de UI:** a revisão de UI usa
  `max(max_iterations do perfil, [validation] ui_review_max_iterations)` (default 30);
  o review comum mantém o `max_iterations` do perfil. Motivo: no 1º `hx run --ui`
  real o reviewer padrão (12) esgotou iterações lendo contrato + checklist + diff;
  um piso só na revisão de UI não infla o review comum e reverte com uma chave.
  `runWorkflow` não escreve `report.json` hoje; o bloco fica restrito a `hx run`.
- **Diagnósticos:** códigos estáveis `too_large`, `invalid_utf8`, `missing_title`,
  `unknown_section`, `duplicate_section`, `out_of_order`, `missing_section`,
  `empty_section` (e `absent` no report). Resumo = `título — Direção visual`, espaços
  colapsados, cortado em 800 caracteres.

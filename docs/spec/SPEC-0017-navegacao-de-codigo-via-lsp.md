# SPEC-0017 — Navegação de código via LSP (go-to-definition, references, hover, diagnostics)

- **Status:** implementada (2026-10-07, branch `feat/spec-lsp`, commit `5999d06`): C1–C7 em `test/lsp/tools.test.ts` (servidor LSP falso), C8 em `test/config/lsp-servers.test.ts`, C9 em `test/cli/doctor.test.ts`, C10 em `test/workers/capabilities.test.ts` e `test/workers/runner.test.ts`; D9 em `test/cli-commands/init-lsp.test.ts`; medida contra o `typescript-language-server` real em 2026-10-07 (§9) e os quatro defeitos achados corrigidos no commit `0c3e1a3`; `lsp_*` nos perfis padrão desde então
- **Data:** 2026-10-07
- **Depende de:** ADR-0016 (emendado por ADR-0028), ADR-0019, SPEC-0013 §11 (gatilho
  G2), SPEC-0014 (detecção de pilha pelo `hx init`), SPEC-0015 M1 (cliente MCP, D12)
- **Fontes:** `docs/concepts/lacunas-e-gatilhos.md:48`, `docs/concepts/fila-de-trabalho.md:46`,
  `docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md:1402`, `src/mcp/client.ts`,
  `src/tools/mcp.ts`, `src/orchestrator/machine.ts:146,302-303`, `src/workers/capabilities.ts`

## 1. Problema

O hx hoje só navega código com `grep` (`src/tools/search.ts`) e comandos de portão (`tsc`,
testes). Isso cobre busca textual e erro de tipo no fim da cadeia, mas não resolve três
perguntas que um agente faz o tempo todo ao editar: "onde este símbolo é definido", "quem
chama esta função" e "qual o tipo/doc deste identificador sem rodar o programa". A lacuna está
registrada desde a pesquisa RESEARCH-0003 (comparação com o curso Decode, lições 4/5) e tem
gatilho formal — G2 — ainda não disparado por medição (`docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md:1402`:
"primeira tarefa real que exija ferramenta de terceiro ou erro de navegação que `grep`+`tsc`
não resolvam"; `docs/concepts/fila-de-trabalho.md:46` lista o item como "só com gatilho").

O operador decidiu em 2026-10-07 construir a ferramenta antes do gatilho disparar por medição,
adiantando o item da fila. O desenho já estava parcialmente decidido em
`docs/concepts/lacunas-e-gatilhos.md:48`: ferramenta **somente leitura** (hover, definição,
referências, símbolos), cliente JSON-RPC/stdio, processo por `argv`, opt-in por projeto, sandbox
preservado; a primeira entrega exclui rename, code actions e `workspace/executeCommand`. Esta
spec detalha esse desenho a nível de contrato.

O hx já tem um cliente genérico para ferramentas de terceiros — `[[mcp.servers]]`, processo fora
do jail, stdio NDJSON ou HTTP (`src/mcp/client.ts:1-20`), ferramentas que entram no registry como
`mcp__<servidor>__<tool>` (`src/tools/mcp.ts:7,13-15,28-66`) — mas o protocolo LSP usa um framing
(`Content-Length: N\r\n\r\n<json>`) e uma semântica de handshake (`initialize`/`initialized` e
métodos fixos) incompatíveis com o `StdioConnection` atual, que só lê uma mensagem JSON-RPC por
linha (`src/mcp/client.ts:194-211`). A decisão D1 abaixo trata esse ponto: ferramenta nativa, não
`[[mcp.servers]]` — decisão cara de reverter (muda o módulo que a executa e o framing do
transporte), que deveria virar uma ADR própria; o registro formal dessa ADR ficou bloqueado nesta
sessão (ver §8) e não é citado aqui por número para não apontar para uma página que ainda não
existe.

## 2. Domínio

- **Contexto:** —

  (O projeto hx tem um único contexto delimitado; o mapa de contextos ainda não
  existe, e só passa a existir quando um segundo contexto aparecer.)
- **Termos:** ferramenta, worker, perfil, portão

  Termo novo introduzido por esta spec: **servidor LSP** — processo de language server declarado
  em `[[lsp.servers]]`, mantido pelo `Orchestrator` durante o run, análogo ao `McpHub`
  (`src/orchestrator/machine.ts:146`). A entrada formal no glossário (`.ai/CONTEXT.md`) é trabalho
  fora do escopo desta curadoria de wiki (o worker `wiki-curator` só escreve em `docs/`); fica
  registrada como pendência na §8.

1. O operador do projeto declara um servidor LSP por pilha em `[[lsp.servers]]`.
2. O agente, dentro de uma fase de implementação, chama uma ferramenta `lsp_*` apontando um
   arquivo e uma posição.
3. O `Orchestrator` inicia (ou reusa) o processo do servidor LSP daquela pilha e traduz a
   chamada num método LSP.
4. O resultado volta como texto, marcado como saída de terceiro, igual ao padrão do MCP.

## 3. Decisões

| # | Decisão | Por quê |
|---|---|---|
| D1 | Ferramenta nativa (`lsp_definition`, `lsp_references`, `lsp_hover`, `lsp_diagnostics`), não via `[[mcp.servers]]` | Framing e semântica do LSP são incompatíveis com o `StdioConnection` atual (`src/mcp/client.ts:194-211` lê uma mensagem JSON-RPC por linha; o LSP usa `Content-Length: N\r\n\r\n<json>` e negocia com `initialize`/métodos fixos, não `tools/list`/`tools/call`). Registrada na ADR-0029 |
| D2 | Nova seção `[[lsp.servers]]` no `config.toml` do projeto: `name`, `command`, `args`, `env`, `root_uri` (padrão: raiz do projeto), `languages` (lista de extensões ou `languageId`, ex. `[".ts", ".tsx"]`). Ausente = recurso desligado. §9 acrescenta `initialization_options` (tabela literal do `initialize`) e `ready_timeout_s` (teto da espera pelo carregamento, padrão 30 s) | Opt-in explícito, mesma forma de `[[mcp.servers]]` (`src/config/sections.ts:35-43`); sem seção, nenhum processo sobe e as ferramentas `lsp_*` não entram no registry |
| D3 | Um processo por entrada de `[[lsp.servers]]`, iniciado sob demanda na primeira chamada do run e mantido no `Orchestrator` (campo `lspHub`, espelhando `mcpHub`); encerrado ao fim do run ou no `exit` do hx, reaproveitando `trackChild`/`killGroup` (`src/mcp/client.ts:118-136`) | Evita reabrir o processo a cada chamada (custo de inicialização de um language server é alto) sem introduzir estado de módulo global — o handle fica na instância do run, como o `mcpHub` |
| D4 | O processo roda fora do jail; a execução da própria ferramenta (ler a resposta e devolver texto) roda no processo do hx, não dentro do jail de um worker | Mesmo modelo de confiança do MCP e do `ai-memory` (`src/mcp/client.ts:1-2`): a declaração versionada em `.hx/config.toml` é a autorização. Um worker list a ferramenta `lsp_*` no seu perfil (interseção vanilla ∩ projeto ∩ grant, ADR-0016/ADR-0028) mas não precisa dela montada dentro do jail — ela não toca o filesystem do worker, só consulta um processo já vivo |
| D5 | Superfície fixa de 4 operações somente-leitura; exclui `rename`, code actions e `workspace/executeCommand` | Decisão já registrada em `docs/concepts/lacunas-e-gatilhos.md:48`; qualquer operação que mute código entra por `edit_file`, já revisado por gates e reviewer, não por um protocolo de terceiro |
| D6 | Toda ferramenta `lsp_*` é `mutates: false` (somente leitura) e tem o texto devolvido envolto em `<untrusted_tool_output source="lsp:<servidor>">`, mesma marca do MCP (`src/tools/mcp.ts:18-25`) | O conteúdo (hover de uma dependência de terceiro, por exemplo) não é gerado pelo hx; segue a mesma cautela que qualquer saída de ferramenta de terceiro, mesmo sendo leitura |
| D7 | Sem `[[lsp.servers]]` que cubra a extensão do arquivo pedido, a ferramenta devolve `ERROR: lsp_<op>: nenhum servidor LSP configurado para '<extensão>'`, nunca silêncio nem fallback automático para outra pilha | Erro é observação para o modelo (convenção do projeto: ferramenta nunca lança, devolve texto prefixado); evita um agente pensar que "sem resultados" significa "o símbolo não existe" |
| D8 | `hx doctor` ganha um aviso (não erro) quando `[[lsp.servers]].command` não é encontrado no `PATH` | Mesmo padrão dos avisos existentes do `doctor` (bun, modelos, chave vazia — SPEC-0014 §2); o binário é fornecido pelo projeto, como o `ai-jail`, então ausência não é erro de configuração do hx |
| D9 | `hx init` não instala nem fixa nenhum language server; no máximo escreve `[[lsp.servers]]` comentado como exemplo por pilha detectada (TS/Node → `typescript-language-server`, Python → `pyright`/`pylsp`, Go → `gopls`, Rust → `rust-analyzer`) | Zero dependência de runtime no núcleo (convenção do projeto); o binário é escolha e instalação do operador, como hoje já é o `ai-jail` |

## 5. Critérios de aceite

| # | Critério | Como se verifica |
|---|---|---|
| C1 | QUANDO o agente chama `lsp_definition(file, line, col)` com `[[lsp.servers]]` cobrindo a extensão do arquivo, O SISTEMA DEVE devolver a(s) localização(ões) (`arquivo:linha:coluna`) do símbolo | teste em `test/lsp/tools.test.ts` com um servidor LSP falso (stdio, framing `Content-Length`) devolvendo um `Location[]` fixo; asserta a resposta formatada |
| C2 | QUANDO o agente chama `lsp_references(file, line, col)`, O SISTEMA DEVE devolver todas as localizações de uso do símbolo, incluindo a definição quando o servidor a inclui | teste equivalente a C1 com um `textDocument/references` fake |
| C3 | QUANDO o agente chama `lsp_hover(file, line, col)` sobre um símbolo tipado, O SISTEMA DEVE devolver o texto de hover (tipo/assinatura/doc) do servidor | teste equivalente a C1 com `textDocument/hover` fake |
| C4 | QUANDO o agente chama `lsp_diagnostics(file)`, O SISTEMA DEVE devolver os diagnósticos correntes daquele arquivo (severidade, linha, mensagem) coletados via `textDocument/publishDiagnostics` | teste que abre o arquivo (`textDocument/didOpen`), aguarda a notificação do fake e confere a lista |
| C5 | QUANDO nenhum `[[lsp.servers]]` cobre a extensão do arquivo pedido, O SISTEMA DEVE devolver `ERROR: lsp_<op>: nenhum servidor LSP configurado para '<extensão>'`, sem subir processo nenhum | teste com config sem `[[lsp.servers]]` ou com extensão não coberta |
| C6 | Toda chamada `lsp_*` é `mutates: false` e o texto devolvido vem envolto em `<untrusted_tool_output source="lsp:<servidor>">` | teste de unidade do `Tool` (`mutates` no objeto) e snapshot do texto de saída |
| C7 | O processo do servidor LSP sobe no máximo uma vez por entrada de `[[lsp.servers]]` por run (reuso entre chamadas) e é encerrado ao fim do run (sem processo zumbi) | teste que conta `spawn` chamado uma vez após duas chamadas de ferramenta diferentes; teste que confere `killGroup`/saída do processo após o fim simulado do run |
| C8 | `[[lsp.servers]]` malformado (sem `command`, `name` duplicado, `languages` vazio) falha fechado na carga do config, com mensagem citando o campo | teste em `test/config/` espelhando `test/mcp/client.test.ts:229` para `[[mcp.servers]]` |
| C9 | `hx doctor` emite aviso (não erro, código de saída inalterado) quando um `[[lsp.servers]].command` declarado não existe no `PATH` | teste de `hx doctor` com config fake e `PATH` sem o binário |
| C10 | Um worker só recebe uma ferramenta `lsp_*` quando ela está na interseção perfil vanilla ∩ política do projeto ∩ grant (ADR-0016/ADR-0028), igual a qualquer outra ferramenta | teste em `test/workers/capabilities.test.ts` com `lsp_definition` listado/ausente nas três camadas |

## 7. Fora de escopo

- `rename`, `codeAction`, `workspace/executeCommand` e qualquer operação que edite código via
  LSP: edição continua só por `edit_file`/`write_file`, sob gates e reviewer
  (`docs/concepts/lacunas-e-gatilhos.md:48`).
- Múltiplos servidores LSP para a mesma extensão (desambiguação por workspace, monorepo
  poliglota com overlap de extensão): a primeira entrega aceita um servidor por extensão
  declarada; gatilho para revisar: um projeto real precisar de dois.
- Indexação própria de símbolos pelo hx (cache entre runs, busca difusa de símbolo por nome sem
  posição): fica para depois de medir se os 4 métodos diretos já resolvem G2 na prática.
- Suporte Windows: o processo do language server segue a mesma convenção de `detached`/
  `windowsHide` do cliente MCP (`src/mcp/client.ts:160-163`), mas não é testado nesta spec além
  do que a suíte já cobre para MCP.

## 9. Medição com servidor real (2026-10-07)

`typescript-language-server` 6.0.1 com TypeScript 5.9.3, sobre o próprio repositório do hx.

- **Correção a quente:** as quatro ferramentas acertam — `lsp_references` de `LLMClient` 78/78
  (o grep acha 79; o extra é uma string em nome de teste), `parseVerdict` 14/14; hover, definição e
  diagnóstico iguais ao `tsc`. Erros de entrada (extensão sem servidor, caminho fora da raiz, linha 0,
  arquivo ausente) devolvem um `ERROR:` de uma linha.
- **Latência:** partida 1,3–3,6 s; a quente 2–30 ms (`definition`/`hover`/`references`); diagnóstico
  de arquivo recém-aberto 230–410 ms.
- **Processos:** nenhum servidor órfão em fechamento normal, `exit`, SIGTERM, SIGINT nem SIGKILL do pai;
  binário ausente vira `ERROR:` em ~3 ms e evento `lsp_server_failed`.
- **Defeitos achados:**
  1. **Respostas erradas nos primeiros ~2–4 s:** o servidor responde pelo modo só-sintaxe enquanto
     carrega o projeto (hover `any`, referências 1/78) e o resultado parece normal. Visto também num
     `hx run` real. O cliente não espera o carregamento e `[[lsp.servers]]` não aceita
     `initialization_options` (`src/lsp/client.ts:436-456`, `src/config/sections.ts:83-139`).
     Correções possíveis: `initialization_options` com `tsserver.useSyntaxServer = "never"` no template,
     ou esperar o `$/progress` de carregamento antes da primeira resposta.
  2. **Cópia velha de arquivo já consultado:** depois do primeiro `lsp_*` sobre um arquivo, o hx não
     reenvia o conteúdo quando ele muda; o servidor e o cache de diagnóstico ficam com a versão antiga
     (`src/lsp/client.ts:506`, `:531`, `:547`).
  3. Menor: linha além do fim do arquivo devolve ~2 KB de stack do servidor (`src/tools/lsp.ts:166-169`).
  4. Instalação: `typescript@7` não traz `tsserver.js`; o exemplo do `hx init`
     (`src/cli-commands/init.ts:224`) deve pedir `typescript@5`.
- **Uso pelo modelo:** com as ferramentas disponíveis e sem instrução, o modelo preferiu `grep`
  (0 chamadas `lsp_*`); instruído, usou 6 e foi enganado pelo defeito 1 na primeira chamada.

**Decisão:** `lsp_*` fica fora dos perfis padrão até os defeitos 1 e 2 serem corrigidos. Depois disso:
`lsp_definition`/`lsp_references`/`lsp_hover` no `reader` e no `reviewer`; `lsp_diagnostics` também no
`main` e no `implementer`, com uma linha no prompt dizendo quando preferir LSP a `grep`.

**Correção (2026-10-07, commit `0c3e1a3`):** os quatro defeitos foram corrigidos e a decisão acima foi
aplicada.

| # | Correção | Onde | Verificação |
|---|---|---|---|
| 1 | Duas camadas. (a) `[[lsp.servers]]` aceita `initialization_options`, enviado literal no `initialize`; o exemplo TS do `hx init` usa `{ tsserver = { useSyntaxServer = "never" } }`. (b) O cliente declara `window.workDoneProgress` e acompanha `$/progress` begin/end: não pergunta com carregamento ativo e, na partida, só dá o servidor por pronto após 1 s sem progresso ativo depois do 1º `didOpen` (o begin chega ~0,4 s depois). Sem confirmação dentro de `ready_timeout_s` (padrão 30 s), devolve `ERROR: lsp_<op>: server still indexing, retry in a few seconds` e emite `lsp_server_not_ready` | `src/lsp/client.ts` (`awaitReady`), `src/config/sections.ts`, `src/cli-commands/init.ts` | `test/lsp/tools.test.ts` D1/D4 (servidor falso que responde errado do `didOpen` ao end); servidor real só com (b): 1ª definição `src/prompts/review.ts:16:17`, hover `boolean \| null`, referências 78/14 já na 1ª chamada (~4,5 s, contra `any` e 1/78 antes); com (a)+(b), o mesmo |
| 2 | Antes de cada chamada, todo documento aberto é comparado com o disco (`mtime`+tamanho, depois o texto) e reenviado por `didChange` (ou `didClose` se sumiu); qualquer mudança derruba o cache de diagnósticos inteiro | `src/lsp/client.ts` (`syncAll`) | `test/lsp/tools.test.ts` D2; servidor real: `b.ts` mostra o TS2322 logo depois de `a.ts` mudar no disco, e o hover de `f` em `b.ts` passa a `f(): string` |
| 3 | Linha além do fim do arquivo ou coluna além do fim da linha viram `ERROR:` de uma linha, sem consultar o servidor | `src/tools/lsp.ts` | `test/lsp/tools.test.ts` D3 |
| 4 | Exemplo do `hx init` pede `npm i -D typescript-language-server typescript@5`; falha de partida que cita `tsserver` acrescenta o que instalar | `src/cli-commands/init.ts`, `src/lsp/client.ts` (`explainStartFailure`) | `test/cli-commands/init-lsp.test.ts`, `test/lsp/tools.test.ts` D4; servidor real com `typescript@7` |

Perfis: `reader` e `reviewer` com `lsp_definition`/`lsp_references`/`lsp_hover`; `main` e `implementer`
também com `lsp_diagnostics` (`test/lsp/profiles.test.ts`). Sem `[[lsp.servers]]` as ferramentas saem
caladas do registry e os perfis seguem rodando com o resto. Custo: a partida fica ~1 s mais lenta (a
janela de silêncio) e um servidor sem `$/progress` paga essa janela uma vez por run.

## 8. Riscos e perguntas abertas

- **ADR registrada.** D1 virou a [ADR-0029](../adr/ADR-0029-lsp-como-ferramenta-nativa-fora-do-cliente-mcp-generico.md) (aceita em 2026-10-07), com a comparação das alternativas (adaptador MCP→LSP; `StdioConnection` com dois enquadramentos; servidor LSP dentro do jail do worker).
- **Risco de custo de inicialização.** Alguns language servers (ex. `rust-analyzer` num
  workspace grande) demoram segundos para indexar antes da primeira resposta útil; esta spec não
  fixa um timeout específico — herda o padrão do cliente MCP (`timeoutS` por requisição,
  `src/mcp/client.ts:19`) e deixa o valor default para a tarefa de implementação decidir com
  medição.
- **Decidido (2026-10-07):** "servidor LSP" e `[[lsp.servers]]` entram no glossário (`.ai/CONTEXT.md`) na mesma onda da implementação.
- **Decidido (2026-10-07):** `hx init` escreve `[[lsp.servers]]` comentado por pilha detectada (D9), sem instalar nada; entra na mesma onda.
- Esta spec não mede ainda se as 4 operações bastam para fechar G2 de fato (reduzir erro de
  navegação que `grep`+`tsc` não resolviam); a medição fica para depois da implementação, como
  qualquer item da SPEC-0013 §11.

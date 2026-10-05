# ADR-0022: Ciclo de vida da memória do ai-memory: microcompactação, compactação por conclusão e divisão por projeto

- **Status:** aceito (emendado em 2026-10-05: apagar histórico só com consentimento do operador)
- **Data:** 2026-10-05
- **Relacionados:** ADR-0007, ADR-0011, ADR-0021

## Contexto

O ADR-0021 separou as camadas (a wiki em `docs/` é a autoridade; o ai-memory guarda o episódico e
os handoffs). Ele não disse como o ai-memory **para de crescer**. Medição no notebook do operador em
2026-10-05 (ai-memory 2.4.0, leitura direta do banco em modo somente-leitura):

- O banco tem ~110 MB, e **~85% é observação bruta**: 67 mil linhas (62 MB) mais 18 MB de índice
  de busca. As 172 páginas, que são o conhecimento destilado, ocupam 2,2 MB.
- 91% das observações vêm dos hooks `pre-tool-use` e `post-tool-use` (uma linha por ferramenta de
  cada sessão); só o corpo das `post-tool-use` soma 33,5 MB. Ritmo: ~2.500 linhas/dia, picos de 13 mil.
- `observation_retention_days = 0`: o bruto **nunca** é apagado. 48% dele pertence a sessões já
  consolidadas há mais de 14 dias, ou seja, já redundante com a página-resumo.
- Divisão por projeto doente: o maior "projeto" (15 mil observações) é a pasta-raiz do workspace,
  que mistura sessões de vários repositórios; o `hx` aparece espalhado por 22 diretórios (worktrees).
- Tarefas que não fecham: cada sessão encerrada abre um handoff; 34 abertos e 31 expirados, 37
  com mais de 7 dias.
- Incidente de 2026-09-25: o gravador único do banco saturou com a enxurrada de hooks (82 respostas
  descartadas), e o serviço consumiu 2,4 núcleos por 2h24, pico de 1,5 GB de RAM e **1,8 GB de swap**:
  `MemoryHigh` empurra para o swap em vez de conter, e o swap não tinha teto. Em 2026-09-24, um
  segundo `serve` no mesmo diretório fez o `systemd` religar o serviço 435 vezes num dia.

A VM do Estante (954 MB de RAM) vai rodar o `hx`; se o ai-memory for junto, o mesmo crescimento
derruba a VM inteira. A decisão abaixo vale para a VM e para qualquer instalação nova.

## Decisão

A memória segue o mesmo princípio da compactação de contexto (ADR-0007): **o rascunho existe para
virar página**. Quando a tarefa termina e a página existe, o bruto passa a ser **elegível** para
limpeza; sair de fato só acontece com o consentimento do operador (item 2), nunca por idade nem
sozinho.

1. **Microcompactação na origem (contínua, sem LLM).** Na VM quem produz eventos é o exportador do
   `hx` (`src/memory/exporter.ts`), não os hooks do Claude Code: ele envia só eventos de fase
   (`phase_done`, `validation`, `review`, `run_end`), com `capture_tool_io = false` e `tool_call`
   excluído. O servidor tem `hook_rate_per_sec` (freio de enxurrada) e `embedding_provider = "none"`
   (sem o modelo de 87 MB em memória; a busca textual e por entidade continua).
2. **Compactação por conclusão, apagar só com consentimento.** Quando uma tarefa do `hx` termina (o
   fechamento da run), a sessão é finalizada (página-resumo, que existe mesmo sem LLM), fica um
   **registro pequeno** dela (do lado do `hx`, SPEC-0013 Q49) e o handoff dela é aceito ou cancelado,
   não fica aberto. Fechar handoff é mudar estado, não apagar. **Nenhum histórico é apagado sem o
   consentimento do operador**: nem pela instalação, nem pelo timer, nem pelo servidor.
3. **Janela de manutenção (timer diário) que não apaga nada.** Em ordem: `backup` (com rotação das
   cópias), um **relatório** do que uma limpeza removeria, projeto a projeto (`forget-sweep --dry-run`),
   o aviso de orçamento por projeto e `compact --confirm` (que não apaga nada) **só** quando o `status`
   acusar espaço recuperável acima de um limite. Limpar de verdade é um comando explícito
   (`ai-memory-limpar`): lista o que sairia, faz backup e só executa se o operador digitar `APAGAR`;
   sem terminal, recusa. Ele roda o sweep com uma config temporária (decaimento padrão e a carência
   pedida no comando), sem tocar no config real.
   O próprio servidor do ai-memory roda um *forget sweep* agendado (visto no log: "scheduled forget
   sweep completed"); para ele não apagar sozinho, o config real usa `observation_retention_days = 0`,
   `cold_threshold = 0.0` (nenhuma página fica fria: a pontuação nunca é negativa) e
   `hard_delete_after_days = 36500`. TTLs escritos explicitamente numa página (`expires_at`) continuam
   valendo, porque são uma escolha explícita de quem escreveu.
4. **Divisão por projeto.** Um projeto por repositório, com `[memory].project` explícito no `hx` e o
   marcador `.ai-memory.toml`; `routing.mid_session = "sticky"` (a sessão não se divide quando o agente
   muda de pasta); nenhuma sessão na raiz do workspace. A manutenção mede o volume bruto por projeto e
   avisa quando um passa do orçamento; `audit-contamination` (somente leitura) detecta mistura.
5. **Freios de recurso do serviço.** `MemoryMax` com **`MemorySwapMax`** baixo (o que faltou no
   incidente), `CPUQuota`, prioridade abaixo do uso interativo e limite de reinícios
   (`StartLimitBurst`). Na VM a soma dos tetos de Estante, CLIProxy, ai-memory e `hx` (Q48) precisa
   caber na RAM.

## Alternativas consideradas

| Alternativa | Por que não |
|---|---|
| Poda automática depois de uma carência (versão original deste ADR) | Substituída pela emenda: o operador exige consentimento para apagar histórico. O crescimento passa a ser contido na origem (microcompactação) e pela limpeza explícita. |
| Expiração por idade de tudo | Apagaria sessões não concluídas e perderia o insumo da consolidação. O operador rejeitou explicitamente. |
| Apagar direto no SQLite por regra própria ("sessão concluída") | O banco tem índices FTS e gatilhos; escrita fora do ai-memory arrisca corromper. Fica como pedido de recurso ao ai-memory. |
| `purge-session` ao concluir | Apaga a sessão **e a página-resumo**: perde exatamente o que se quer guardar. |
| Manter os hooks de ferramenta do Claude Code na VM | Na VM não há Claude Code interativo; o produtor é o `hx`, que já filtra na origem. |
| Embeddings locais na VM | ~87 MB de modelo residente e CPU de inferência numa VM de 954 MB; FTS e entidades bastam para o volume da VM. |

## Consequências

- Na VM o banco cresce com o número de **páginas e eventos de fase**, não de chamadas de ferramenta;
  a manutenção é determinística e não chama LLM.
- Sem consentimento, nada sai: o freio de crescimento é a microcompactação na origem. Se o banco
  crescer mesmo assim, o relatório diário mostra o quanto uma limpeza liberaria, e a decisão é do
  operador.
- Achado ao validar numa cópia dos dados reais: o `forget-sweep` com carência de 3 dias apontou
  **0 observações podáveis** nos projetos avaliados, mesmo com sessões consolidadas. A poda nativa do
  bruto é mais restritiva do que a documentação sugere; não conte com ela para liberar espaço sem
  antes ler o relatório.
- Não existe no ai-memory hoje: poda disparada diretamente pela conclusão da tarefa e cota por
  projeto. A manutenção aproxima as duas (relatório diário, limpeza explícita com consentimento e aviso por orçamento).
- Gatilhos para revisar: o banco da VM passar de 50 MB em um mês; o ai-memory ganhar poda por
  evento ou cota por projeto; ou a consolidação com LLM ser ligada (muda o que a página guarda e,
  portanto, quanto do bruto ainda vale a pena manter).

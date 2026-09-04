# RESEARCH-0002 — Vale fazer a TUI da SPEC-0003 em C/C++ (ou outra linguagem de baixo nível)?

- **Status:** concluída
- **Data:** 2026-09-01
- **Pergunta:** para deixar o `hx` interativo o mais leve possível, compensa escrever a
  TUI em C/C++/Rust/Go em vez de Python (`prompt_toolkit` + `rich`, como a SPEC-0003
  propõe)? Que libs existem?
- **Método:** pesquisa web (2026-09-01) + leitura da SPEC-0003 e do `config.toml`/`pyproject.toml`.

---

## 1. Resposta direta

**Não compensa, para este harness.** Escrever a TUI em linguagem compilada otimiza um
eixo — startup em ms, RAM em MB, tamanho de binário — que a latência do LLM (segundos
por turno) torna invisível, e cobra um preço alto: uma fronteira de processo (IPC) que
quebra a arquitetura já decidida na SPEC-0003.

Só faz sentido se a decisão for reescrever **o kernel inteiro** em linguagem compilada
(caminho que o OpenAI Codex CLI tomou — "codex-rs"). Aí a TUI vem junto e a linguagem
já está escolhida (Rust + `ratatui`, ou Go + Bubble Tea). Isso é outro projeto: joga
fora o kernel Python, os ADRs, os 112 testes, SPEC-0001/0002.

---

## 2. Contexto do repositório que pesa na decisão

- `pyproject.toml`: `dependencies = []`. Núcleo **stdlib pura**. `prompt_toolkit`/`rich`
  vão para o extra opcional `[interactive]` (SPEC-0003 D6) — headless/CI segue com zero
  dependência.
- SPEC-0003 **D1**: workload é **99% I/O-bound** (esperando LLM e subprocessos). Foi o
  motivo de escolher threads, não asyncio.
- SPEC-0003 **D2/D3**: a TUI é **camada de apresentação** que consome *objetos Python
  vivos* — `AgentSession.send()`, o `Channel` (`queue.Queue`), assinatura do `EventLog`,
  o callback `on_chunk` de streaming, o `threading.Event` de cancel, a `queue.Queue` de
  steering. Tudo no mesmo processo, compartilhando threads e estado mutável com o kernel.
- SPEC-0003 seção 4: a TUI é scrollback estilo Claude Code — **sem** full-screen, mouse
  ou painéis (Textual está explicitamente fora de escopo).

O trabalho real da TUI: ler uma linha de prompt, subir uma thread worker que chama
`AgentSession.send()`, drenar uma fila de eventos/chunks, imprimir com `rich` sob
`patch_stdout()`. É uma casca fina em cima de objetos Python in-process.

---

## 3. Por que C/C++ não paga, aqui

### 3.1 O imposto do IPC

Uma TUI em C/C++/Rust **não** chama `AgentSession.send()` nem assina o `EventLog`
direto — são objetos Python. Seria preciso partir em dois processos (engine Python +
frontend nativo) falando um protocolo JSON sobre stdio/socket, estilo LSP. Isso é uma
fronteira nova, "cara de reverter" (o tipo que o processo de ADR existe para barrar),
e faz o diagrama de fiação da SPEC-0003 (seção 3) evaporar.

### 3.2 É otimizar o eixo errado

| Métrica | Python + `prompt_toolkit`/`rich` | TUI nativa |
|---|---|---|
| Cold start | ~30–120 ms (interpretador 8–100 ms + imports) | <5 ms |
| RAM (processo) | ~40–70 MB RSS | ~3–8 MB |
| Binário | ~15–30 MB (com deps) | ~1–5 MB |
| **Latência por turno** | **segundos (round-trip do LLM)** | **segundos (round-trip do LLM)** |

É um REPL de sessão longa: o startup se paga **uma vez por sessão**, depois fica minutos
ali. 100 ms e 50 MB são ruído ao lado de uma chamada ao `gpt-5.5`. É o mesmo raciocínio
da SPEC-0003 D1.

### 3.3 Perde a propriedade "núcleo zero-dependência" à toa

Hoje: `pip install` + extra opcional. Nativo significa binários por plataforma
(win/mac/linux × arch), toolchain de build, cross-compile, code signing no
macOS/Windows. Vai contra a estética "artesanal, stdlib, um `pip install`" do repo.

### 3.4 `prompt_toolkit` + `rich` já é a escolha testada para esse formato

- **Aider** (Python; `prompt_toolkit` + `patch_stdout()` + threads) é a referência que a
  própria SPEC-0003 cita para o padrão de concorrência (seção 12).
- **Claude Code** e **Gemini CLI** usam **Ink** (React/TS) — também não-nativo.
- O único que foi nativo foi o **Codex CLI** (Rust + `ratatui`), e foi **reescrita do
  agente inteiro** ("codex-rs"), mirando instalação zero-dependência de um produto para
  milhões — problema diferente de um harness pessoal.

---

## 4. Quando faria sentido

| Cenário | Stack indicada |
|---|---|
| Reescrever **o harness inteiro** em linguagem compilada (como o codex-rs) | Rust + `ratatui` + `crossterm` + `reedline`; ou Go + Bubble Tea |
| Só quer **um binário único sem runtime** para distribuir | Resolver no empacotamento: **PyInstaller / Nuitka** (one-file ~10–20 MB) — não reescrever a TUI |
| A TUI vira gráfica de verdade (sixel, vídeo, layout complexo) | **notcurses** (C) — mas a SPEC-0003 rejeita isso explicitamente |

---

## 5. Panorama de bibliotecas

### C
| Lib | Perfil |
|---|---|
| **ncurses** | Padrão, portátil via terminfo. 20k+ LOC, API datada, Unicode fraco. |
| **termbox2** | Minimalista, sem deps além da libc, API enxuta, cor 32-bit, grapheme clusters. Bom para UI cell-based do zero. |
| **notcurses** | Maximalista: multimídia, threads, cor viva, melhor Unicode possível. Overkill para scrollback; dep mais pesada. "Not a drop-in curses replacement." |

Só edição de linha (o que a SPEC-0003 realmente precisa do lado do input):
| Lib | Perfil |
|---|---|
| **linenoise** | ~800 LOC, 2 arquivos, BSD. Usada em Redis/MongoDB/Android. História + completion básicos. |
| **replxx** | Core C++, API C compatível com linenoise. UTF-8, syntax highlight, hints, **Windows**. |
| **isocline** | C puro (sem runtime C++), Linux/mac/Windows, multi-linha + completion. Do compilador Koka. |

### C++
| Lib | Perfil |
|---|---|
| **FTXUI** | Estilo funcional à la React, UTF-8, mouse, alvo WASM. A principal C++ moderna. |
| **ImTui** | Dear ImGui renderizado no terminal; immediate mode. |
| **cpp-terminal** | Leve, sem dep de ncurses. |

### Rust (se um dia for nativo)
| Lib | Perfil |
|---|---|
| **ratatui** | Padrão de facto (fork do tui-rs). Immediate-mode, redraw sub-ms, ecossistema enorme (`awesome-ratatui`), v0.30 com `no_std`. É o que o **Codex CLI** usa. |
| **crossterm** | Backend de terminal cross-platform (par comum do ratatui). |
| **reedline** | Editor de linha do Nushell — o "prompt_toolkit do Rust". |

### Go (nativo, mais simples que Rust)
| Lib | Perfil |
|---|---|
| **Bubble Tea** (Charm) + Lip Gloss + Bubbles | Arquitetura Elm; caminho mais rápido para um resultado polido. v2 perto de sair. |
| **tview** / **tcell** | Toolkit de widgets mais tradicional. |

### Zig
| Lib | Perfil |
|---|---|
| **libvaxis** | Moderno, Unicode bom, ativo. Ecossistema jovem. |

---

## 6. Recomendação

**Manter a SPEC-0003: `prompt_toolkit` + `rich`, Python, in-process.** É a escolha certa
para um harness Python cujo gargalo é rede. "Leve" aqui é um não-objetivo perseguindo
milissegundos e megabytes que o round-trip do LLM torna invisíveis, ao custo de uma
fronteira de IPC que quebra a arquitetura inteira da spec.

Se "leve" significa "binário único sem instalar Python", atacar no empacotamento
(PyInstaller/Nuitka), não na linguagem da TUI.

Só reabrir a questão junto com uma decisão de reescrever o kernel em Rust/Go — e aí a
TUI vem de brinde (`ratatui` / Bubble Tea). Isso mereceria seu próprio ADR.

---

## 7. Fontes

- glukhov.org/developer-tools/comparisons/tui-frameworks-bubbletea-go-vs-ratatui-rust/
- blog.tng.sh/2026/03/go-vs-rust-for-tui-development-deep.html — "Go vs Rust for TUI Development", mar/2026
- codex.danielvaughan.com/2026/03/28/codex-rs-rust-rewrite-architecture/ — "How OpenAI Rewrote Codex CLI in Rust"
- github.com/openai/codex/discussions/1174 — "Codex CLI is Going Native"
- github.com/ratatui/awesome-ratatui · github.com/rothgar/awesome-tuis
- github.com/dankamongmen/notcurses · github.com/termbox/termbox2
- github.com/antirez/linenoise · github.com/daanx/isocline · github.com/AmokHuginnsson/replxx
- alternativeto.net/software/ftxui · alternativeto.net/software/ratatui
- news.ycombinator.com/item?id=16978932 — "Python startup time: milliseconds matter"
- gregoryszorc.com/blog/2019/01/10/what-i've-learned-about-optimizing-python/
- youngju.dev/blog/culture/2026-05-14-...-terminal-ui-renaissance-deep-dive-2026.en
- jakegoldsborough.com/blog/2026/rewriting-claude-code-in-rust-part-3/

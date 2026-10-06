---
title: Limitações conhecidas
type: concept
status: vigente
updated: 2026-10-06
confidence: medium
summary: O que o hx sabidamente não faz, só testou em simulação ou aceita como risco residual — sandbox, rede, retomada, hooks, workers, eval e distribuição.
sources: docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, docs/adr/ADR-0009-abstracao-de-operacoes.md, docs/adr/ADR-0023-suporte-so-a-ubuntu.md, docs/spec/SPEC-0011-workers-declarativos-e-delegacao-segura.md, docs/spec/ROADMAP-lacunas-conhecidas.md, docs/concepts/publicar-uma-release-estavel.md
---

# Limitações conhecidas

Limites aceitos de propósito ou nunca exercitados em infraestrutura real. Os riscos
residuais detalhados estão na SPEC-0013 §12.2; o que tem gatilho de evolução está na
[Fila de trabalho](fila-de-trabalho.md). Herdado do antigo `HANDOFF.md` e revisto contra a
SPEC-0013 em 2026-10-06.

## Nunca testado contra infraestrutura real

- **`backend = "ssh"`** só foi testado contra sshd em Docker (alpine e debian); host SSH
  real, nunca.
- **`ContainerOperations`** (`docker exec`) foi validado em Docker, mas não é isolamento
  forte: kernel compartilhado, protege contra acidente e não contra agente adversarial
  (ADR-0009).
- **Compactação** nunca disparou em produção: o maior pedido medido teve 112k tokens, abaixo
  da microcompactação (150k) e da compactação (200k) (SPEC-0013 §11, L14).

## Rede

- **Nenhum comando no jail tem internet** (Q50). A allowlist de domínio (Q38) só vale para o
  shell de worker, passa por um gateway SOCKS5 num socket unix e só atende clientes SOCKS
  (ex.: `curl` com `ALL_PROXY`); `npm`/`bun install`/`pip`/`git` por rede dentro do jail não
  funcionam. Portões que precisam de rede pedem `backend = "local"` explícito.
- **Internet da pesquisa** (`web_fetch`/`web_search`) é aberta e registrada, não allowlist.
  Riscos residuais: DNS rebinding entre a checagem e a conexão, injeção de conteúdo no
  `researcher` (defesa só de prompt e de escopo) e vazamento pelo texto da consulta.

## Execução e retomada

- **Isolamento por worktree do `spawn_team`** só no backend local; worktree órfão após
  SIGKILL; em ext4 a cópia do `node_modules` é cópia real.
- **Retomada** (`hx resume`) recomeça a fase do zero, sem dedupe de efeitos.
- **Revert** não protege edição feita durante o run e recusa runs sem selo.
- **Ociosidade:** um passo mudo por mais de 1 h (`claude -p`, portão longo) é tratado como
  ocioso e para o run (Q51).
- **Modo agêntico:** um run sem nenhum commit termina `completed` (risco aceito na Q52).

## Hooks e filtro de comandos

- Wrappers fora da lista (`setsid`, `taskset`, `ssh host cmd`, `python -c`) ainda passam
  pelo `security_monitor`; opção de wrapper desconhecida gera falso positivo.

## Workers

- Só `runtime = "model"`; `claude_agent`/`claude_api` são recusados por desenho.
- Rede só pelo gateway SOCKS acima (sem loopback, sem npm/pip/git).

## Modelos e medição

- **Detecção de cota esgotada é por texto** da mensagem do provedor (Q60): uma mensagem nova
  passa como 429 comum.
- **429 de provedor real** só foi visto pelo baseline da Q59 (`usage_limit_reached` no
  Codex); o fallback em rate limit comum segue validado só em simulação.
- **Amostra da Q62** é de um operador e três projetos; os fechamentos "com dado" valem para
  esse uso.

## Distribuição

- Só Linux/Ubuntu (ADR-0023); o caminho macOS do isolamento por worktree só foi testado pelo
  argv.
- A release estável `v0.1.0` exige o secret `NPM_TOKEN`; sem ele o `publish-npm` pula
  ([Publicar uma release estável](publicar-uma-release-estavel.md)).

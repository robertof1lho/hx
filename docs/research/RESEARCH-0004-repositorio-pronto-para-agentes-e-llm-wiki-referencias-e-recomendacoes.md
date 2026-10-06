# RESEARCH-0004: Repositório pronto para agentes e LLM-wiki: referências e recomendações

- **Status:** concluída
- **Data:** 2026-10-06
- **Pergunta:** que padrão de repositório, de wiki e de escrita de perfis, skills e prompts deixa um projeto iniciado pelo hx mais fácil e confiável para agentes implementarem?
- **Método:** leitura das fontes primárias abaixo (páginas web em 2026-10-06) e auditoria somente-leitura deste repositório (estrutura, `src/wiki/`, `hx init`, arquivos de instrução). Limites: a página de tags do Akita sobre Codex deu 404; o README do ai-jail e o post original do Karpathy no X não foram abertos (vale o gist e o resumo da busca).

## Achados

**LLM-wiki (Karpathy).** Três camadas: fontes brutas imutáveis, wiki compilada pelo modelo e um
esquema (CLAUDE.md/AGENTS.md) que disciplina o mantenedor. Navegação por `index.md` (catálogo por
categoria com **uma linha de resumo por página**) e `log.md` só de acréscimo. Operações: ingest
(uma fonte atualiza várias páginas), query (boa resposta volta para a wiki como página) e lint
(contradição, afirmação velha, órfã, lacuna). Até ~100 fontes o índice basta, sem embeddings.
O Akita aplica a mesma ideia no ai-memory e alerta: memória ruim estraga mais que amnésia — só
conhecimento durável, com evidência e revisão.

**Claude Code e Anthropic.** Contexto é o recurso escasso; dê ao agente uma verificação que ele
consiga rodar. Para cada linha do CLAUDE.md: "removê-la faria o Claude errar?"; nada que o código
já diga; menos de 200 linhas. O Claude Code lê `AGENTS.md` só quando não há `CLAUDE.md` ou quando
o `CLAUDE.md` o importa. Skills: `description` diz o que faz **e quando usar**; corpo abaixo de
500 linhas; referências a um nível; scripts para o determinístico; avaliações antes de escrever.
Engenharia de contexto: o menor conjunto de tokens de alto sinal, recuperação sob demanda por
identificadores, notas estruturadas, subagentes que devolvem só o destilado. Ferramentas:
poucas, sem sobreposição, nomes significativos, truncar com dica do próximo passo, erro que diz
como corrigir.

**Matt Pocock (`mattpocock/skills`).** Skills de processo (to-spec, to-tickets com fatias
verticais, triage, implement) e de modelo (domain-modeling, codebase-design, tdd,
diagnosing-bugs, code-review em dois eixos, writing-for-agents). Glossário sem implementação,
criado sob demanda; ADR só para decisão difícil de reverter, surpreendente sem contexto e fruto
de trade-off real. Escrita para agentes: palavra-gatilho primeiro, um gatilho por ramo,
referência empurrada para trás de ponteiros, critério de conclusão verificável, cada sentido num
só lugar.

**Fabio Akita.** Tirar a fricção de confirmação de dentro do agente, mas cercar no sistema
operacional (ai-jail). Protótipos descartáveis em `experiments/`; documentação canônica em
`docs/`; auditoria com dois modelos. Código limpo para agentes: arquivos de 200–300 linhas
(máximo 500), nomes que o `grep` acha, testes com um comando e sem preparo humano, comentários
que explicam o porquê, CLAUDE.md abaixo de 100 linhas.

**Padrões.** `AGENTS.md` (agents.md, Agentic AI Foundation): visão geral, build e teste,
estilo, testes, segurança; o mais próximo vence. O Codex concatena da raiz até o cwd com teto de
32 KiB. spec-kit (constitution → specify → plan → tasks → implement) e Kiro (specs com
requirements/design/tasks; steering `product.md`, `tech.md`, `structure.md`) convergem no fluxo
spec → plano → tarefas. llms.txt: título, resumo, listas de links, seção opcional.

**Estado do hx antes desta pesquisa** (auditoria). `hx init` só criava `.hx/` e dependia da
release baixar (repo privado → 404); não montava wiki, `AGENTS.md` nem glossário. Três arquivos
disputavam o papel de instruções (`CLAUDE.md`, .ai/AGENTS.md, README). O índice da wiki só
tinha resumo para conceitos. O repo carregava uma cópia de 39 skills de terceiros que o hx não
lê, planos já executados (~9.900 linhas) e um `RELEASE.md` genérico.

## Conclusão

Confiança alta nas recomendações de estrutura (as fontes convergem); média nas de medição
(evals por skill ainda não existem no hx). O que foi adotado está no ADR-0026: piso embutido de
perfis e skills, `AGENTS.md` na raiz como fonte única (o `CLAUDE.md` importa), `hx init` que
monta o padrão de repositório com wiki própria, e índice com uma linha de resumo por página.
Ficaram como fila (concept `fila-de-trabalho`): lint de skills e perfis, evals por skill,
links código→docs (`// decisão: ADR-NNNN` verificado pelo lint), `caminho-quebrado` como erro em
projetos novos, e mover baselines de eval para fora de `docs/`.

## Fontes
- https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f
- https://akitaonrails.com/en/2026/06/16/ai-memory-long-term-memory-karpathy-wiki-self-improvement-hermes-projects/
- https://code.claude.com/docs/en/best-practices
- https://code.claude.com/docs/en/memory
- https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices
- https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- https://www.anthropic.com/engineering/writing-tools-for-agents
- https://www.anthropic.com/engineering/building-effective-agents
- https://github.com/mattpocock/skills
- https://akitaonrails.com/en/2026/05/24/akita-ai-tips-toolkit-ai-jail-ai-memory-ai-usagebar/
- https://akitaonrails.com/en/2026/04/20/clean-code-for-ai-agents/
- https://github.com/akitaonrails/ai-jail
- https://agents.md/
- https://github.com/github/spec-kit
- https://kiro.dev/docs/specs/ e https://kiro.dev/docs/steering/
- https://llmstxt.org/

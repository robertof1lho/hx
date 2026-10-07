# ADR-0018: HX como executável portável com auto-atualização

- **Status:** aceito — 2026-10-01: `v0.1.0-rc1` publicada pelo `release.yml` (4 binários + `hx-harness-v0.1.0-rc1.tar.gz` + CHECKSUMS) e instalada de verdade por `hx init`. Pendente: publicar no NPM (só em release estável; exige o secret `NPM_TOKEN`). Emendado pelo ADR-0023 (2026-10-05): só Linux/Ubuntu, sem binários macOS nem Homebrew
- **Data:** 2026-09-19
- **Relacionados:** ADR-0014, ADR-0016, SPEC-0012, ADR-0017, ADR-0023

## Contexto

Atualmente, `hx` é monolítico no repositório `hrnx/hx` e evolui junto com o harness.
Usuários que querem aplicar `hx` a múltiplos projetos enfrentam:

1. **Duplicação:** copiar o repositório inteiro para cada projeto
2. **Sincronização:** atualizações do harness precisam ser mescladas manualmente em
   cada instância
3. **Acoplamento:** mudanças de produto afetam todos os projetos simultaneamente
4. **Portabilidade:** integração com novos projetos exige git submodule, fork ou
   download manual

A visão é que `hx` evolua independentemente e seja distribuído como um **executável
único**, que cada projeto possa instalar, configurar e atualizar autonomamente.

## Decisão

`hx` será compilado e distribuído como um **binário portável** (`hx` no PATH) que
invoca o harness de qualquer projeto sem modificar o código do projeto.

### Estrutura

```
~/.hx/
├── bin/
│   └── hx                      # executável portável
├── lib/
│   ├── core/                   # kernel, orquestrador, observabilidade
│   ├── skills/                 # skills versionadas
│   ├── agents/                 # perfis vanilla (trabalhadores)
│   └── hooks/                  # hooks padrão (MCP, path guarding)
├── config.global.toml          # defaults globais do usuário
└── CHANGELOG.md                # histórico de versões

projeto-A/
├── .hx/
│   ├── config.toml             # overrides locais
│   ├── workers.toml            # capacidades de workers
│   └── design.md               # contrato de design (opcional)
├── .agents/                    # skills customizadas (opcional)
└── HANDOFF.md

projeto-B/
├── .hx/
│   ├── config.toml
│   ├── workers.toml
│   └── design.md
└── HANDOFF.md
```

### Atualização

```bash
hx update               # verifica versão remota, baixa, substitui ~/.hx/bin/hx
hx version              # mostra versão instalada
hx check-updates        # verifica sem instalar
```

O executável embutirá:
- Timestamp de build e hash de commit
- Verificação de compatibilidade com `.hx/config.toml`
- Sugestão de atualização se houver breaking changes

### Integração com projeto

Ao invocar `hx` num projeto:

1. Procura por `.hx/config.toml`; se não existir, cria defaults
2. Carrega `.hx/workers.toml` (política local)
3. Merge: `~/.hx/lib/agents/*.md` (vanilla) + `.agents/*.md` (local) se houver
4. Inicia o harness com capacidades efetivas (ADR-0016)
5. Escreve eventos em `.ai/runs/*/events.jsonl` (observabilidade local)

### Distribuição

Será publicado:
- **GitHub Releases:** binários pré-compilados para Linux, macOS, Windows
- **Homebrew:** `brew install hx` (macOS/Linux)
- **NPM:** `npm install -g @robertof1lho/hx` (fallback, via `bun --no-install`)
- **Docker:** `docker run --rm -it hx:latest` para ambientes containerizados

Versionamento semântico:
- `v1.0.0`: lançamento inicial com kernel estável
- `v1.1.0`: novas skills, sem breaking changes em workers.toml
- `v2.0.0`: mudança em contrato de capacidades ou formato de config

## Alternativas consideradas

| Opção | Prós | Contras | Por que não |
|---|---|---|---|
| Submodule git | versionado | difícil sincronizar, obriga commit em cada projeto | acoplamento forte ao vcs |
| Copy-paste repositório | independente | duplicação, atualizações manuais | não escala |
| Docker imagem base | portável | overhead de container em cada execução | pesado para desenvolvimento local |
| **Executável único** | sem dependências, fácil install/update, portável | requer build cross-platform, distribuição extra | **escolhida** |

## Consequências

**Positivas:**
- Cada projeto evolui independentemente; `hx` atualiza sem git merge
- Novos projetos: `hx init` em 30 segundos
- Observabilidade centralizada (`<projeto>/.ai/runs/`) mas segregada por projeto
- Skills podem ser versionadas globalmente (upgrade suave) ou customizadas localmente

**Custos:**
- Build e distribuição multiplatforma: CI/CD extra, testes em 3+ ambientes
- Compatibilidade: executável precisa ser testado contra versões antigas de
  `.hx/config.toml`
- Descoberta: usuários novos precisam aprender `hx init`, `hx update` em vez de
  git clone

**Não decidido aqui:**
- Registro central de projetos (descoberta de recursos compartilhados)
- Sincronização de resultados entre projetos (backups, analytics)
- Marketplace de skills comunitárias
- Sandboxing entre projetos (cada um pode ver `<projeto>/.ai/runs` do outro)

## Implementação

### Fases

**Fase 8b (executável, semana 1):**
- Compilar `hx` com Bun (`bun build --target=bun`)
- Criar script de install/update em shell
- Publicar no GitHub Releases (Linux x64, arm64; macOS x64, arm64)

**Fase 8c (integração de projeto, semana 2):**
- Comando `hx init` cria `.hx/config.toml` com defaults
- Merge de skills: vanilla (global) + local (projeto)
- Validação de `workers.toml` contra vanilla profiles

> **Implementada (2026-10-01).** Config: `~/.hx/config.toml` < `.hx/config.toml` <
> `config.toml` da raiz (compatibilidade). Skills: `.hx/lib/skills` (versionadas)
> < `~/.hx/skills` < `.ai/skills`. Workers: `.hx/workers.toml`, com fallback para
> o `workers.toml` em `.ai/`; `hx init` valida o que gera e `--force` preserva a política
> editada. O `.gitignore` ignora só o harness baixado (`.hx/bin/`, `.hx/lib/`,
> `.hx/VERSION`) e `<projeto>/.ai/runs/` — a política fica versionada e auditável.
> Perfis de agentes (item 3 de "Integração com projeto"), em camadas onde o
> último vence: `.hx/lib/agents` < `~/.hx/lib/agents` < `.ai/agents` < `.agents/`.
> Fora do escopo: o download real do harness (`downloadHarness` e
> `getLatestVersion` ainda são stubs).

> **Pacote do harness (2026-10-01).** Cada release publica
> `hx-harness-v<versão>.tar.gz`, gerado uma vez por `scripts/package-harness.mjs`
> no job `create-release` (independe de plataforma) e listado no
> `CHECKSUMS-<versão>.txt` e no campo `harness` do `manifest-<versão>.json`. A raiz
> do tarball é a raiz de `.hx/`: `VERSION`, `lib/skills/` (← `.ai/skills`) e
> `lib/agents/` (← `.ai/agents`) — as camadas mais baixas de skills e perfis.
> Ficam de fora `config.toml`/`workers.toml` (política do projeto, que o
> `installHarness` preserva de qualquer forma), `bin/` (o binário é por plataforma
> e chega por brew/npm/download) e `lib/core`/hooks, que nenhum código lê de
> `.hx/`. O empacotamento é determinístico (ordem, mtime, dono e gzip fixos).

**Fase 8d (distribuição, semana 3):**
- Homebrew tap com fórmula
- NPM registry com wrapper script
- CI/CD de release automática a cada tag

### Compatibilidade com ADR-0016

Workers vão continuar declarados em vanilla profiles no executável. Projetos
customizam via `.hx/workers.toml`. O Orchestrator lê ambos e impõe
`capacidade = vanilla ∩ projeto`.

### Compatibilidade com ADR-0017 (design web)

Cada projeto `<projeto>/.ai/design.md` continua versionado localmente. O executável
carrega-o via progressive disclosure (mesma lógica de hoje), mas sem estar
amarrado a uma branch específica de `hx`.

## Registros e Decisões Relacionadas

- **ADR-0014:** Worktrees dedicados — continuam sendo a unidade de trabalho local
- **ADR-0016:** Workers declarativos — vanilla profiles agora fazem parte do executável
- **ADR-0017:** Design web — `<projeto>/.ai/design.md` permanece local, não é afetado
- **SPEC-0012:** Contrato de design — documentado no projeto, não no executável

# ADR-0023: Suporte só a Ubuntu

- **Status:** aceito; emendado por ADR-0027 (Windows x64 também é plataforma suportada)
- **Data:** 2026-10-05
- **Relacionados:** ADR-0018, ADR-0014

## Contexto
Decisão do operador em 2026-10-05: "remove macOS support; I only want Ubuntu support". O
ADR-0018 previa binários para Linux e macOS (x64 e arm64) e um tap Homebrew. Na prática o
macOS custava sem retorno: o CI rodava uma perna `macos-latest` só para pegar falhas da
plataforma que gerava os binários darwin (o `preload.test.ts` quebrou ali em 8 merges
seguidos; o load do runner macOS motivou a A24 da SPEC-0013), e o `publish-homebrew`
exigia permissão de PR para o `GITHUB_TOKEN` e uma formula mantida no repositório. O
operador e a VM-alvo rodam Linux.

## Decisão
O hx suporta só Linux, verificado no Ubuntu 24.04. Disso decorre:

- O CI (`ci.yml`) roda um job só, em `ubuntu-24.04`, sem matriz de SO.
- A matriz de build (`scripts/ci-build-matrix.mjs`) e a release produzem só `hx-linux-x64`
  e `hx-linux-arm64`; o manifesto não lista binários darwin.
- A publicação no Homebrew sai: o job `publish-homebrew`, o arquivo
  `.homebrew-checksums-<versão>`, a `formula/hx.rb` e as instruções de tap. Ficam o npm
  (`npm-wrapper`, agora `os: ["linux"]`) e o download direto do GitHub Release.
- Código de runtime com ramo para macOS que só degrada com elegância (cópia do
  `node_modules` por `cp -cR`, admissão de recursos sem `/proc`/cgroup, leitura da linha de
  comando por `ps` no preload de testes) **fica**: é barato, também cobre Linux sem `/proc`
  ou sem systemd, e removê-lo não simplifica nada. O ramo que só escolhia um asset darwin
  que não existe mais (`platformBinary` em `src/cli-commands/releases.ts`) sai.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Manter macOS no build, sem CI | Binário publicado sem teste; o histórico mostra que quebra sem ninguém ver |
| Manter o Homebrew só para Linux | Tap e formula para um público que já tem npm e download direto; custo de permissão e manutenção sem demanda |
| Apagar todos os ramos `darwin` do runtime | Vários servem também a Linux sem `/proc`/systemd; ganho nulo e risco de regressão |

## Consequências
- Não há binários darwin nem formula do Homebrew; quem usa macOS não tem caminho suportado.
- Os caminhos de código para macOS que ficaram são **não suportados e não testados** num
  macOS real (só pelo argv ou por simulação no Linux).
- O CI fica mais rápido e barato (uma perna) e a release tem um job de publicação a menos
  para falhar.
- Emenda o ADR-0018 nos alvos de plataforma e no Homebrew; o resto dele vale.
- Gatilho para revisar: um operador ou usuário real precisar rodar o hx fora do Linux.

# Instalando hx

O hx é distribuído como **executável compilado** (`bun build --compile`): um arquivo só, com o
runtime embutido. **Não precisa de Bun, Node nem nada instalado** para rodar. Plataformas
(ADR-0023, ADR-0027):

| Plataforma | Arquivo da release |
|---|---|
| Linux x86-64 (testado no Ubuntu 24.04) | `hx-linux-x64` |
| Linux ARM64 | `hx-linux-arm64` |
| Windows x86-64 | `hx-windows-x64.exe` |

Não há binários para macOS nem formula do Homebrew.

O que o hx usa da máquina, além do binário: `git` (worktrees, commits), o **ai-jail** no Linux
para o sandbox padrão (sem ele, declare `[operations] backend = "local"` ou `"container"`), e no
Windows o `bash` do Git for Windows quando presente (sem ele, `cmd.exe`). `hx doctor` diz o que
falta.

## 1. Download direto (recomendado)

Troque `vX.Y.Z` pela tag desejada (lista em https://github.com/robertof1lho/hx-releases/releases).

### Linux (x86-64)
```bash
curl -fL https://github.com/robertof1lho/hx-releases/releases/download/vX.Y.Z/hx-linux-x64 \
  -o /usr/local/bin/hx
chmod +x /usr/local/bin/hx
hx version
```

### Linux (ARM64)
```bash
curl -fL https://github.com/robertof1lho/hx-releases/releases/download/vX.Y.Z/hx-linux-arm64 \
  -o /usr/local/bin/hx
chmod +x /usr/local/bin/hx
hx version
```

### Windows (x86-64, PowerShell)
```powershell
$dir = "$env:LOCALAPPDATA\Programs\hx"
New-Item -ItemType Directory -Force $dir | Out-Null
Invoke-WebRequest https://github.com/robertof1lho/hx-releases/releases/download/vX.Y.Z/hx-windows-x64.exe `
  -OutFile "$dir\hx.exe"
# Põe o diretório no PATH do usuário (abra um terminal novo depois)
[Environment]::SetEnvironmentVariable("Path", "$([Environment]::GetEnvironmentVariable('Path','User'));$dir", "User")
hx version
```

No Windows não há ai-jail: use `backend = "local"` (sem sandbox) ou `"container"` (Docker
Desktop). Instale o [Git for Windows](https://git-scm.com/download/win) para os comandos de
agente e portões rodarem pelo `bash`.

### De onde vêm os binários

O código-fonte do hx é privado; os assets de cada release (binários, pacote do harness,
`CHECKSUMS`, manifesto) ficam no repositório **público** `robertof1lho/hx-releases`. O `curl`
acima, o `hx init`/`hx upgrade` e o wrapper npm baixam de lá sem token. `GITHUB_TOKEN` ou
`GH_TOKEN`, se exportados, só elevam o limite de requisições da API do GitHub.

### Verificar o checksum

Cada release publica `CHECKSUMS-X.Y.Z.txt` (formato `sha256sum`):

```bash
curl -fLO https://github.com/robertof1lho/hx-releases/releases/download/vX.Y.Z/CHECKSUMS-X.Y.Z.txt
sha256sum -c --ignore-missing CHECKSUMS-X.Y.Z.txt
```

No Windows: `Get-FileHash hx.exe -Algorithm SHA256` e compare com a linha de
`hx-windows-x64.exe` no `CHECKSUMS`.

## 2. NPM (wrapper)

O pacote npm é só um invólucro: o `postinstall` baixa o executável da plataforma para dentro do
pacote e o comando `hx` o executa repassando os argumentos sem shell. Exige Node >= 18 apenas
para o wrapper; o hx em si não usa Node.

```bash
npm install -g @robertof1lho/hx
hx version
```

Se o download do `postinstall` falhar (rede, proxy), baixe o binário à mão e aponte
`HX_BINARY` para ele, ou ponha-o no PATH com o nome da plataforma (`hx-linux-x64`,
`hx-windows-x64.exe`).

## 3. Docker

O executável roda numa imagem base sem runtime nenhum:

```dockerfile
FROM ubuntu:24.04
ARG HX_VERSION=vX.Y.Z
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git \
 && curl -fL "https://github.com/robertof1lho/hx-releases/releases/download/${HX_VERSION}/hx-linux-x64" \
      -o /usr/local/bin/hx \
 && chmod +x /usr/local/bin/hx \
 && rm -rf /var/lib/apt/lists/*
RUN hx version
```

Dentro do contêiner não há ai-jail: o contêiner já é o isolamento, então declare
`[operations] backend = "local"` no `.hx/config.toml` do projeto montado.

## Primeiro uso

```bash
cd meu-projeto
hx init            # .hx/, AGENTS.md, wiki em docs/ e perfis/skills padrão
hx doctor          # fiação, backend, proxy, modelos (não gasta token)
hx check           # só os portões determinísticos
hx run "adicione um teste para X" --budget-usd 0.20
```

`hx init --offline` não consulta a release: usa o piso embutido no binário.

## Atualizar

Há duas coisas com versão: o **executável** e o **harness do projeto** (`.hx/`, fixado em
`.hx.lock`).

- **Executável:** baixe o novo binário por cima do antigo (passos da seção 1) ou
  `npm install -g @robertof1lho/hx@latest`.
- **Harness do projeto:** `hx upgrade X.Y.Z` (aceita prerelease, ex.: `hx upgrade v0.2.0-rc1`).
  Ele troca o `.hx/` (preservando `config.toml` e `workers.toml`), roda `hx check` e desfaz se
  falhar. Não troca o executável.

## Versões de teste (prerelease)

Tags com sufixo (`v0.1.0-rc1`, `-alpha`, `-beta`) publicam **apenas** uma GitHub Release
marcada como prerelease — não vão para o npm. Baixe o binário direto:

```bash
curl -fL -o hx https://github.com/robertof1lho/hx-releases/releases/download/v0.1.0-rc1/hx-linux-x64
chmod +x hx
./hx version
```

## Desinstalar

```bash
npm uninstall -g @robertof1lho/hx     # se instalou pelo npm
rm /usr/local/bin/hx                  # binário direto (Linux)
```

No Windows, apague `%LOCALAPPDATA%\Programs\hx` e tire-o do PATH.

## Compilar do código-fonte

Para desenvolver no hx (ou gerar um binário você mesmo), aí sim é preciso Bun, na versão de
`.bun-version`:

```bash
git clone https://github.com/robertof1lho/hx.git && cd hx
bun install
bun run build                                   # dist/hx-<plataforma desta máquina>
bun scripts/build.mjs --target windows-x64      # compila para outro alvo (compilação cruzada)
bun scripts/build.mjs --all                     # linux-x64, linux-arm64 e windows-x64
```

Do checkout, sem compilar: `bun src/cli.ts <comando>`.

## Resolução de problemas

### "command not found: hx"
Confira se o diretório do binário está no PATH (`echo $PATH`; no Windows, `$env:Path`).

### Permissão negada (Linux)
```bash
chmod +x /usr/local/bin/hx
```

### 404 ao baixar ou em `hx init`/`hx upgrade`
Tag inexistente: confira a lista em https://github.com/robertof1lho/hx-releases/releases. O
repositório das releases é público; não precisa de token.

### "Plataforma não suportada"
Só Linux x64/ARM64 e Windows x64 têm binário. Em outra plataforma, rode do código-fonte (seção
acima).

### Checksum inválido
O download veio corrompido ou adulterado: apague o arquivo e baixe de novo.

## Suporte

- Issues: https://github.com/robertof1lho/hx/issues

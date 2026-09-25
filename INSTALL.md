# Instalando hx

Existem várias formas de instalar o executor Harness (`hx`):

## 1. Homebrew (macOS e Linux)

A forma mais fácil em macOS ou Linux:

```bash
# Adiciona tap do Anthropic
brew tap anthropics/hx

# Instala hx
brew install hx

# Verifica instalação
hx version
```

**Atualizar:**
```bash
brew upgrade hx
```

## 2. NPM / yarn / pnpm

Se você trabalha com Node.js:

```bash
# NPM
npm install -g hx

# Yarn
yarn global add hx

# pnpm
pnpm add -g hx

# Verifica instalação
hx version
```

**Atualizar:**
```bash
npm install -g hx@latest
```

## 3. Download direto

Se preferir o binário standalone:

### macOS (Apple Silicon)
```bash
curl -fL https://github.com/anthropics/hx/releases/download/vX.Y.Z/hx-darwin-arm64 \
  -o /usr/local/bin/hx
chmod +x /usr/local/bin/hx
```

### macOS (Intel)
```bash
curl -fL https://github.com/anthropics/hx/releases/download/vX.Y.Z/hx-darwin-x64 \
  -o /usr/local/bin/hx
chmod +x /usr/local/bin/hx
```

### Linux (x86-64)
```bash
curl -fL https://github.com/anthropics/hx/releases/download/vX.Y.Z/hx-linux-x64 \
  -o /usr/local/bin/hx
chmod +x /usr/local/bin/hx
```

### Linux (ARM64)
```bash
curl -fL https://github.com/anthropics/hx/releases/download/vX.Y.Z/hx-linux-arm64 \
  -o /usr/local/bin/hx
chmod +x /usr/local/bin/hx
```

**Verificar checksum:**
```bash
# Baixa checksum
curl -fL https://github.com/anthropics/hx/releases/download/vX.Y.Z/hx-darwin-arm64.sha256 \
  -o hx-darwin-arm64.sha256

# Verifica
shasum -a 256 -c hx-darwin-arm64.sha256
```

## 4. Docker

Se você usa containers:

```dockerfile
FROM node:22-alpine

# Instala hx via NPM
RUN npm install -g hx

# Verifica
RUN hx version
```

## Primeiro uso

Após instalar, inicialize um projeto:

```bash
# No diretório do projeto
hx init

# Vê versão e diagnósticos
hx version
hx doctor

# Testa com um workflow de exemplo
hx run "Hello World"
```

## Atualizar hx

### Via Homebrew
```bash
brew upgrade hx
hx upgrade # Se necessário ativar nova versão
```

### Via NPM
```bash
npm install -g hx@latest
hx upgrade # Se necessário ativar nova versão
```

### Via download direto
Repita os passos acima com o novo número de versão, ou use:
```bash
hx upgrade X.Y.Z
```

## Desinstalar

### Homebrew
```bash
brew uninstall hx
brew untap anthropics/hx
```

### NPM
```bash
npm uninstall -g hx
```

### Binário direto
```bash
rm /usr/local/bin/hx
```

## Resolução de problemas

### "command not found: hx"
Certifique-se de que `/usr/local/bin` está no `$PATH`:
```bash
echo $PATH
# Deve incluir /usr/local/bin
```

Se não está, adicione ao `~/.bashrc` ou `~/.zshrc`:
```bash
export PATH="/usr/local/bin:$PATH"
```

### Permissão negada
Se não conseguir executar após download:
```bash
chmod +x /usr/local/bin/hx
```

### "Unsupported platform"
Se vir este erro, sua plataforma não é suportada. Suportamos:
- macOS 11+ (Apple Silicon e Intel)
- Linux (x86-64 e ARM64)

Para outras plataformas, você pode usar a versão local do repositório:
```bash
git clone https://github.com/anthropics/hx.git
cd hx
bun install
bun run cli version
```

### Checksum inválido
Se o checksum não coincidir, o download foi corrompido. Tente novamente:
```bash
rm hx-* # Remove arquivo corrompido
curl -fL https://... # Tenta novo download
```

## Versões nightly

Para testar features em desenvolvimento:

```bash
npm install -g hx@next
# ou
brew install --HEAD hx
```

## Verificar versão instalada

```bash
hx version
hx doctor  # Diagnóstico completo
```

## Suporte

- 📚 Documentação: https://github.com/anthropics/hx/wiki
- 🐛 Issues: https://github.com/anthropics/hx/issues
- 💬 Discussões: https://github.com/anthropics/hx/discussions

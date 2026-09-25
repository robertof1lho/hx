# hx - NPM Wrapper

Este é um wrapper NPM para o executável portável `hx` (Harness executor).

## Instalação

```bash
npm install -g @robertof1lho/hx
# ou
yarn global add hx
```

Ele automaticamente:
1. Detecta sua plataforma (macOS ou Linux, ARM64 ou x64)
2. Baixa o binário apropriado
3. Torna executável

## Uso

```bash
hx --help
hx version
hx doctor
hx init
hx run "workflow.yml"
```

## Como funciona

1. **npm postinstall** - Executa `bin/install.js` para baixar binário
2. **bin/hx.js** - Detecta plataforma e executa binário correto
3. **Fallback** - Se não conseguir encontrar binário local, avisa alternativas

## Plataformas suportadas

- ✅ macOS 11+ (Apple Silicon)
- ✅ macOS 11+ (Intel x86-64)
- ✅ Linux (x86-64)
- ✅ Linux (ARM64)

## Alternativas de instalação

Se preferir não usar NPM, use:

- **Homebrew**: `brew install robertof1lho/hx/hx`
- **Direto**: Ver [INSTALL.md](../INSTALL.md)

## Verificar versão

```bash
npm list -g @robertof1lho/hx
hx version
```

## Atualizar

```bash
npm install -g @robertof1lho/hx@latest
```

## Desinstalar

```bash
npm uninstall -g @robertof1lho/hx
```

## Troubleshooting

### "command not found: hx"
Se está instalado mas não encontra:
```bash
npm list -g --depth=0 | grep hx
# Se não aparece, tente novamente:
npm install -g @robertof1lho/hx
```

### Erro ao baixar binário
```
✗ Erro ao instalar: ...
```

Tente instalação manual:
```bash
# Descobre versão
npm view hx version

# Verifica plataforma
node -e "console.log(process.platform, process.arch)"

# Baixa manualmente
# https://github.com/robertof1lho/hx/releases
```

### "Unsupported platform"
Seu sistema não é suportado. Altern ativas:
- Use via Docker
- Use versão local do repositório
- Compile seu próprio binário

## Desenvolvimento

Modificar wrapper localmente:

```bash
# Clone repositório
git clone https://github.com/robertof1lho/hx.git
cd hx/npm-wrapper

# Testa localmente
node bin/hx.js version

# Publica novo wrapper
npm publish
```

## Links

- Repositório: https://github.com/robertof1lho/hx
- Releases: https://github.com/robertof1lho/hx/releases
- Issues: https://github.com/robertof1lho/hx/issues

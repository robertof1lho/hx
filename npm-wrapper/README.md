# hx - NPM Wrapper

Este é um wrapper NPM para o executável portável `hx` (Harness executor).

## Instalação

```bash
npm install -g @robertof1lho/hx
# ou
yarn global add @robertof1lho/hx
```

Ele automaticamente:
1. Detecta sua plataforma (Linux x64/ARM64 ou Windows x64)
2. Baixa o executável compilado apropriado para `bin/` (não precisa de Bun; Node >= 18 só para o wrapper)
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
2. **bin/hx.js** - Detecta a plataforma e executa o binário com `spawnSync(binário, argv)`, sem
   shell: cada argumento chega intacto e o código de saída é o do binário
3. **Busca** - `HX_BINARY` (se definido), `bin/` do pacote e o PATH (pelo nome da plataforma,
   ex.: `hx-linux-x64`, `hx-windows-x64.exe`)

## Plataformas suportadas

- ✅ Linux (x86-64): `hx-linux-x64`
- ✅ Linux (ARM64): `hx-linux-arm64`
- ✅ Windows (x86-64): `hx-windows-x64.exe`

Não há binários para macOS (ADR-0023, ADR-0027).

## Alternativas de instalação

Se preferir não usar NPM, use:

- **Direto**: baixe o executável da plataforma em
  https://github.com/robertof1lho/hx-releases/releases (sem token: o repositório é público)
  e confira o SHA-256 com o `CHECKSUMS-<versão>.txt` da mesma release.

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
npm view @robertof1lho/hx version

# Verifica plataforma
node -e "console.log(process.platform, process.arch)"

# Baixa manualmente
# https://github.com/robertof1lho/hx-releases/releases
```

### "Unsupported platform"
Seu sistema não é suportado. Alternativas:
- Use via Docker
- Use versão local do repositório
- Compile seu próprio binário

## Links

- Releases (binários, `CHECKSUMS`, manifesto): https://github.com/robertof1lho/hx-releases/releases

O código-fonte do hx é privado; o repositório `hx-releases` guarda só os assets das releases.

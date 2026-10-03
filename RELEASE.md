# Procedimento de Release

Este documento descreve como publicar uma nova versão do hx.

## Pré-requisitos

- [ ] Git e GitHub CLI instalados
- [ ] Acesso write ao repositório
- [ ] NPM token configurado (para publicar no NPM)
- [ ] Testes locais passando (`bun run check`)
- [ ] CI verde na branch a liberar (`.github/workflows/ci.yml`, job `check`): roda em todo push
- [ ] Commits de changelog atualizados
- [ ] Documentação atualizada

## Processo de Release

### 1. Preparar release branch

```bash
# Cria branch de release
git checkout -b release/v0.2.0

# Atualiza versão
# src/version.ts, package.json, etc
npm version minor  # ou patch, major
```

### 2. Verificar build local

```bash
# Testa build portável
bun run build:portable

# Verifica binários
ls -lh dist/build/
```

### 3. Criar tag e push

```bash
# Verifica logs
git log --oneline -10

# Tag com mensagem
git tag -a v0.2.0 -m "Release v0.2.0: Feature X, Fix Y"

# Push tag
git push origin v0.2.0

# GitHub Actions dispara automaticamente!
```

### 4. Monitorar CI/CD

Vá para: https://github.com/robertof1lho/hx/actions

Observe os workflows:
- ✅ `build-portable.yml` - Compila binários para todas plataformas
- ✅ `release.yml` - Cria release no GitHub, publica NPM/Homebrew

Aguarde conclusão (5-10 minutos)

### 5. Verificar GitHub Release

- [ ] Release criado em https://github.com/robertof1lho/hx/releases
- [ ] Binários anexados com checksums
- [ ] Release notes geradas

### 6. Verificar publicações

#### NPM
```bash
npm view hx@0.2.0
# Deve mostrar versão recém publicada
```

#### Homebrew
```bash
brew install hx@0.2.0
# Ou atualizar
brew upgrade hx
```

### 7. Testes pós-release

```bash
# Test via NPM
npm install -g @robertof1lho/hx@latest
hx version

# Test via Homebrew
brew install robertof1lho/hx/hx@0.2.0
hx version

# Test via Download direto
curl -fL https://github.com/robertof1lho/hx/releases/download/v0.2.0/hx-darwin-arm64 \
  -o /tmp/hx
chmod +x /tmp/hx
/tmp/hx version
```

## Versionamento Semântico

- **MAJOR** (1.0.0): Incompatibilidade na API
- **MINOR** (0.2.0): Features novas, retrocompatível
- **PATCH** (0.1.1): Bug fixes, retrocompatível

## Changelog

Mantemos `CHANGELOG.md` com todas releases:

```markdown
## [0.2.0] - 2024-XX-XX

### Added
- Nova feature X

### Fixed
- Bug em Y

### Changed
- Comportamento de Z
```

## Rollback (se necessário)

Se algo der errado após release:

```bash
# Delete tag local
git tag -d v0.2.0

# Delete tag remote
git push origin :refs/tags/v0.2.0

# Delete GitHub release (via web)
```

## Automação

Todos estes passos são automatizados pelo GitHub Actions:

1. **Build** - Compila para 4 plataformas
2. **Sign** - Gera checksums SHA256
3. **Release** - Cria GitHub Release com artifacts
4. **NPM** - Publica no NPM Registry
5. **Homebrew** - Atualiza tap do Homebrew

Você só precisa:
```bash
git tag vX.Y.Z
git push origin vX.Y.Z
```

## Troubleshooting

### Build falhou
Verifique logs em https://github.com/robertof1lho/hx/actions
- Erro de compilação? Verifique `bun run check` localmente
- Erro de sign? Verifique sistema de arquivos

### NPM publish falhou
- [ ] NPM_TOKEN configurado em Settings > Secrets
- [ ] Versão já publicada? Delete e tente novamente
- [ ] Arquivo `.npmrc` correto?

### Homebrew formula desatualizada
Run manualmente:
```bash
cd formula
# Atualiza checksums de manifesto
source ../dist/release/.homebrew-checksums-VERSION
sed -i "s/SHA256.*//" hx.rb
```

## Changelog automático

Para gerar changelog a partir de commits:

```bash
# Com conventional-commits
npm install -g conventional-changelog-cli
conventional-changelog -p angular -i CHANGELOG.md -s
```

## Notas de segurança

- Versione sempre com tags
- Mantenha checksums versionados
- Documente breaking changes
- Avise mailinglist para releases importantes

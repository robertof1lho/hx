#!/usr/bin/env bash
# Release sem GitHub Actions: repete à mão os passos de .github/workflows/release.yml, para quando
# o Actions não roda (cobrança bloqueada). A versão vem do package.json; a tag é v<versão>.
#
#   scripts/release-manual.sh build    # check, binários (build:all), pacote do harness, manifesto, notas
#   scripts/release-manual.sh github   # release no repo privado robertof1lho/hx (cria a tag no HEAD)
#   scripts/release-manual.sh mirror   # mesma release no repo público robertof1lho/hx-releases
#   scripts/release-manual.sh npm      # publica @robertof1lho/hx (precisa de `npm login`; pede 2FA)
#
# Rode na ordem: o postinstall do pacote npm baixa o binário de hx-releases, então o npm vem por
# último. Os passos github e mirror são idempotentes (release existente recebe os assets com
# --clobber); o npm não é (unpublish bloqueado após 72h).
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(node -p 'require("./package.json").version')
TAG="v$VERSION"
PRIVADO=robertof1lho/hx
PUBLICO=robertof1lho/hx-releases
ASSETS=(dist/build/hx-* "dist/release/CHECKSUMS-$VERSION.txt" "dist/release/manifest-$VERSION.json")
flags=()
if [[ "$VERSION" == *-* ]]; then flags+=(--prerelease); fi

falha() { echo "❌ $*" >&2; exit 1; }

conferir_build() {
  for f in "${ASSETS[@]}"; do [ -f "$f" ] || falha "falta $f: rode '$0 build' antes"; done
}

publicar() { # <repo> <arquivo de notas>
  if gh release view "$TAG" --repo "$1" > /dev/null 2>&1; then
    gh release upload "$TAG" "${ASSETS[@]}" --repo "$1" --clobber
  else
    local alvo=()
    if [ "$1" = "$PRIVADO" ]; then alvo=(--target "$(git rev-parse HEAD)"); fi
    gh release create "$TAG" "${ASSETS[@]}" --repo "$1" --title "hx $VERSION" \
      --notes-file "$2" "${alvo[@]}" "${flags[@]}"
  fi
}

case "${1:-}" in
  build)
    [ -z "$(git status --porcelain)" ] || falha "árvore com mudanças: o binário levaria código fora do commit"
    bun run check
    rm -rf dist
    bun run build:all
    mkdir -p dist/build
    cp dist/hx-linux-x64 dist/hx-linux-arm64 dist/hx-windows-x64.exe dist/build/
    node scripts/package-harness.mjs "$TAG" --out dist/build
    rm -f dist/build/hx-harness-*.sha256
    GITHUB_REPOSITORY=$PRIVADO node scripts/generate-release-manifest.mjs "$VERSION"
    (cd dist/build && sha256sum -c --ignore-missing "../release/CHECKSUMS-$VERSION.txt")
    cat > dist/release-notes.md << EOF
# hx v$VERSION

## Instalação

Executáveis compilados para Linux (x64/ARM64) e Windows (x64), sem precisar de Bun
(ADR-0027); não há binários para macOS. Os binários também estão no repositório
público https://github.com/$PUBLICO (download sem token).

### NPM
\`\`\`bash
npm install -g @robertof1lho/hx
\`\`\`

### Download direto
https://github.com/$PUBLICO/releases/tag/$TAG

## Binários disponíveis

- **Linux** (x86-64): \`hx-linux-x64\`
- **Linux** (ARM64): \`hx-linux-arm64\`
- **Windows** (x86-64): \`hx-windows-x64.exe\`
- **Harness** (\`hx init\`/\`hx upgrade\`): \`hx-harness-$TAG.tar.gz\`

## Verificar integridade

\`\`\`bash
curl -fLO https://github.com/$PUBLICO/releases/download/$TAG/CHECKSUMS-$VERSION.txt
sha256sum -c --ignore-missing CHECKSUMS-$VERSION.txt
\`\`\`
EOF
    cat > dist/mirror-notes.md << EOF
Binários do hx $TAG (Linux x64/ARM64, Windows x64), sem precisar de Bun.

- npm: \`npm install -g @robertof1lho/hx\`
- Download direto: baixe o binário da sua plataforma abaixo e confira com
  \`sha256sum -c --ignore-missing CHECKSUMS-$VERSION.txt\`.
- Harness de projeto: \`hx init\` / \`hx upgrade $TAG\` baixam daqui, sem token.
EOF
    ./dist/build/hx-linux-x64 version
    echo "✅ build de $TAG em dist/build e dist/release"
    ;;
  github)
    conferir_build
    publicar "$PRIVADO" dist/release-notes.md
    ;;
  mirror)
    conferir_build
    publicar "$PUBLICO" dist/mirror-notes.md
    ;;
  npm)
    [[ "$VERSION" != *-* ]] || falha "prerelease não vai ao npm (versão queimada para sempre)"
    curl -fsIL -o /dev/null "https://github.com/$PUBLICO/releases/download/$TAG/hx-linux-x64" \
      || falha "$TAG não está em $PUBLICO: o postinstall daria 404; rode '$0 mirror' antes"
    npm whoami > /dev/null || falha "sem sessão no npm: rode 'npm login'"
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    cp -r npm-wrapper/. "$tmp"
    (cd "$tmp" && npm version "$VERSION" --no-git-tag-version --allow-same-version > /dev/null \
      && npm publish --access public)
    ;;
  *)
    sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac

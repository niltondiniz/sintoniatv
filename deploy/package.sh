#!/usr/bin/env bash
set -euo pipefail
[[ ${1:-} =~ ^[a-f0-9]{40}$ ]] || { echo 'Informe o SHA completo do commit.' >&2; exit 1; }
[[ -n ${2:-} ]] || { echo 'Informe o caminho absoluto do pacote.' >&2; exit 1; }
[[ $2 == /* ]] || { echo 'O caminho do pacote precisa ser absoluto.' >&2; exit 1; }
cd "$(dirname "$0")/.."
test -f dist/admin/index.html
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
# Lista explícita: .env, SQLite, backups e dependências de desenvolvimento ficam fora.
cp -R app server scripts assets "$stage/"
mkdir -p "$stage/dist"
cp -R dist/admin "$stage/dist/"
cp package.json package-lock.json "$stage/"
printf '%s\n' "$1" > "$stage/REVISION"
npm ci --prefix "$stage" --omit=dev --ignore-scripts --no-audit --no-fund
tar -C "$stage" -czf "$2" app server scripts assets dist node_modules package.json package-lock.json REVISION
echo "Pacote criado: $2"

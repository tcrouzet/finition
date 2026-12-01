#!/bin/bash
# À lancer avec bash release.sh depuis la racine, ou par
# son chemin depuis un autre dossier (gh déduit le repo du remote origin).
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

REPOSITORY=$(gh repo view --json nameWithOwner,defaultBranchRef)
REPO=$(jq -er '.nameWithOwner' <<< "$REPOSITORY")
BRANCH=$(jq -er '.defaultBranchRef.name' <<< "$REPOSITORY")
[ "$(git branch --show-current)" = "$BRANCH" ] || { echo "Lance release.sh depuis la branche par défaut : $BRANCH" >&2; exit 1; }

npx --no-install jiti scripts/toolbox.ts

RESOURCE_ASSETS_DIR=$(mktemp -d "${TMPDIR:-/tmp}/finition-resources.XXXXXX")
trap 'rm -rf -- "$RESOURCE_ASSETS_DIR"' EXIT
npm run resources -- "$RESOURCE_ASSETS_DIR"
npm run typecheck
npm run lint
npx --no-install jiti scripts/check-structure.ts
npm run build

git add .
if ! git diff --cached --quiet; then
  current_date=$(date +"%Y-%m-%d %H:%M:%S")
  git commit -m "sync before new release $current_date"
fi
git push -u origin "$BRANCH"

# Arbre propre exigé (le script commite lui-même le bump)
[ -z "$(git status --porcelain)" ] || { echo "Arbre git non propre" >&2; exit 1; }

# Incrément automatique du patch : 0.5.0 -> 0.5.1
CURRENT=$(jq -r '.version' manifest.json)
TAG="${CURRENT%.*}.$(( ${CURRENT##*.} + 1 ))"
MIN_APP=$(jq -r '.minAppVersion' manifest.json)

jq --arg v "$TAG" '.version = $v' manifest.json > manifest.tmp && mv manifest.tmp manifest.json
npm version "$TAG" --no-git-tag-version --ignore-scripts
[ -f versions.json ] && jq --arg v "$TAG" --arg m "$MIN_APP" '. + {($v): $m}' versions.json > versions.tmp && mv versions.tmp versions.json

# La CI construit et atteste les fichiers du tag ; aucun main.js local n’est téléversé.

git add .
git commit -m "sync $TAG"
git push -u origin "$BRANCH"

PUBLISHED=$(gh api "repos/$REPO/contents/manifest.json" --jq '.content | @base64d | fromjson')
jq -en --slurpfile local manifest.json --argjson published "$PUBLISHED" '$local[0] == $published' >/dev/null \
  || { echo "Publication arrêtée : le manifest GitHub diffère du manifest de la release." >&2; exit 1; }

# Le tag déclenche la construction et la publication par GitHub Actions.
git tag "$TAG"
git push origin "$TAG"
printf 'Release %s confiée à GitHub Actions : https://github.com/%s/actions\n' "$TAG" "$REPO"

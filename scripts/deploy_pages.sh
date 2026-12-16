#!/bin/bash
# Publish demo/ (minus tests) to the gh-pages branch of origin. Needs push access; uses a throwaway clone.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REMOTE="${DEPLOY_REMOTE:-$(git -C "$ROOT" remote get-url origin)}"   # CI passes a token URL
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
"$ROOT/scripts/assemble_pages.sh" "$T"
cd "$T" && git init -q -b gh-pages && git add -A
git -c user.name="${GIT_AUTHOR_NAME:-$(git -C "$ROOT" config user.name)}" -c user.email="${GIT_AUTHOR_EMAIL:-$(git -C "$ROOT" config user.email)}" commit -q -m "Deploy demo from $(git -C "$ROOT" rev-parse --short HEAD)"
git push -q --force "$REMOTE" gh-pages
echo "deployed gh-pages from $(git -C "$ROOT" rev-parse --short HEAD)"

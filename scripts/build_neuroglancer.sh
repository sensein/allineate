#!/bin/bash
# Build the standalone Neuroglancer client from a pinned commit into build/ng-dist (about 5 MB without source maps).
# Needs Node >= 22.18. Output is NOT committed to main; assemble_pages.sh puts it on the Pages branch under /ng/.
# scripts/neuroglancer/annotation-to-json.patch is applied to the source (issue #95): restoring a layer list can save the
# state to the URL hash halfway through (the hash update runs inside a change event once its timer is overdue, i.e. on a busy
# main thread), and an annotation layer that is not restored yet then throws in toJSON; Neuroglancer deletes the layer
# whose restore raised the change, so opening a shared link or editing the layer list could silently lose a layer (in the
# tests, the image layer).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PIN="${NG_COMMIT:-547848a}"; SRC="${NG_SRC:-$ROOT/build/ng-src}"
PATCH="$ROOT/scripts/neuroglancer/annotation-to-json.patch"
[ -d "$SRC/.git" ] || git clone -q https://github.com/google/neuroglancer "$SRC"
git -C "$SRC" fetch -q --depth 1 origin "$PIN" 2>/dev/null || git -C "$SRC" fetch -q origin
git -C "$SRC" checkout -q --force "$PIN"   # the pinned tree as committed: a patch applied by an earlier run is discarded
if ! git -C "$SRC" apply --check "$PATCH"; then
  echo "error: scripts/neuroglancer/annotation-to-json.patch does not apply to neuroglancer $PIN; update the patch with the pin" >&2; exit 1
fi
git -C "$SRC" apply "$PATCH"
(cd "$SRC" && npm ci --no-audit --no-fund --loglevel=error && npm run build -- --output "$ROOT/build/ng-dist")
echo "built neuroglancer $PIN with annotation-to-json.patch -> $ROOT/build/ng-dist"

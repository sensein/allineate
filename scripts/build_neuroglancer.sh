#!/bin/bash
# Build the standalone Neuroglancer client from a pinned commit into build/ng-dist, or $NG_DIST, which the build empties
# first (about 5 MB without source maps). Needs Node >= 22.18. Output is NOT committed to main; assemble_pages.sh puts it
# in the site under /ng/. Three patches in scripts/neuroglancer/ are applied, and the build stops if one does not apply
# (update it with the pin):
#   annotation-to-json.patch, to the source (issue #95): restoring a layer list can save the state to the URL hash halfway
#     through (the hash update runs inside a change event once its timer is overdue, i.e. on a busy main thread), and an
#     annotation layer that is not restored yet then threw in toJSON; Neuroglancer deletes the layer whose restore raised
#     the change, so opening a shared link or editing the layer list could silently lose a layer (in the tests, the image).
#   no-eval.patch, to the source, and numcodecs-no-eval.patch, to node_modules after npm ci (issue #94): the pinned source
#     and its numcodecs dependency make code from strings (Function), which the site's Content Security Policy refuses.
# The build also stops if the patched code does not give the same bytes as the unpatched code or makes code from strings
# when run (scripts/neuroglancer/no_eval_test.mjs), or if a built chunk still uses Function or eval outside the known
# fallbacks (scripts/check_ng_eval.mjs). $NG_SRC is a build checkout: an earlier run's patches and untracked files in it
# are discarded.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PIN="${NG_COMMIT:-547848a}"; SRC="${NG_SRC:-$ROOT/build/ng-src}"
OUT="${NG_DIST:-$ROOT/build/ng-dist}"; ANNOTATION_PATCH="$ROOT/scripts/neuroglancer/annotation-to-json.patch"
PATCH="$ROOT/scripts/neuroglancer/no-eval.patch"; DEPS_PATCH="$ROOT/scripts/neuroglancer/numcodecs-no-eval.patch"
[ -d "$SRC/.git" ] || git clone -q https://github.com/google/neuroglancer "$SRC"
git -C "$SRC" fetch -q --depth 1 origin "$PIN" 2>/dev/null || git -C "$SRC" fetch -q origin
git -C "$SRC" checkout -q --force "$PIN" && git -C "$SRC" clean -q -fd   # the pinned tree as committed (ignored files stay)
if ! git -C "$SRC" apply --check "$ANNOTATION_PATCH"; then
  echo "error: scripts/neuroglancer/annotation-to-json.patch does not apply to neuroglancer $PIN; update it with the pin" >&2; exit 1
fi
git -C "$SRC" apply "$ANNOTATION_PATCH"
if ! git -C "$SRC" apply --check "$PATCH"; then
  echo "error: scripts/neuroglancer/no-eval.patch does not apply to neuroglancer $PIN; update it with the pin" >&2; exit 1
fi
git -C "$SRC" apply "$PATCH"
(cd "$SRC" && npm ci --no-audit --no-fund --loglevel=error)
if ! git -C "$SRC" apply --check "$DEPS_PATCH"; then
  echo "error: scripts/neuroglancer/numcodecs-no-eval.patch does not apply to neuroglancer $PIN's numcodecs; update it" >&2; exit 1
fi
git -C "$SRC" apply "$DEPS_PATCH"
node "$ROOT/scripts/neuroglancer/no_eval_test.mjs" "$SRC"
(cd "$SRC" && npm run build -- --output "$OUT")
node "$ROOT/scripts/check_ng_eval.mjs" "$OUT"
echo "built neuroglancer $PIN with annotation-to-json.patch, no-eval.patch and numcodecs-no-eval.patch -> $OUT"

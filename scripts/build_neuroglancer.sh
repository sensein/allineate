#!/bin/bash
# Build the standalone Neuroglancer client from a pinned commit into build/ng-dist, or $NG_DIST, which the build empties
# first (about 5 MB without source maps). Needs Node >= 22.18. Output is NOT committed to main; assemble_pages.sh puts it
# in the site under /ng/. Two patches in scripts/neuroglancer/ are applied to the source; the build stops if one does not
# apply (update it with the pin):
#   annotation-to-json.patch (issue #95): restoring a layer list can save the state to the URL hash halfway through (the
#     hash update runs inside a change event once its timer is overdue, i.e. on a busy main thread), and an annotation
#     layer that is not restored yet then threw in toJSON; Neuroglancer deletes the layer whose restore raised the change,
#     so opening a shared link or editing the layer list could silently lose a layer (in the tests, the image layer).
#   no-eval.patch (issue #94): the pinned source makes code from strings (new Function), which the site's Content Security
#     Policy refuses. The build also stops if the patched code does not give the same bytes as the generated code
#     (scripts/neuroglancer/no_eval_test.mjs), or if a built chunk still calls Function( or eval( outside the known
#     fallbacks (scripts/check_ng_eval.mjs).
# $NG_SRC is a build checkout: an earlier run's patches and untracked files in it are discarded.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; PIN="${NG_COMMIT:-547848a}"; SRC="${NG_SRC:-$ROOT/build/ng-src}"
OUT="${NG_DIST:-$ROOT/build/ng-dist}"; PATCHES=(annotation-to-json.patch no-eval.patch)
[ -d "$SRC/.git" ] || git clone -q https://github.com/google/neuroglancer "$SRC"
git -C "$SRC" fetch -q --depth 1 origin "$PIN" 2>/dev/null || git -C "$SRC" fetch -q origin
git -C "$SRC" checkout -q --force "$PIN" && git -C "$SRC" clean -q -fd   # the pinned tree as committed (ignored files stay)
for p in "${PATCHES[@]}"; do
  if ! git -C "$SRC" apply --check "$ROOT/scripts/neuroglancer/$p"; then
    echo "error: scripts/neuroglancer/$p does not apply to neuroglancer $PIN; update the patch with the pin" >&2; exit 1
  fi
  git -C "$SRC" apply "$ROOT/scripts/neuroglancer/$p"
done
(cd "$SRC" && npm ci --no-audit --no-fund --loglevel=error)
node "$ROOT/scripts/neuroglancer/no_eval_test.mjs" "$SRC"
(cd "$SRC" && npm run build -- --output "$OUT")
node "$ROOT/scripts/check_ng_eval.mjs" "$OUT"
echo "built neuroglancer $PIN with ${PATCHES[*]} -> $OUT"

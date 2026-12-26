#!/bin/bash
# Build the standalone Neuroglancer client from a pinned commit into build/ng-dist, or $NG_DIST, which the build empties
# first (about 5 MB without source maps). Needs Node >= 22.18. Output is NOT committed to main; assemble_pages.sh puts it
# in the site under /ng/.
#   scripts/build_neuroglancer.sh                fetch the pinned commit into $NG_SRC, verify it, patch, install, build
#   scripts/build_neuroglancer.sh --fetch-only   fetch and verify only (CI then keys its cache on Neuroglancer's lock file)
# The pin is a full commit SHA, set here and nowhere else (bumping it: docs/dev/PINS.md). NG_COMMIT may override it to try
# a bump; it must be a full SHA too. $NG_SRC is a build checkout: the pinned commit is checked out over it and its
# untracked files are removed (ignored ones such as node_modules stay); then HEAD must be that commit and the tree clean,
# or nothing is built. npm ci runs with --ignore-scripts: no install script of Neuroglancer's dependency tree runs.
# Seven patches in scripts/neuroglancer/ are applied, and the build stops if one does not apply (update it with the pin):
#   annotation-to-json.patch, to the source (issue #95): restoring a layer list can save the state to the URL hash halfway
#     through (the hash update runs inside a change event once its timer is overdue, i.e. on a busy main thread), and an
#     annotation layer that is not restored yet then threw in toJSON; Neuroglancer deletes the layer whose restore raised
#     the change, so opening a shared link or editing the layer list could silently lose a layer (in the tests, the image).
#   no-eval.patch, to the source, and numcodecs-no-eval.patch, to node_modules after npm ci (issue #94): the pinned source
#     and its numcodecs dependency make code from strings (Function), which the site's Content Security Policy refuses.
#   zarr3-jpegxl.patch, to the source (issue #242): the pinned source reads JPEG XL in precomputed volumes only; with the
#     patch also in Zarr v3 arrays, decoded by the browser when it can and by Neuroglancer's WebAssembly decoder otherwise, and
#     crc32c checksums are compared.
#   scale-bar.patch, to the source: the box behind the scale bar is darker, so that its text can be read on a white background.
#   server-error-retry.patch, to the source (issue #445): a block that got a server error (500, 502) is read again, 5 tries in all.
#   dropped-requests.patch, to the source (issue #279): a request that is aborted is told to the site's service worker.
# The build also stops if the patched code does not give the same bytes as the unpatched code or makes code from strings
# when run (scripts/neuroglancer/no_eval_test.mjs), or if a built chunk still uses Function or eval outside the known
# fallbacks (scripts/check_ng_eval.mjs).
# For the weekly test against the newest commit (.github/workflows/upstream.yml): NG_STAGE_FILE names a file that holds the
# step that runs now, so after a failure the one that failed; NG_SKIP_PATCHES names patches to leave out (space between), to
# try an upstream pull request that does the same.
set -euo pipefail
NG_COMMIT="${NG_COMMIT:-547848ac653071f5b0d4600d18d6117bb1eb0967}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; SRC="${NG_SRC:-$ROOT/build/ng-src}"; OUT="${NG_DIST:-$ROOT/build/ng-dist}"
REMOTE="${NG_REMOTE:-https://github.com/google/neuroglancer}"
ANNOTATION_PATCH="$ROOT/scripts/neuroglancer/annotation-to-json.patch"; PATCH="$ROOT/scripts/neuroglancer/no-eval.patch"
JXL_PATCH="$ROOT/scripts/neuroglancer/zarr3-jpegxl.patch"; DEPS_PATCH="$ROOT/scripts/neuroglancer/numcodecs-no-eval.patch"
SCALE_PATCH="$ROOT/scripts/neuroglancer/scale-bar.patch"; RETRY_PATCH="$ROOT/scripts/neuroglancer/server-error-retry.patch"
DROPPED_PATCH="$ROOT/scripts/neuroglancer/dropped-requests.patch"
die() { echo "build_neuroglancer: $*" >&2; exit 1; }
stage() { [ -z "${NG_STAGE_FILE:-}" ] || printf '%s\n' "$1" >"$NG_STAGE_FILE"; }   # the step that runs now

# 1. the pinned commit, checked out over whatever an earlier run left, and verified
stage fetch
[[ "$NG_COMMIT" =~ ^[0-9a-f]{40}$ ]] || die "NG_COMMIT must be a full 40-character commit SHA, not '$NG_COMMIT'"
if [ ! -d "$SRC/.git" ]; then git init -q "$SRC" && git -C "$SRC" remote add origin "$REMOTE"; fi
git -C "$SRC" fetch -q --depth 1 origin "$NG_COMMIT" 2>/dev/null || git -C "$SRC" fetch -q origin
git -C "$SRC" -c advice.detachedHead=false checkout -q --force --detach "$NG_COMMIT" || die "cannot check out $NG_COMMIT in $SRC"
git -C "$SRC" clean -q -fd   # an earlier run's untracked files; its patches to tracked files went with checkout --force
head="$(git -C "$SRC" rev-parse HEAD)"
[ "$head" = "$NG_COMMIT" ] || die "$SRC is at $head, not the pinned $NG_COMMIT"
[ -z "$(git -C "$SRC" status --porcelain --untracked-files=no)" ] || die "$SRC has local changes to tracked files"
echo "neuroglancer source at the pinned commit $head"
if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "commit=$head" >> "$GITHUB_OUTPUT"; fi
if [ "${1:-}" = "--fetch-only" ]; then exit 0; fi

# 2. the source patches, the install without install scripts, the patch to the installed numcodecs
apply_patch() {   # $1 the patch, $2 what it belongs to (said when it does not apply)
  local name; name="$(basename "$1")"
  if [[ " ${NG_SKIP_PATCHES:-} " == *" $name "* ]]; then echo "left out: $name (NG_SKIP_PATCHES)"; return; fi
  stage "patch $name"
  git -C "$SRC" apply --check "$1" || die "scripts/neuroglancer/$name does not apply to $2; update it with the pin"
  git -C "$SRC" apply "$1"
}
apply_patch "$ANNOTATION_PATCH" "$head"
apply_patch "$PATCH" "$head"
apply_patch "$JXL_PATCH" "$head"
apply_patch "$SCALE_PATCH" "$head"
apply_patch "$RETRY_PATCH" "$head"
apply_patch "$DROPPED_PATCH" "$head"
stage install
(cd "$SRC" && npm ci --ignore-scripts --no-audit --no-fund --loglevel=error)
apply_patch "$DEPS_PATCH" "$head's numcodecs"

# 3. the patched code against the unpatched code, the build, and its chunks
stage "byte checks"
node "$ROOT/scripts/neuroglancer/no_eval_test.mjs" "$SRC"
stage build
(cd "$SRC" && npm run build -- --output "$OUT")
stage "code from strings"
node "$ROOT/scripts/check_ng_eval.mjs" "$OUT"
stage "done"
echo "built neuroglancer $head with the patches in scripts/neuroglancer/${NG_SKIP_PATCHES:+ but $NG_SKIP_PATCHES} -> $OUT"

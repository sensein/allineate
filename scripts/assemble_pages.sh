#!/bin/bash
# Assemble the GitHub Pages tree into $1: demo/ (without tests), the pinned third-party runtimes under vendor/ (needs node and
# the network, or a filled $VENDOR_CACHE) and, if built, Neuroglancer under ng/ with our hook (and the scripts that run before
# Neuroglancer: the page token, and ng-early.js, the early state guard) injected.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; OUT="$1"; NG="${NG_DIST:-$ROOT/build/ng-dist}"
"$ROOT/scripts/sync_browser_py.sh" >/dev/null
mkdir -p "$OUT" && cp -r "$ROOT/demo/." "$OUT/" && rm -rf "$OUT/test" && touch "$OUT/.nojekyll"
# Pyodide and onnxruntime-web, served from vendor/<name>/<version>/: each file is refused unless it matches its pin (demo/vendor/runtime.js)
node "$ROOT/scripts/vendor_runtime.mjs" "$OUT"
# lists of anatomical terms for reviews (#288), made from the published ontologies that scripts/terms.lock.json pins; without the
# network the site has none, and the page then takes names as free text only
python3 "$ROOT/scripts/build_terms.py" "$OUT" ${VENDOR_CACHE:+--cache "$VENDOR_CACHE/terms"}
# which version of the page this is: a review says it in its answers (#288)
printf '{"commit":"%s"}\n' "$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo "${GITHUB_SHA:-unknown}")" > "$OUT/version.json"
if [ -d "$NG" ]; then
  mkdir -p "$OUT/ng" && rsync -a --exclude='*.map' "$NG/" "$OUT/ng/"
  node "$ROOT/scripts/check_ng_eval.mjs" --quiet "$OUT/ng"   # fails if a chunk makes code from strings (#94)
  # the page-token script in <head>, before Neuroglancer's scripts (issue #73; fails without a <head> tag), and the hook
  python3 "$ROOT/scripts/inject_ng_scripts.py" "$OUT/ng/index.html"
  # the early state guard before the first script (issue #69): its hashchange listener must be the window's first
  python3 - "$OUT/ng/index.html" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
early = '<script src="../ng-early.js"></script>'   # before Neuroglancer's scripts: keeps hash changes from it (issue #69)
if early not in s:
    i = s.find('<script')
    s = s[:i] + early + s[i:] if i >= 0 else early + s
open(p, 'w').write(s)
PY
  node "$ROOT/scripts/inject_csp.mjs" "$OUT/ng/index.html" ng   # CSP + referrer <meta> first in <head>, before Neuroglancer's scripts
  node "$ROOT/scripts/check_ng_index.mjs" "$OUT/ng/index.html"   # that order, early scripts once before Neuroglancer's, one hook
  echo "assembled with Neuroglancer under ng/ ($(du -sh "$OUT/ng" | cut -f1))"
else echo "assembled without Neuroglancer (run scripts/build_neuroglancer.sh)"; fi

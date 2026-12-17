#!/bin/bash
# Assemble the GitHub Pages tree into $1: demo/ (without tests), the pinned third-party runtimes under vendor/ (needs node and
# the network, or a filled $VENDOR_CACHE) and, if built, Neuroglancer under ng/ with our hook (and the page-token script that
# runs before Neuroglancer) injected.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; OUT="$1"; NG="${NG_DIST:-$ROOT/build/ng-dist}"
"$ROOT/scripts/sync_browser_py.sh" >/dev/null
mkdir -p "$OUT" && cp -r "$ROOT/demo/." "$OUT/" && rm -rf "$OUT/test" && touch "$OUT/.nojekyll"
# Pyodide and onnxruntime-web, served from vendor/<name>/<version>/: each file is refused unless it matches its pin (demo/vendor/runtime.js)
node "$ROOT/scripts/vendor_runtime.mjs" "$OUT"
if [ -d "$NG" ]; then
  mkdir -p "$OUT/ng" && rsync -a --exclude='*.map' "$NG/" "$OUT/ng/"
  node "$ROOT/scripts/check_ng_eval.mjs" --quiet "$OUT/ng"   # fails if a chunk makes code from strings (#94)
  python3 - "$OUT/ng/index.html" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
hook = '<script type="module" src="../ng-hook.js"></script>'
if hook not in s: s = s.replace('</body>', hook + '</body>', 1) if '</body>' in s else s + hook
# before Neuroglancer's scripts: this page's token, and the link in the hash pointed at it (issue #73)
token = '<script src="../ng-token.js"></script>'
if token not in s: s = s.replace('<head>', '<head>' + token, 1) if '<head>' in s else token + s
open(p, 'w').write(s)
PY
  node "$ROOT/scripts/inject_csp.mjs" "$OUT/ng/index.html" ng   # CSP + referrer <meta> first in <head>, before Neuroglancer's scripts
  node "$ROOT/scripts/check_ng_index.mjs" "$OUT/ng/index.html"   # that order, early scripts once before Neuroglancer's, one hook
  echo "assembled with Neuroglancer under ng/ ($(du -sh "$OUT/ng" | cut -f1))"
else echo "assembled without Neuroglancer (run scripts/build_neuroglancer.sh)"; fi

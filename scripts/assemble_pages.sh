#!/bin/bash
# Assemble the GitHub Pages tree into $1: the page (packages/app/site/), its data from datasets/, the pinned third-party runtimes under vendor/ (needs node and
# the network, or a filled $VENDOR_CACHE) and, if built, Neuroglancer under ng/ with our hook (and the scripts that run before
# Neuroglancer: the page token, and ng-early.js, the early state guard) injected.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; OUT="$1"; NG="${NG_DIST:-$ROOT/build/ng-dist}"
[ -d "$ROOT/node_modules" ] || { echo "the page is built from packages/: run 'npm ci --ignore-scripts' in $ROOT first" >&2; exit 1; }
node "$ROOT/scripts/build.mjs" >/dev/null   # the built modules in packages/app/site/ are not in the repository
"$ROOT/scripts/sync_browser_py.sh" >/dev/null
mkdir -p "$OUT" && cp -r "$ROOT/packages/app/site/." "$OUT/" && touch "$OUT/.nojekyll"
# data of the datasets, served next to the page: the lists and small pictures of Explore, and the light of the slabs of 000108
mkdir -p "$OUT/collections" && cp -r "$ROOT/datasets/collections/." "$OUT/collections/"
mkdir -p "$OUT/illumination" && cp -r "$ROOT/datasets/000108/illumination/." "$OUT/illumination/"
# Pyodide and onnxruntime-web, served from vendor/<name>/<version>/: each file is refused unless it matches its pin (packages/app/site/vendor/runtime.js)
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
  # the early state guard before the first script (issue #69): its hashchange listener must be the window's first. It lies next to
  # the page, as Neuroglancer's scripts do: at an address with a doubled slash (ng//index.html), "../" leads elsewhere, and
  # Neuroglancer would run without it (issue #120). The copy one directory up is for pages still in a browser's cache.
  cp "$OUT/ng-early.js" "$OUT/ng/ng-early.js"
  python3 - "$OUT/ng/index.html" <<'PY'
import os, re, sys
p = sys.argv[1]; s = open(p).read()
early = '<script src="ng-early.js"></script>'   # before Neuroglancer's scripts: keeps hash changes from it (issue #69)
if early not in s:
    i = s.find('<script')
    s = s[:i] + early + s[i:] if i >= 0 else early + s
open(p, 'w').write(s)
# Neuroglancer's main script starts only when that guard has run: a guard that did not load must not mean an unchecked link (issue #120)
need = ('if(!self.__hwHashGate){document.body.textContent="This page did not load completely, so nothing was opened. Reload it to try again.";'
        'throw new Error("ng-early.js did not run")}\n')
for name in re.findall(r'<script[^>]* src="(main(?:\.[0-9a-f]+)?\.js)"', s):
    f = os.path.join(os.path.dirname(p), name); js = open(f, encoding='utf-8').read()
    if not js.startswith(need):
        open(f, 'w', encoding='utf-8').write(need + js)
PY
  node "$ROOT/scripts/inject_csp.mjs" "$OUT/ng/index.html" ng   # CSP + referrer <meta> first in <head>, before Neuroglancer's scripts
  node "$ROOT/scripts/check_ng_index.mjs" "$OUT/ng/index.html"   # that order, early scripts once before Neuroglancer's, one hook
  echo "assembled with Neuroglancer under ng/ ($(du -sh "$OUT/ng" | cut -f1))"
else echo "assembled without Neuroglancer (run scripts/build_neuroglancer.sh)"; fi

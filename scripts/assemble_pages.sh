#!/bin/bash
# Assemble the GitHub Pages tree into $1: demo/ (without tests) and, if built, Neuroglancer under ng/ with our hook (and the
# page-token script that runs before Neuroglancer) injected.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; OUT="$1"; NG="${NG_DIST:-$ROOT/build/ng-dist}"
"$ROOT/scripts/sync_browser_py.sh" >/dev/null
mkdir -p "$OUT" && cp -r "$ROOT/demo/." "$OUT/" && rm -rf "$OUT/test" && touch "$OUT/.nojekyll"
if [ -d "$NG" ]; then
  mkdir -p "$OUT/ng" && rsync -a --exclude='*.map' "$NG/" "$OUT/ng/"
  # the page-token script first in <head>, before Neuroglancer's scripts (issue #73; fails without a <head> tag), and the hook
  python3 "$ROOT/scripts/inject_ng_scripts.py" "$OUT/ng/index.html"
  echo "assembled with Neuroglancer under ng/ ($(du -sh "$OUT/ng" | cut -f1))"
else echo "assembled without Neuroglancer (run scripts/build_neuroglancer.sh)"; fi

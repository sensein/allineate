#!/bin/bash
# Copy allineate/labels.py (numpy only) into demo/py/allineate so the browser (Pyodide) can import it.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/demo/py/allineate" && : > "$ROOT/demo/py/allineate/__init__.py"
cp "$ROOT/src/allineate/labels.py" "$ROOT/demo/py/allineate/labels.py"
echo "synced browser python modules"

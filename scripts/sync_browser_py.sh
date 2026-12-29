#!/bin/bash
# Copy allineate/labels.py (numpy only) into packages/app/site/py/allineate so the browser (Pyodide) can import it.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/packages/app/site/py/allineate" && : > "$ROOT/packages/app/site/py/allineate/__init__.py"
cp "$ROOT/src/allineate/labels.py" "$ROOT/packages/app/site/py/allineate/labels.py"
echo "synced browser python modules"

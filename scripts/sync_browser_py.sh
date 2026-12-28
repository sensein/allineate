#!/bin/bash
# Copy hwseg/labels.py (numpy only) into demo/py/hwseg so the browser (Pyodide) can import it.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/demo/py/hwseg" && : > "$ROOT/demo/py/hwseg/__init__.py"
cp "$ROOT/src/hwseg/labels.py" "$ROOT/demo/py/hwseg/labels.py"
echo "synced browser python modules"

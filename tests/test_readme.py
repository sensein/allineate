"""The README's model table must say what the registry says (issue #7): every menu model that is stable or experimental
appears with its status, and nothing else does. docs/models/STATUS.md is generated from the same registry (see
tests/test_registry.py), so this keeps the README in step with the status page."""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ROW = re.compile(r"^\| `(?P<id>[a-z0-9_]+)` \| (?P<status>stable|experimental|retired) \|", re.MULTILINE)


def test_readme_model_table_matches_registry():
    registry = json.loads((ROOT / "packages/app/site/models/registry.json").read_text())
    want = {m["id"]: m["status"] for m in registry["models"] if m["role"] == "menu" and m["status"] in ("stable", "experimental")}
    got = {m["id"]: m["status"] for m in ROW.finditer((ROOT / "README.md").read_text())}
    assert got == want, f"README model table {got} != registry {want}: update the table in README.md"


def test_readme_links_resolve():
    """Relative links in the README point at files that exist."""
    targets = re.findall(r"\]\(([^)#\s]+)", (ROOT / "README.md").read_text())
    missing = [t for t in targets if not t.startswith(("http:", "https:", "mailto:")) and not (ROOT / t).exists()]
    assert not missing, f"links to missing files: {missing}"

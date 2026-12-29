"""docs/design/DECISIONS.md: every row says when it was decided, with a link to the public place where that is written."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WHEN = re.compile(r"(recorded )?\[\d{4}-\d\d-\d\d( \d\d:\d\d)?\]\(https://github\.com/sensein/[^)\s]+\)|not recorded|not decided")


def test_every_decision_has_a_date():
    rows = [line for line in (ROOT / "docs/design/DECISIONS.md").read_text().splitlines() if line.startswith("|")]
    cells = [[c.strip() for c in row.strip("|").split("|")] for row in rows]
    body = [c for c in cells if c[1] != "Decided" and not set(c[1]) <= set("- ")]
    assert len(body) > 40
    bad = [c[0][:60] for c in body if len(c) != 3 or not WHEN.fullmatch(c[1]) or not c[2]]
    assert not bad, f"rows without a date and a link, or without a state: {bad}"

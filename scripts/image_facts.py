#!/usr/bin/env python3
"""Pixel sizes measured on images of the archive -> packages/app/site/open-data.json, which "Open data" reads (issue #269).

The file also holds the examples of the dialog; they are kept as they are. Images the source calls doubtful are left out.

    python scripts/image_facts.py docs/models/runs/alignment/transforms.json --how "measured on the ruled mat in the photo"
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "packages" / "app" / "site" / "open-data.json"


def pixel_sizes(doc: dict) -> dict[str, list[float]]:
    """Asset id -> um per stored pixel (across, down)."""
    return {s["photo"]: [round(1000 * v, 2) for v in s["mm_per_px"]]
            for s in doc["sections"].values() if "doubtful" not in s}


def main() -> None:
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    a.add_argument("source", type=Path)
    a.add_argument("--how", required=True, help="how the sizes are known, in words for the person")
    o = a.parse_args()
    d = json.loads(OUT.read_text())
    d["pixel_sizes"] = [{"how": o.how, "source": o.source.as_posix(), "assets": pixel_sizes(json.loads(o.source.read_text()))}]
    lines = json.dumps(d, indent=1, ensure_ascii=False)
    for v in d["pixel_sizes"][0]["assets"].values():   # one line per image
        lines = lines.replace("[\n     %s,\n     %s\n    ]" % (json.dumps(v[0]), json.dumps(v[1])), json.dumps(v))
    OUT.write_text(lines + "\n")
    print(f"{len(d['pixel_sizes'][0]['assets'])} pixel sizes in {OUT.name}")


if __name__ == "__main__":
    main()

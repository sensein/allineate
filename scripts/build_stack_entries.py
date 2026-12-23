"""Entries of Explore and "Open data" for a dandiset of sections whose order stands in derivatives/stack/stack.tsv (issue #269).

    python scripts/build_stack_entries.py 001762 "Macaque brain sections, Nissl and tracer"

It reads the public archive only, writes demo/collections/<dandiset>.json and its line in demo/collections/index.json, and stops when an
image of the table is not in the archive or an image of rawbids/ is not in the table. The form is described in packages/app/src/entries.ts.

The section is the sample label as a whole ("c19s13"): two series can use one number for different sections. Positions come from an
automatic registration that nobody checked, so they are marked as assumed.
"""

import csv
import io
import json
import sys
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://api.dandiarchive.org/api"
OUT = Path(__file__).resolve().parent.parent / "demo" / "collections"
STAINS = {"nissl": "Nissl"}


def get(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=120) as r:
        return r.read()


def assets(dandiset: str, version: str, glob: str) -> list:
    out, url = [], f"{API}/dandisets/{dandiset}/versions/{version}/assets/?" + urllib.parse.urlencode({"glob": glob, "page_size": 1000})
    while url:
        page = json.loads(get(url))
        out += page["results"]
        url = page["next"]
    return out


def entry(row: dict, asset: dict) -> dict:
    subject = row["filename"].split("/")[0].removeprefix("sub-")
    # images of a tracer are told apart by how they were taken; a stain by its name
    facts = {"section": row["sample_id"].removeprefix("sample-"), "contrast": STAINS.get(row["stain"], row["contrast"])}
    if row["position_mm"] != "n/a":
        facts |= {"position": round(float(row["position_mm"]) * 1000), "from": "assumed"}
    part = " ".join(f"{k} {int(row[k])}" for k in ("chunk", "run") if row[k] != "n/a")
    return {
        "id": asset["asset_id"],
        **({"name": f"{facts['section']} {facts['contrast']}, {part}"} if part else {}),
        "path": asset["path"],
        "props": {"subject": subject, "sample": facts["section"]},
        "facts": facts,
        "open": {"assets": [{"asset": asset["asset_id"]}]},
    }


def main(dandiset: str, name: str, version: str = "draft") -> None:
    table = assets(dandiset, version, "derivatives/stack/stack.tsv")
    rows = list(csv.DictReader(io.StringIO(get(f"{API}/assets/{table[0]['asset_id']}/download/").decode()), delimiter="\t"))
    images = {a["path"]: a for a in assets(dandiset, version, "rawbids/*.ome.zarr")}
    named = {f"rawbids/{r['filename']}" for r in rows}
    if named != set(images):
        sys.exit(f"the table and the archive differ: {sorted(named ^ set(images))[:5]}")
    rows.sort(key=lambda r: (r["order"] == "n/a", int(r["order"]) if r["order"] != "n/a" else 0))
    lines = ",\n".join("  " + json.dumps(entry(r, images[f"rawbids/{r['filename']}"])) for r in rows)
    head = json.dumps({"v": 1, "dataset": dandiset, "version": version})[:-1]
    (OUT / f"{dandiset}.json").write_text(f'{head}, "entries": [\n{lines}\n] }}\n')

    about = json.loads(get(f"{API}/dandisets/{dandiset}/versions/{version}/"))
    line = {"id": dandiset, "name": name, "entries": f"{dandiset}.json"}
    line |= {"license": ", ".join(x.removeprefix("spdx:") for x in about["license"]), "citation": about["citation"]}
    index = json.loads((OUT / "index.json").read_text())
    old = next((d for d in index["datasets"] if d["id"] == dandiset), None)
    if old is None:
        index["datasets"].append(line)
    else:
        old.update(line)
    (OUT / "index.json").write_text(json.dumps(index, indent=1, ensure_ascii=False) + "\n")
    print(len(rows), "images")


if __name__ == "__main__":
    main(*sys.argv[1:])

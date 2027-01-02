"""The strips of a dataset whose slabs are made of strips, from DANDI's manifest of it (metadata only, no image data).

    python3 scripts/build_asset_index.py OUT.json [--dataset datasets/000108.json] [--manifest assets.jsonld]

The site keeps no such list: the page reads the manifest itself (packages/app/src/dandi-files.ts). The scripts that need one call
``strips()``. The dataset's file says how a path reads (``features.tiles.path``). Files under sourcedata/ and derivatives/ are
left out."""
from __future__ import annotations

import argparse
import json
import re
import urllib.request
from pathlib import Path

DATASET = Path(__file__).resolve().parents[1] / "datasets" / "000108.json"
MANIFEST = "https://dandiarchive.s3.amazonaws.com/dandisets/{dandiset}/{version}/assets.jsonld"
ZARR = re.compile(r"/zarr/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/?$")
PARTS = ("sub", "session", "sample", "stain", "chunk")


def path_re(template: str) -> re.Pattern:
    """`{sub}` and the other parts of a name; `*` is any text within a folder or file name (as in dandi-files.ts)."""
    out, seen = [], set()
    for piece in re.split(r"(\{[a-z]+\}|\*)", template):
        name = piece[1:-1] if re.fullmatch(r"\{[a-z]+\}", piece) else None
        if piece == "*":
            out.append("[^/]*")
        elif name is None:
            out.append(re.escape(piece))
        elif name not in PARTS:
            raise ValueError(f"unknown part {piece} in a path of strips")
        elif name in seen:
            out.append(f"(?P={name})")
        else:
            seen.add(name)
            # lazy, as the next text of the path ends it: a name of a sample may have underscores
            out.append(f"(?P<{name}>{'[0-9]{1,6}' if name == 'chunk' else '[A-Za-z0-9_]+?'})")
    if missing := [p for p in PARTS if p not in seen]:
        raise ValueError(f"a path of strips lacks {missing}")
    return re.compile("".join(out))


def rows(items: list, dataset: dict) -> list[dict]:
    """The strips of a manifest at their main path, in the order of the page: stain, sample, acquisition, strip."""
    path = path_re(dataset["features"]["tiles"]["path"])
    files = re.compile(".*".join(map(re.escape, dataset["listing"]["files"].split("*"))))
    out = []
    for a in sorted(items, key=lambda a: a.get("path", "")):
        p = a.get("path", "")
        if a.get("encodingFormat") != "application/x-zarr" or p.startswith(("sourcedata/", "derivatives/")) or not files.fullmatch(p):
            continue
        ids = [z[1] for u in a.get("contentUrl", []) if (z := ZARR.search(u))]
        if ids and (m := path.fullmatch(p)):
            out.append(dict(zarr=ids[0], sub=m["sub"], session=m["session"], sample=m["sample"], stain=m["stain"], chunk=int(m["chunk"])))
    out.sort(key=lambda r: (r["stain"], r["sample"], r["session"], r["chunk"]))
    return out


def strips(listed: str | None = None, dataset: Path = DATASET, manifest: str | None = None) -> list[dict]:
    """`listed`: a file that this script wrote; else the strips of the manifest, from `manifest` (a file) or from DANDI."""
    if listed:
        return json.loads(Path(listed).read_text())
    d = json.loads(Path(dataset).read_text())
    if manifest:
        return rows(json.loads(Path(manifest).read_text()), d)
    with urllib.request.urlopen(MANIFEST.format(**d["listing"]), timeout=120) as r:
        return rows(json.load(r), d)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("out")
    ap.add_argument("--dataset", default=DATASET)
    ap.add_argument("--manifest", help="a copy of assets.jsonld; default: DANDI's")
    a = ap.parse_args()
    found = strips(dataset=a.dataset, manifest=a.manifest)
    Path(a.out).write_text(json.dumps(found, separators=(",", ":")))
    print(len(found), "zarrs", {s: sum(r["stain"] == s for r in found) for s in sorted({r["stain"] for r in found})})


if __name__ == "__main__":
    main()

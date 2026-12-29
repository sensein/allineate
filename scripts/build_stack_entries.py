"""Entries of Explore and "Open data" for a dandiset of sections that derivatives/stack/stack.tsv lists (issue #269).

    python scripts/build_stack_entries.py 001762 "Macaque brain sections"

Sections stand in the order of the numbers in their names; at the same number, Nissl first. The positions, what a section shows, and which
sections have an order in question stand in derivatives/labels/sections.tsv, the table of the labels.
`--sections FILE` takes that table from a file, before it is uploaded. It reads the public archive only otherwise, writes datasets/collections/<dandiset>.json, a small picture of each image, and the name, license and
citation in datasets/<dandiset>.json; then run `npm run format` and `npm run build`. It stops when an image of the table is not in
the archive or an image of rawbids/ is not in the table.
The form is described in packages/app/src/entries.ts. Needs Python >= 3.11, zarr >= 3, numpy, Pillow, aiohttp, imagecodecs.

The small pictures come from the coarsest level and carry a scale bar. Dark field is brightened for them: it would be black.

The section is the sample label as a whole ("c19s13"): two series can use one number for different sections. Positions come from an
automatic registration that nobody checked, so they are marked as assumed.
"""

import argparse
import concurrent.futures as cf
import csv
import io
import json
import struct
import sys
import urllib.parse
import urllib.request
from pathlib import Path

import imagecodecs
import numpy as np
from build_entries import STORE, scale_bar
from PIL import Image

API = "https://api.dandiarchive.org/api"
ROOT = Path(__file__).resolve().parent.parent
OUT, DATASETS = ROOT / "datasets" / "collections", ROOT / "datasets"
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


def coarsest(store: str) -> tuple[np.ndarray, float]:
    """the smallest level (y, x, color) and its pixel size in µm: one shard of JPEG XL tiles, its index first"""
    last = json.loads(get(store + "zarr.json"))["attributes"]["ome"]["multiscales"][0]["datasets"][-1]
    meta = json.loads(get(f"{store}{last['path']}/zarr.json"))
    _, height, width = meta["shape"]
    shard, tile = meta["chunk_grid"]["configuration"]["chunk_shape"][1:], meta["codecs"][0]["configuration"]["chunk_shape"][1:]
    if height > shard[0] or width > shard[1]:
        raise ValueError(f"{store}: the coarsest level is more than one shard")
    data, across = get(f"{store}{last['path']}/c/0/0/0"), shard[1] // tile[1]
    out = np.zeros((height, width, 3), np.uint8)
    for y in range(0, height, tile[0]):
        for x in range(0, width, tile[1]):
            at, n = struct.unpack_from("<QQ", data, 16 * (y // tile[0] * across + x // tile[1]))
            if n < 2**64 - 1:
                part = imagecodecs.jpegxl_decode(data[at : at + n])[: height - y, : width - x]
                out[y : y + part.shape[0], x : x + part.shape[1]] = part
    return out, last["coordinateTransformations"][0]["scale"][-1]


def picture(store: str, dark: bool) -> Image.Image:
    a, um = coarsest(store)
    if dark:
        v = a.max(-1)
        lo, hi = np.percentile(v[v > 0], [1, 99])
        a = (np.clip((a - lo) / max(hi - lo, 1), 0, 1) * 255).astype(np.uint8)
    im = Image.fromarray(a)
    fit = 240 / max(im.size)
    small = im.resize((round(im.width * fit), round(im.height * fit)), Image.Resampling.LANCZOS)
    scale_bar(small, um * im.width / small.width)
    return small


def thumb(asset: dict) -> str:
    return f"{asset['dandiset']}/{asset['asset_id'][:8]}.webp"


def in_words(items: list[str]) -> str:
    return " and ".join(items) if len(items) < 3 else f"{', '.join(items[:-1])}, and {items[-1]}"


def placed(rows: list[dict]) -> dict[str, dict]:
    """the place of each section by its number, its position, and a note: order in question, no regions, or hindbrain between cerebrum"""
    groups: dict[str, list[dict]] = {}
    for r in rows:
        if r["order_group"] != "n/a":
            groups.setdefault(r["order_group"], []).append(r)
    number = {r["sample_id"]: int(r["section"]) for r in rows}
    wrong = [s for s, n in number.items() if not s.endswith(f"s{n:02d}")]
    if wrong:
        sys.exit(f"the number is not the one in the name: {wrong[:5]}")
    cerebrum: dict[str, int] = {}  # the last section of each series that shows it
    for r in rows:
        if r["part"] == "cerebrum":
            cerebrum[r["series"]] = max(cerebrum.get(r["series"], 0), int(r["section"]))
    series = {r["sample_id"]: r["series"] for r in rows}
    order = {s: i + 1 for i, s in enumerate(sorted(number, key=lambda s: (number[s], series[s] != "Nissl")))}
    out: dict[str, dict] = {}
    for r in rows:
        # a section in two parts (cerebrum and hindbrain) has a line for each: it stands where its first part does
        if r["sample_id"] in out:
            continue
        notes = []
        if r["order_group"] in groups:
            of = groups[r["order_group"]]
            names = in_words(list(dict.fromkeys(x["section"] for x in of)))
            notes.append(f"The order of {of[0]['series']} sections {names} is in question. They stand by their numbers; the images suggest another order.")
        if r["certainty"] == "no place in the template":
            shows = "loose pieces" if r["part"] == "loose pieces" else f"the {r['part']}"
            notes.append(f"No regions: this section shows {shows}, with no place in the template.")
        elif r["part"] == "hindbrain" and number[r["sample_id"]] < cerebrum[r["series"]]:
            notes.append("This section shows the hindbrain only. It stands by its number, between sections of the cerebrum.")
        out[r["sample_id"]] = {"order": order[r["sample_id"]], "position_mm": r["position_mm"], "note": " ".join(notes)}
    return out


def entry(row: dict, asset: dict) -> dict:
    subject = row["filename"].split("/")[0].removeprefix("sub-")
    # images of a tracer are told apart by how they were taken; a stain by its name
    facts = {"section": row["sample_id"].removeprefix("sample-"), "contrast": STAINS.get(row["stain"], row["contrast"])}
    if row["position_mm"] != "n/a":
        facts |= {"position": round(float(row["position_mm"]) * 1000), "from": "assumed"}
    facts["order"] = row["order"]
    part = " ".join(f"{k} {int(row[k])}" for k in ("chunk", "run") if row[k] != "n/a")
    return {
        "id": asset["asset_id"],
        **({"name": f"{facts['section']} {facts['contrast']}, {part}"} if part else {}),
        "path": asset["path"],
        "props": {"subject": subject, "sample": facts["section"]},
        "facts": facts,
        "thumb": thumb(asset),
        **({"note": row["note"]} if row["note"] else {}),
        "open": {"assets": [{"asset": asset["asset_id"]}]},
    }


def dataset_file(dandiset: str, name: str, license: str, citation: str) -> None:
    """writes these into the file of the dataset; a new one comes last in the order, and waits for its card on the front page"""

    def write(f: Path, x: dict) -> None:
        f.write_text(json.dumps(x, indent=2, ensure_ascii=False) + "\n")

    file, index = DATASETS / f"{dandiset}.json", json.loads((DATASETS / "index.json").read_text())
    old = json.loads(file.read_text()) if file.exists() else {"v": 1, "id": dandiset, "front": {"hidden": "Waits for its card"}}
    write(file, old | {"name": name, "entries": f"{dandiset}.json", "license": license, "citation": citation})
    if dandiset not in index["order"]:
        write(DATASETS / "index.json", index | {"order": [*index["order"], dandiset]})


def main(dandiset: str, name: str, version: str = "draft", sections: str = "") -> None:
    def table(path: str) -> list[dict]:
        found = assets(dandiset, version, path)
        if not found:
            sys.exit(f"{path} is not in {dandiset}")
        return list(csv.DictReader(io.StringIO(get(f"{API}/assets/{found[0]['asset_id']}/download/").decode()), delimiter="\t"))

    rows = table("derivatives/stack/stack.tsv")
    if sections:
        lines = list(csv.DictReader(io.StringIO(Path(sections).read_text()), delimiter="\t"))
    else:
        lines = table("derivatives/labels/sections.tsv")
    at = placed(lines)
    if {r["sample_id"] for r in rows} != set(at):
        sys.exit(f"the two tables name other sections: {sorted({r['sample_id'] for r in rows} ^ set(at))[:5]}")
    rows = [r | at[r["sample_id"]] for r in rows]
    images = {a["path"]: a | {"dandiset": dandiset} for a in assets(dandiset, version, "rawbids/*.ome.zarr")}
    named = {f"rawbids/{r['filename']}" for r in rows}
    if named != set(images):
        sys.exit(f"the table and the archive differ: {sorted(named ^ set(images))[:5]}")
    rows.sort(key=lambda r: r["order"])
    (OUT / dandiset).mkdir(exist_ok=True)

    def draw(r: dict) -> None:
        a = images[f"rawbids/{r['filename']}"]
        if (OUT / thumb(a)).exists():  # an asset never changes
            return
        picture(STORE.format(a["zarr"]), r["contrast"] == "DF").save(OUT / thumb(a), quality=70, method=6)

    with cf.ThreadPoolExecutor(8) as pool:
        list(pool.map(draw, rows))
    lines = ",\n".join("  " + json.dumps(entry(r, images[f"rawbids/{r['filename']}"])) for r in rows)
    head = json.dumps({"v": 1, "dataset": dandiset, "version": version})[:-1]
    (OUT / f"{dandiset}.json").write_text(f'{head}, "entries": [\n{lines}\n] }}\n')

    about = json.loads(get(f"{API}/dandisets/{dandiset}/versions/{version}/"))
    dataset_file(dandiset, name, ", ".join(x.removeprefix("spdx:") for x in about["license"]), about["citation"])
    print(len(rows), "images")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("dandiset")
    p.add_argument("name")
    p.add_argument("--version", default="draft")
    p.add_argument("--sections", default="", help="a local derivatives/labels/sections.tsv")
    a = p.parse_args()
    main(a.dandiset, a.name, a.version, a.sections)

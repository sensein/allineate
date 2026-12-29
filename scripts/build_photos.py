#!/usr/bin/env python3
"""The photos of the slabs of DANDI:000108 as entries of Explore (issue #272): datasets/collections/000108.json and its small pictures.

The archive has one photo per slab for most of MITU01, 110 files. Three are copies of another file and are left out. What an entry is:
packages/app/src/entries.ts. The place along the brain is that of the slab with the same number (packages/app/site/positions.json), except for the
six slabs that show another section than their photo (docs/models/STACK.md); those entries say so. The scale of the photos is in
packages/app/site/open-data.json. The small pictures are turned as the camera noted, as the page shows the photo.

    uv run --with pillow python scripts/build_photos.py datasets/collections [--cache DIR]
"""
import argparse
import io
import json
import pathlib
import re
import urllib.request

API = "https://api.dandiarchive.org/api"
ROOT = pathlib.Path(__file__).parents[1]
NAME = re.compile(r"sub-(\w+?)_ses-(\w+?)_sample-(\w+?)_photo\.jpg$")
SIZE = (320, 200)  # px, the box a small picture fits in


def get(url):
    with urllib.request.urlopen(url, timeout=60) as r:
        return r.read()


def listing():
    url = f"{API}/dandisets/000108/versions/draft/assets/?glob=*_photo.jpg&page_size=1000&order=path"
    while url:
        page = json.loads(get(url))
        yield from page["results"]
        url = page["next"]


def between(number, places):
    """The place of a section from the slabs with the next lower and the next higher number that lie where their number says."""
    known = sorted((int(k), v[0]) for k, v in places.items() if k.isdigit())
    (a, p), (b, q) = [x for x in known if x[0] < number][-1], [x for x in known if x[0] > number][0]
    return round(p + (number - a) / (b - a) * (q - p))


def note(number, shows, swapped):
    if swapped:
        return f"The slab numbered {number} shows section {shows}, not the section in this photo. That one is in slab {shows}."
    return f"The slab numbered {number} is not the section in this photo: it lies where section {shows} would be."


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("out", type=pathlib.Path)
    p.add_argument("--cache", type=pathlib.Path, help="keep the downloaded photos here")
    a = p.parse_args()
    from PIL import Image, ImageOps

    slabs = json.loads((ROOT / "docs/models/runs/stack/slabs.json").read_text())["slabs"]
    places = json.loads((ROOT / "packages/app/site/positions.json").read_text())["subjects"]["MITU01"]
    sizes = json.loads((ROOT / "packages/app/site/open-data.json").read_text())["pixel_sizes"]
    known = {k for g in sizes for k in g["assets"]}
    shows = {k: str(v["place_as_number"]) for k, v in slabs.items()
             if str(v["place_as_number"]) != k and k not in ("158", "159")}  # those two are swapped with their photos
    right = {k: v for k, v in places.items() if k not in shows}
    pictures = a.out / "000108"
    pictures.mkdir(parents=True, exist_ok=True)
    seen, entries = {}, []
    # of two copies, the one whose scale is known
    for x in sorted(listing(), key=lambda x: (x["asset_id"] not in known, x["path"])):
        sub, _, sample = NAME.search(x["path"]).groups()
        etag = json.loads(get(f"{API}/assets/{x['asset_id']}/info/"))["metadata"]["digest"]["dandi:dandi-etag"]
        if seen.setdefault((sub, sample), etag) != etag:
            raise SystemExit(f"two different photos of sample {sample}")
        if any(e["props"]["sample"] == sample for e in entries):
            continue
        facts = {"section": sample, "contrast": "photo"}
        if sample in shows:
            other = shows[sample]
            swapped = shows.get(other) == sample
            facts |= {"position": places[other][0] if swapped else between(int(sample), right), "from": "assumed"}
        elif sample in places:
            facts |= {"position": places[sample][0], "from": places[sample][1]}
        file = a.cache / f"{x['asset_id']}.jpg" if a.cache else None
        data = file.read_bytes() if file and file.exists() else get(f"{API}/assets/{x['asset_id']}/download/")
        if file:
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(data)
        im = ImageOps.exif_transpose(Image.open(io.BytesIO(data))).convert("RGB")
        im.thumbnail(SIZE)
        thumb = f"000108/{x['asset_id'][:8]}.webp"
        im.save(a.out / thumb, "WEBP", quality=70, method=6)
        entries.append({
            "id": x["asset_id"], "path": x["path"],
            "props": {"subject": sub, "sample": sample},  # the session in the path is that of the slab: when the photo was taken is not said
            "facts": facts, "thumb": thumb,
            **({"note": note(sample, shows[sample], shows.get(shows[sample]) == sample)} if sample in shows else {}),
            "open": {"assets": [{"asset": x["asset_id"], "dandiset": "000108", "version": "draft"}]},
        })
    entries.sort(key=lambda e: int(e["props"]["sample"]))
    doc = {"v": 1, "dataset": "000108", "version": "draft", "entries": entries}
    rows = ",\n".join(json.dumps(e, separators=(",", ":")) for e in entries)
    head = json.dumps({**doc, "entries": []})[:-2]
    (a.out / "000108.json").write_text(f"{head}\n{rows}\n]}}\n")
    print(len(entries), "photos,", sum(e["id"] in known for e in entries), "with a scale;", "notes:", [e["props"]["sample"] for e in entries if "note" in e])


if __name__ == "__main__":
    main()

"""Entries of a featured dataset for Explore: demo/collections/<dataset>.json and its small pictures (issues #289, #269).

Lists the OME-Zarr volumes of a public dandiset that match a pattern and writes one entry per volume, which the app opens by its
asset. Only metadata and the coarsest level are read. A volume that holds nothing in its middle plane is left out: it would open
black. The form of the files: packages/app/src/entries.ts. Needs Python >= 3.11, zarr >= 3, numpy, Pillow, aiohttp.

  python scripts/build_entries.py 001278 --contrast HiP-CT --glob 'sourcedata/raw/*_XPCT.ome.zarr' \
      --glob 'derivatives/*Hemi_acq-overview_desc-masked_XPCT.ome.zarr'
  python scripts/build_entries.py 000026 --from 000108 --contrast MRI --split --glob 'derivatives/*_VFA.ome.zarr' \
      --glob 'derivatives/allineate/*_SPIM.ome.zarr'
"""

import argparse
import json
import re
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
import zarr
from PIL import Image, ImageDraw, ImageFont

API = "https://api.dandiarchive.org/api/dandisets/{}/versions/draft/assets/?page_size=1000&glob={}"
STORE = "https://dandiarchive.s3.amazonaws.com/zarr/{}/"


def get(url: str) -> dict:
    with urllib.request.urlopen(url) as r:
        return json.load(r)


def listing(dandiset: str, glob: str) -> list[dict]:
    out, url = [], API.format(dandiset, urllib.parse.quote(glob))
    while url:
        page = get(url)
        out += page["results"]
        url = page["next"]
    return sorted(out, key=lambda a: a["path"])


def picture(store: str) -> Image.Image | None:
    """the middle plane (z), x across; None when it holds nothing"""
    ms = get(store + "zarr.json")["attributes"]["ome"]["multiscales"][0]
    names = [a["name"] for a in ms.get("axes") or ms["coordinateSystems"][0]["axes"]]
    axes = ms.get("axes") or ms["coordinateSystems"][0]["axes"]
    um = {"micrometer": 1.0, "millimeter": 1000.0}[
        next(a["unit"] for a in axes if a["name"] == "x")
    ]
    steps = ms["datasets"][-1]["coordinateTransformations"]
    steps = [
        t
        for s in steps
        for t in (s["transformations"] if s["type"] == "sequence" else [s])
    ]
    scale = dict(
        zip(names, next(s["scale"] for s in steps if s["type"] == "scale"), strict=True)
    )
    a = zarr.open_array(store + ms["datasets"][-1]["path"], mode="r")
    pick = tuple(
        slice(None) if n in "xy" else a.shape[i] // 2 if n == "z" else 0
        for i, n in enumerate(names)
    )
    plane = np.asarray(a[pick]).astype(float)
    if names.index("x") < names.index("y"):
        plane = plane.T
    if not (plane > 0).any():
        return None
    lo, hi = np.percentile(plane[plane > 0], [2, 99.5])
    gray = (np.clip((plane - lo) / max(hi - lo, 1e-9), 0, 1) * 255).astype(np.uint8)
    size = [gray.shape[1] * scale["x"], gray.shape[0] * scale["y"]]
    fit = [max(1, round(240 * s / max(size))) for s in size]
    small = Image.fromarray(gray).resize((fit[0], fit[1]), Image.Resampling.LANCZOS)
    scale_bar(small, size[0] * um / fit[0])
    return small


def scale_bar(im: Image.Image, um: float) -> None:
    """a bar of a round length at the lower left, with the length on it; `um` per pixel of the picture"""
    longest = 0.45 * im.width * um
    ten = 10.0 ** np.floor(np.log10(longest))
    bar = max(k * ten for k in (1, 2, 5) if k * ten <= longest)
    text = (
        f"{bar / 1e4:g} cm"
        if bar >= 1e4
        else f"{bar / 1e3:g} mm"
        if bar >= 1e3
        else f"{bar:g} µm"
    )
    d, font = ImageDraw.Draw(im), ImageFont.load_default(size=24)
    w, right = round(bar / um), d.textlength(text, font=font)
    d.rectangle([0, im.height - 44, max(w, right) + 12, im.height], fill="black")
    d.text((6, im.height - 42), text, fill="white", font=font)
    d.rectangle([6, im.height - 11, 6 + w - 1, im.height - 6], fill="white")


def main() -> None:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("dataset", help="the dandiset that Explore lists them under")
    p.add_argument(
        "--from",
        dest="source",
        help="the dandiset that holds the files, when it is another one",
    )
    p.add_argument("--glob", action="append", required=True)
    p.add_argument("--contrast", default="", help="for files that name no stain")
    p.add_argument(
        "--split",
        action="store_true",
        help="each contrast of a sample is a card of its own",
    )
    p.add_argument(
        "--out", type=Path, default=Path(__file__).parents[1] / "demo" / "collections"
    )
    o = p.parse_args()
    source, entries = o.source or o.dataset, []
    (o.out / o.dataset).mkdir(parents=True, exist_ok=True)
    for a in [a for g in o.glob for a in listing(source, g)]:
        # BIDS names: sub-Hb1_sample-lefthemi+ICblock_acq-zoom1_XPCT
        part = dict(
            re.findall(
                r"([a-z]+)-([^_/]+)",
                a["path"].rsplit("/", 1)[-1].removesuffix(".ome.zarr"),
            )
        )
        # volumes of one sample at other zooms are cards of their own
        sample = " ".join(part[k] for k in ("sample", "acq") if k in part).replace(
            "+", " "
        )
        sample += " masked" if part.get("desc") == "masked" else ""
        contrast = part.get("stain") or o.contrast
        sample = sample or "hemisphere"
        sample += f" {contrast}" if o.split else ""
        small = picture(STORE.format(a["zarr"]))
        if small is None:
            print("left out, nothing in its middle plane:", a["path"])
            continue
        thumb = f"{o.dataset}/{a['asset_id'][:8]}.webp"
        small.save(o.out / thumb, quality=75, method=6)
        entries.append(
            {
                "id": a["asset_id"],
                "path": a["path"],
                "props": {"subject": part["sub"], "sample": sample},
                "facts": {"contrast": contrast},
                "thumb": thumb,
                "open": {
                    "assets": [
                        {"asset": a["asset_id"], "dandiset": source, "version": "draft"}
                    ]
                },
            }
        )
        print(entries[-1]["props"], entries[-1]["facts"], small.size)
    out = {"v": 1, "dataset": o.dataset, "version": "draft", "entries": entries}
    (o.out / f"{o.dataset}.json").write_text(json.dumps(out, indent=1) + "\n")


if __name__ == "__main__":
    main()

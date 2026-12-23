"""Entries of a featured dataset for Explore: demo/collections/<dataset>.json and its small pictures (issues #289, #269).

Lists the OME-Zarr volumes of a public dandiset that match a pattern and writes one entry per volume. A volume that the app cannot
open yet gets a link to Neuroglancer: middle of the volume, a brightness range from its coarsest level. Only metadata and the coarsest
level are read. The form of the files: packages/app/src/entries.ts. Needs Python >= 3.11, zarr >= 3, numpy, Pillow, aiohttp.

  python scripts/build_entries.py 001278 --glob 'sourcedata/raw/*_XPCT.ome.zarr' --contrast HiP-CT
  python scripts/build_entries.py 000026 --from 000108 --glob 'derivatives/*_VFA.ome.zarr' --contrast MRI \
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
from PIL import Image

API = "https://api.dandiarchive.org/api/dandisets/{}/versions/draft/assets/?page_size=1000&glob={}"
STORE = "https://dandiarchive.s3.amazonaws.com/zarr/{}/"
UM = {"micrometer": 1.0, "millimeter": 1000.0}
STAINS = {"NN": "NeuN", "YO": "nuclei", "LEC": "vessels"}
WHY = "allineate cannot open this volume yet."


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


def level0(meta: dict) -> tuple[list[dict], list[float], list[float], str]:
    """axes, scale and translation of the finest level (OME-Zarr 0.5 and 0.6), and the path of the coarsest"""
    ms = meta["attributes"]["ome"]["multiscales"][0]
    axes = ms.get("axes") or ms["coordinateSystems"][0]["axes"]
    steps = ms["datasets"][0]["coordinateTransformations"]
    steps = [
        t
        for s in steps
        for t in (s["transformations"] if s["type"] == "sequence" else [s])
    ]
    pick = {
        s["type"]: s[s["type"]] for s in steps if s["type"] in ("scale", "translation")
    }
    return (
        axes,
        pick["scale"],
        pick.get("translation", [0.0] * len(axes)),
        ms["datasets"][-1]["path"],
    )


def look(store: str) -> tuple[str, Image.Image] | None:
    """the link to Neuroglancer, and the plane that it shows: the middle one, or the middle of the planes that hold data.
    None when the coarsest level is empty: zoomed out, the volume would show nothing"""
    axes, scale, shift, coarse = level0(get(store + "zarr.json"))
    names = [a["name"] for a in axes]
    shape = zarr.open_array(store + "0", mode="r").shape
    at = {n: i for i, n in enumerate(names)}
    um = {n: UM[axes[at[n]].get("unit", "micrometer")] for n in "xyz"}
    size = {n: shape[at[n]] * scale[at[n]] * um[n] for n in "xyz"}
    middle = {n: shift[at[n]] * um[n] + size[n] / 2 for n in "xyz"}
    a = np.asarray(zarr.open_array(store + coarse, mode="r")[...]).astype(float)
    a = a[tuple(slice(None) if n in "xyz" else 0 for n in names)]
    k = [n for n in names if n in "xyz"].index("z")
    full = np.flatnonzero((a > 0).any(axis=tuple(i for i in range(3) if i != k)))
    if not len(full):
        return None
    z = a.shape[k] // 2
    if z not in full:  # part of the volume holds nothing: the middle of the rest
        z = int(np.median(full))
        print(
            f"no data in {a.shape[k] - len(full)} of {a.shape[k]} coarse planes: {store}"
        )
        middle["z"] += ((z + 0.5) / a.shape[k] - 0.5) * size["z"]
    plane = a.take(z, axis=k)
    if at["x"] < at["y"]:
        plane = plane.T
    lo, hi = (float(f"{v:.4g}") for v in np.percentile(plane[plane > 0], [2, 99.5]))
    shader = f"#uicontrol invlerp normalized(range=[{lo:g}, {hi:g}])\nvoid main() {{ emitGrayscale(normalized()); }}"
    time = {"t": [1, "s"]} if "t" in at else {}
    state = {
        "dimensions": {**{n: [1e-6, "m"] for n in "xyz"}, **time},
        "position": [round(middle[n], 1) for n in "xyz"] + [0] * len(time),
        "crossSectionScale": round(max(size["x"] / 1100, size["y"] / 750), 3),
        "projectionScale": round(max(size.values()) * 1.2),
        "layout": "xy",
        "showDefaultAnnotations": False,
        "crossSectionBackgroundColor": "#000000",
        "layers": [
            {
                "type": "image",
                "name": "image",
                "source": f"{store}|zarr3:",
                "shader": shader,
            }
        ],
    }
    link = "https://neuroglancer-demo.appspot.com/#!" + urllib.parse.quote(
        json.dumps(state, separators=(",", ":"))
    )
    grey = (np.clip((plane - lo) / (hi - lo), 0, 1) * 255).astype(np.uint8)
    k = 240 / max(size["x"], size["y"])
    fit = (max(1, round(size["x"] * k)), max(1, round(size["y"] * k)))
    return link, Image.fromarray(grey).resize(fit, Image.Resampling.LANCZOS)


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
        sample = f"{part.get('sample', '')} {part.get('acq', '')}".replace(
            "+", " "
        ).strip()
        seen = look(STORE.format(a["zarr"]))
        if not seen:
            print("left out, its coarsest level is empty:", a["path"])
            continue
        link, picture = seen
        thumb = f"{o.dataset}/{a['asset_id'][:8]}.webp"
        picture.save(o.out / thumb, quality=75, method=6)
        entries.append(
            {
                "id": a["asset_id"],
                "path": a["path"],
                "props": {"subject": part["sub"], "sample": sample or "hemisphere"},
                "facts": {
                    "contrast": STAINS.get(
                        part.get("stain", ""), part.get("stain") or o.contrast
                    )
                },
                "thumb": thumb,
                "open": {"neuroglancer": link, "why": WHY},
            }
        )
        print(sample, entries[-1]["facts"], picture.size, len(link))
    out = {"v": 1, "dataset": o.dataset, "version": "draft", "entries": entries}
    (o.out / f"{o.dataset}.json").write_text(json.dumps(out, indent=1) + "\n")


if __name__ == "__main__":
    main()

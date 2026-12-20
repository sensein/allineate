"""Catalog of DANDI 000108 slabs for Explore mode (issue #150): metadata only, no image data.

One row per (subject, sample, stain) of demo/assets.json, from the DANDI API listing (asset paths and sizes) and each slab's
BIDS sidecar (the *_SPIM.json next to its first strip): sessions, strips, bytes, voxel size, the body part the sidecar
states, the sidecar's blob id, and the strips whose zarr has no `.zattrs` on S3 (a few uploads are incomplete: the page
leaves them out of thumbnails and of the slab it opens). The page's Content Security Policy does not allow the DANDI API host, so the listing is
taken here; the page fetches the sidecars themselves (on S3, which it may reach) and the zarr metadata as it shows a slab.

    python3 scripts/build_catalog.py demo/catalog.json [--assets demo/assets.json]
"""

import argparse
import concurrent.futures as cf
import datetime as dt
import json
import re
import time
import urllib.error
import urllib.request

API = "https://api.dandiarchive.org/api/dandisets/000108/versions/draft"
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def retry(f, tries=4):
    """f() again after a network error (not after an HTTP answer), waiting 2, 4, 8 s"""
    for i in range(tries):
        try:
            return f()
        except urllib.error.HTTPError:
            raise
        except (urllib.error.URLError, OSError):
            if i == tries - 1:
                raise
            time.sleep(2 ** (i + 1))


def get_json(url):
    req = urllib.request.Request(url, headers={"accept": "application/json", "user-agent": "allineate-catalog"})

    def once():
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)

    return retry(once)


def listing(glob):
    out, url = [], f"{API}/assets/?page_size=1000&glob={glob}"
    while url:
        d = get_json(url)
        out += d["results"]
        url = d["next"]
    return out


def has_zattrs(zarr):
    req = urllib.request.Request(f"https://dandiarchive.s3.amazonaws.com/zarr/{zarr}/.zattrs", method="HEAD")
    def once():
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status == 200

    try:
        return retry(once)
    except urllib.error.HTTPError as e:
        if e.code in (403, 404):
            return False
        raise


def blob_url(blob):
    return f"https://dandiarchive.s3.amazonaws.com/blobs/{blob[:3]}/{blob[3:6]}/{blob}"


def summarize(sidecar):
    """The sidecar fields Explore filters and sorts on; the page reads the rest from the sidecar itself."""
    px = sidecar.get("PixelSize")
    region = sidecar.get("BodyPartDetails") or sidecar.get("BodyPart")
    return {
        "voxel": [round(float(v), 4) for v in px] if isinstance(px, list) and len(px) == 3 else None,
        "region": region if isinstance(region, str) and region.strip() else None,
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("out")
    ap.add_argument("--assets", default="demo/assets.json")
    a = ap.parse_args()
    with open(a.assets) as f:
        assets = json.load(f)
    zarrs = {r["zarr"]: r for r in listing("*.ome.zarr") if r.get("zarr")}
    sidecars = {r["path"]: r for r in listing("*_SPIM.json") if r.get("blob")}
    groups = {}
    for x in assets:
        groups.setdefault((x["sub"], x["sample"], x["stain"]), []).append(x)
    with cf.ThreadPoolExecutor(16) as pool:
        ok = dict(zip([x["zarr"] for x in assets], pool.map(has_zattrs, [x["zarr"] for x in assets])))
    rows = []
    for (sub, sample, stain), xs in sorted(groups.items()):
        xs.sort(key=lambda x: (x["session"], x["chunk"]))
        first = zarrs.get(xs[0]["zarr"])
        side = sidecars.get(first["path"].replace(".ome.zarr", ".json")) if first else None
        rows.append(
            {
                "sub": sub,
                "sample": sample,
                "stain": stain,
                "sessions": sorted({x["session"] for x in xs}),
                "strips": len(xs),
                "bytes": sum(zarrs[x["zarr"]]["size"] for x in xs if x["zarr"] in zarrs),
                "sidecar": side["blob"] if side and UUID.match(side["blob"]) else None,
                **({"broken": [x["zarr"] for x in xs if not ok[x["zarr"]]]} if not all(ok[x["zarr"]] for x in xs) else {}),
            }
        )
    with cf.ThreadPoolExecutor(8) as pool:
        heads = list(pool.map(lambda r: summarize(get_json(blob_url(r["sidecar"]))) if r["sidecar"] else {}, rows))
    for r, s in zip(rows, heads):
        r.update({"voxel": s.get("voxel"), "region": s.get("region")})
    cat = {
        "dandiset": "000108",
        "version": "draft",
        "source": f"{API}/assets/",
        "built": dt.date.today().isoformat(),
        "note": "voxel: the sidecar's PixelSize (um, x y z); region: its BodyPartDetails, else BodyPart (null if not stated); broken: strips without .zattrs on S3",
        "slabs": rows,
    }
    with open(a.out, "w") as f:
        json.dump(cat, f, separators=(",", ":"))
        f.write("\n")
    print(sum(not v for v in ok.values()), "strips without .zattrs;", len(rows), "slabs;", sum(1 for r in rows if r["sidecar"]), "with a sidecar;", sum(1 for r in rows if r["region"]), "state a region")


if __name__ == "__main__":
    main()

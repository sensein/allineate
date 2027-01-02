"""Catalog of DANDI 000108 slabs for Explore mode (issue #150): metadata only, no image data.

One row per (subject, sample, stain) of the strips of DANDI's manifest (build_asset_index.py), from the DANDI API listing (asset paths and sizes) and each slab's
BIDS sidecar (the *_SPIM.json next to its first strip): sessions, strips, bytes, voxel size, the body part the sidecar
states, the sidecar's blob id, and the strips whose zarr has no metadata on S3: neither `.zattrs` nor `zarr.json` (a few uploads are incomplete: the page
leaves them out of thumbnails and of the slab it opens). The page lists the dandiset live from the DANDI API and uses this
snapshot when the API does not answer; either way it takes the voxel size, region and incomplete strips from here, and
fetches the sidecars themselves (on S3) and the zarr metadata as it shows a slab.

Deterministic for the same DANDI state: the listing is sorted, rows and lists are in a fixed order, and the date written
is --built (or $CATALOG_BUILT, or the date of $SOURCE_DATE_EPOCH), today's only if none is given. The listing follows
`next` links only on the DANDI API host, for at most MAX_PAGES pages; ids are checked before they go into a URL.

    python3 scripts/build_catalog.py packages/app/site/catalog.json [--assets strips.json] [--built YYYY-MM-DD]
"""

import argparse
import concurrent.futures as cf
import datetime as dt
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

import build_asset_index  # noqa: E402

API = "https://api.dandiarchive.org/api/dandisets/000108/versions/draft"
API_HOST = "api.dandiarchive.org"
MAX_PAGES = 50  # 1000 assets a page: 000108 has under 9000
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
    """Every asset matching `glob`, sorted by path. Follows `next` only on the DANDI API host, for at most MAX_PAGES pages."""
    out, url = [], f"{API}/assets/?page_size=1000&glob={urllib.parse.quote(glob)}"
    for _ in range(MAX_PAGES):
        u = urllib.parse.urlsplit(url)
        if u.scheme != "https" or u.hostname != API_HOST:
            raise ValueError(f"listing: refusing to follow {url!r} (not the DANDI API)")
        d = get_json(url)
        out += d["results"]
        url = d.get("next")
        if not url:
            return sorted(out, key=lambda r: r["path"])
    raise RuntimeError(f"listing: more than {MAX_PAGES} pages for {glob!r}")


def has_metadata(zarr):
    """whether a zarr has the metadata of an image: `.zattrs` (Zarr v2), or `zarr.json` (Zarr v3)"""
    if not UUID.match(zarr):
        raise ValueError(f"not a zarr id: {zarr!r}")
    for name in (".zattrs", "zarr.json"):
        req = urllib.request.Request(f"https://dandiarchive.s3.amazonaws.com/zarr/{zarr}/{name}", method="HEAD")

        def once(req=req):
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.status == 200

        try:
            if retry(once):
                return True
        except urllib.error.HTTPError as e:
            if e.code not in (403, 404):
                raise
    return False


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
    ap.add_argument("--assets", help="a list that build_asset_index.py wrote; default: read DANDI's manifest")
    ap.add_argument("--built", default=None, help="the catalog's date (YYYY-MM-DD); default $CATALOG_BUILT, $SOURCE_DATE_EPOCH, today")
    a = ap.parse_args()
    built = a.built or os.environ.get("CATALOG_BUILT")
    if not built and os.environ.get("SOURCE_DATE_EPOCH"):
        built = dt.datetime.fromtimestamp(int(os.environ["SOURCE_DATE_EPOCH"]), dt.timezone.utc).date().isoformat()
    built = built or dt.date.today().isoformat()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", built):
        ap.error(f"--built: not a date: {built!r}")
    assets = [x for x in build_asset_index.strips(a.assets) if isinstance(x.get("zarr"), str) and UUID.match(x["zarr"])]  # ids go into URLs
    zarrs = {r["zarr"]: r for r in listing("*.ome.zarr") if r.get("zarr")}
    sidecars = {r["path"]: r for r in listing("*_SPIM.json") if r.get("blob")}
    groups = {}
    for x in assets:
        groups.setdefault((x["sub"], x["sample"], x["stain"]), []).append(x)
    with cf.ThreadPoolExecutor(16) as pool:
        ok = dict(zip([x["zarr"] for x in assets], pool.map(has_metadata, [x["zarr"] for x in assets])))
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
        "built": built,
        "note": "voxel: the sidecar's PixelSize (um, x y z); region: its BodyPartDetails, else BodyPart (null if not stated); broken: strips without metadata on S3",
        "slabs": rows,
    }
    with open(a.out, "w") as f:
        json.dump(cat, f, separators=(",", ":"))
        f.write("\n")
    print(sum(not v for v in ok.values()), "strips without metadata;", len(rows), "slabs;", sum(1 for r in rows if r["sidecar"]), "with a sidecar;", sum(1 for r in rows if r["region"]), "state a region")


if __name__ == "__main__":
    main()

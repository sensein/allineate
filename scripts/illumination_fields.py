"""The illumination fields the web app applies to stitched slabs (issue #236): one small JSON per acquisition of DANDI:000108
under datasets/000108/illumination/, and index.json, which names every acquisition and why some have no correction. No image data.

    python scripts/illumination_fields.py fit   --work DIR [sub-MITU01:128:YO[:session] ...]
    s5cmd --no-sign-request run DIR/level2.txt
    python scripts/illumination_fields.py write --work DIR --out datasets/000108/illumination
    python scripts/illumination_fields.py empty --out datasets/000108/illumination

``fit`` reads level 5 (over HTTP, or from the local copy named in DANDI_ZARR) and estimates the model; it also lists the few
level-2 chunks that ``write`` needs for the fine rows. ``empty`` adds to the files the strips that hold no image data at any
level, so that the app accepts them (no fit changes). A strip that only lacks its coarse levels is not one of them. Held-out tissue is never read: it is listed in the index only.
Positions, layers and repeated strips are handled by ``load`` in illumination_eval.py. See docs/models/ILLUMINATION.md."""
from __future__ import annotations

import argparse
import functools
import hashlib
import json
import os
import pickle
import re
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ProcessPoolExecutor

import build_asset_index
import illumination_eval as EV
import numpy as np

from allineate import illumination as IL

S3 = "https://dandiarchive.s3.amazonaws.com/zarr/"
ASSETS = None   # the strips (--strips, a list that build_asset_index.py wrote); else DANDI's manifest, read once
FINE, PLANES, CROPS, MIN_CROPS = 2, 6, 8, 3
# Accepted by the estimate, but the pictures show false patches that none of its measures separates from good slabs: where the
# faces are wrong the depth gain is too, by less than the measures can tell from tissue (docs/models/ILLUMINATION.md).
BY_EYE = {("MITU01", "20210906h17m50s41", "114", "LEC"), ("MITU01", "20220108h14m30s00", "56", "LEC"),
          ("MITU01h3", "20211206h07m50s22", "15", "LEC")}
SEEN = "checked by eye: the correction creates false patches"
HELD = "held out: this slab is kept for tests, so no correction was computed"


@functools.cache
def strips():
    return build_asset_index.strips(ASSETS)


def acquisitions():
    """(subject, session, sample, stain) of every acquisition the app lists."""
    return sorted({(r["sub"], r["session"], r["sample"], r["stain"]) for r in strips()})


def held(k):
    return bool(EV.HELD.search(f"sub-{k[0]}_ses-{k[1]}_sample-{k[2]}_"))


def archive_name(cache, k):
    """(sample, stain) of an acquisition in the archive now: some were renamed after the app's list was made, so it is
    looked up by the zarr id of a strip."""
    ids = {r["zarr"] for r in strips() if (r["sub"], r["session"], r["sample"], r["stain"]) == tuple(k)}
    for r in EV.asset_list(cache, "sub-" + k[0]):
        if r.get("zarr") in ids:
            return re.search(r"_sample-(.+?)_stain-(.+?)_run-", r["path"]).groups()
    raise ValueError("its strips are not in the archive any more")


def code():
    """Git blob ids of the code that makes the files: `git log --find-object=<id>` finds the commit on any branch."""
    here = os.path.dirname(os.path.abspath(__file__))
    out = {}
    for f in ("src/allineate/illumination.py", "scripts/illumination_eval.py", "scripts/illumination_fields.py"):
        with open(os.path.join(here, "..", f), "rb") as h:
            b = h.read()
        out[f] = hashlib.sha1(b"blob %d\0" % len(b) + b).hexdigest()
    return out


def reason(e):
    return re.sub(r"\s+", " ", str(e)).strip()


def fit(arg):
    """Fit all layers of one acquisition; {key, layers: [...], error, note, keys: level-2 objects to fetch}."""
    k, work = arg
    out, cache = dict(key=k, layers=[], keys=[]), os.path.join(work, "cache")
    try:
        name = archive_name(cache, k)
        first = EV.load(cache, "sub-" + k[0], *name, session=k[1])
        n = int((re.search(r"layer 1 of (\d+)", first[0]["note"]) or [0, 1])[1])
        for layer in range(n):
            S = first if not layer else EV.load(cache, "sub-" + k[0], *name, session=k[1], layer=layer)
            out["layers"].append(fit_layer(cache, k, S))
    except (ValueError, SystemExit) as e:
        out["error"] = reason(e)
    out["keys"] = sorted({q for L in out["layers"] for q in L.pop("keys", [])})
    return out


def fit_layer(cache, k, S):
    zarr = {r["asset_id"]: r["zarr"] for r in EV.asset_list(cache, "sub-" + k[0])}
    L = dict(strips=[dict(zarr=zarr[s["asset"]], chunk=int(s["chunk"]), origin_um=[round(float(v), 4) for v in s["tr"]],
                          voxel_um=[round(float(v) / 32, 6) for v in s["scale"]]) for s in S], note=S[0]["note"])
    try:
        f = IL.estimate(EV.strips_of(S), S[0]["scale"])
    except ValueError as e:
        return {**L, "error": reason(e)}
    crops, keys = [], []
    for i, x, mid in EV.fine_places(S, f, CROPS):
        ident = L["strips"][i]["zarr"]
        level = EV.group(ident)[str(FINE)]
        c, shape = level.chunks[-3:], level.shape[-3:]
        z = int(mid / S[i]["scale"][0] * 8)
        z0 = min(max(z // c[0] * c[0], z - PLANES // 2), min((z // c[0] + 1) * c[0], shape[0]) - PLANES)   # in one chunk along z
        x0 = max(0, int(round(x * 8 / c[2])) - 1) * c[2]                       # two whole chunks along x
        crops.append((i, ident, z0, x0, min(shape[2], x0 + 2 * c[2])))
        if level.shards:                                                       # Zarr v3, files of up to 5 GB: `write` reads the crop from the archive
            continue
        keys.append(f"{ident}/{FINE}/.zarray")
        keys += [f"{ident}/{FINE}/0/0/{z0 // c[0]}/{b}/{a}" for b in range(-(-shape[1] // c[1]))
                 for a in range(x0 // c[2], -(-crops[-1][4] // c[2]))]
    return {**L, "field": f, "crops": crops, "keys": keys}


def add_rows(L, work):
    """The fine rows of a layer from its level-2 crops; returns what was done."""
    import zarr
    crops = []
    for _, ident, z0, x0, x1 in L["crops"]:
        local = os.path.join(work, "zarr", ident, str(FINE))
        a = zarr.open_array(local, mode="r") if os.path.exists(local) else EV.group(ident)[str(FINE)]
        if not os.path.exists(local) and not a.shards:
            raise SystemExit(f"{local} is missing: run s5cmd with level2.txt first")
        v = np.asarray(a[0, 0, z0:z0 + PLANES, :, x0:x1])
        if v.any():
            crops.append(v)
    if len(crops) < MIN_CROPS:
        return 0
    IL.refine_rows(L["field"], crops, np.asarray(L["field"].spacing_um) / 8)
    return len(crops)


def objects(prefix):
    """(key, ETag) of every object under a prefix of the archive's bucket."""
    token = ""
    while True:
        q = urllib.parse.urlencode({"list-type": 2, "prefix": prefix, **({"continuation-token": token} if token else {})})
        with urllib.request.urlopen(S3.removesuffix("zarr/") + "?" + q) as h:
            x = h.read().decode()
        yield from re.findall(r"<Key>(.*?)</Key>.*?<ETag>(.*?)</ETag>", x, re.S)
        token = (re.search(r"<NextContinuationToken>(.*?)</", x) or ["", ""])[1]
        if not token:
            return


def is_empty(ident):
    """No level of a strip holds a voxel other than 0: its stored chunks, if any, are all the same chunk of zeros. A strip in Zarr v3 is empty
    when no shard of it is stored; one with a shard counts as an image."""
    import numcodecs
    seen = {}                                                                  # level -> (ETag, key) of its chunks
    for key, tag in objects(f"zarr/{ident}/"):
        level, _, chunk = key.removeprefix(f"zarr/{ident}/").partition("/")
        if chunk == "zarr.json":
            continue                                                           # metadata
        if chunk.startswith("c/"):
            return False
        if chunk.rsplit("/", 1)[-1].startswith(".") or not level.isdigit() or not chunk:
            continue                                                           # metadata
        if seen.setdefault(level, (tag, chunk))[0] != tag:
            return False
    for level, (_, chunk) in seen.items():
        try:
            with urllib.request.urlopen(f"{S3}{ident}/{level}/.zarray") as h:
                meta = json.load(h)
        except urllib.error.HTTPError:
            return False                                                       # chunks that nothing describes: not known
        with urllib.request.urlopen(f"{S3}{ident}/{level}/{chunk}") as h:
            b = h.read()
        if meta["compressor"]:
            b = numcodecs.get_codec(meta["compressor"]).decode(b)
        if np.frombuffer(b, meta["dtype"]).any():
            return False
    return True


def empty(a):
    """Add `empty` to the files of the acquisitions with strips that hold no image data."""
    assets = strips()
    with open(os.path.join(a.out, "index.json")) as h:
        index = json.load(h)["acquisitions"]
    for k in acquisitions():
        if index.get("/".join(k)) != 1 or held(k):
            continue
        path = os.path.join(a.out, "_".join(k) + ".json")
        with open(path) as h:
            doc = json.load(h)
        known = {s["zarr"] for L in doc["layers"] for s in L["strips"]}
        rest = [r for r in assets if (r["sub"], r["session"], r["sample"], r["stain"]) == tuple(k) and r["zarr"] not in known]
        found = [dict(zarr=r["zarr"], chunk=r["chunk"]) for r in rest if is_empty(r["zarr"])]
        if rest:
            print("/".join(k), "not in the field:", *(r["chunk"] for r in rest), "| empty:", *(r["chunk"] for r in found), flush=True)
        if found != doc.pop("empty", []) or found:
            with open(path, "w") as h:
                json.dump({**doc, **({"empty": found} if found else {})}, h, separators=(",", ":"))


def write(a):
    with open(os.path.join(a.work, "fit.pkl"), "rb") as h:
        fits = pickle.load(h)
    os.makedirs(a.out, exist_ok=True)
    index = {"/".join(k): HELD for k in acquisitions() if held(k)}
    for r in fits:
        k = r["key"]
        name = "/".join(k)
        if not r["layers"] or "field" not in r["layers"][0]:                   # the first layer is the one the app shows
            index[name] = r.get("error") or r["layers"][0]["error"]
            continue
        if tuple(k) in BY_EYE:
            index[name] = SEEN
            continue
        doc = dict(version=1, acquisition=dict(zip(("sub", "session", "sample", "stain"), k)),
                   made=dict(git_blobs=code(), level=5, fine_level=FINE,
                             face_step_um=a.step, data="DANDI:000108 draft"), layers=[])
        for L in r["layers"]:
            d = dict(strips=L["strips"], positions=L["note"])
            if "field" in L:
                d.update(fine_crops=add_rows(L, a.work), warnings=L["field"].record["warnings"], **L["field"].pack(a.step))
            else:
                d["error"] = L["error"]
            doc["layers"].append(d)
        with open(os.path.join(a.out, "_".join(k) + ".json"), "w") as h:
            json.dump(doc, h, separators=(",", ":"))
        index[name] = 1
    with open(os.path.join(a.out, "index.json"), "w") as h:
        json.dump(dict(version=1, acquisitions=dict(sorted(index.items()))), h, indent=0)
    print(sum(v == 1 for v in index.values()), "of", len(index), "acquisitions have a field")


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("what", choices=("fit", "write", "empty"))
    p.add_argument("slabs", nargs="*", help="sub-X:sample:stain[:session]; default all")
    p.add_argument("--work", help="directory of fit and write")
    p.add_argument("--out", default="datasets/000108/illumination")
    p.add_argument("--strips", help="a list that build_asset_index.py wrote; default: read DANDI's manifest")
    p.add_argument("--step", type=float, default=1000.0, help="grid of the two faces, um")
    p.add_argument("--jobs", type=int, default=int(os.environ.get("SLURM_CPUS_PER_TASK", 1)))
    a = p.parse_args()
    global ASSETS
    ASSETS = a.strips
    if a.what == "empty":
        return empty(a)
    if not a.work:
        p.error("--work is required")
    if a.what == "write":
        return write(a)
    want = [t.removeprefix("sub-").split(":") for t in a.slabs]
    keys = [k for k in acquisitions() if not held(k) and (not want or any(
        w[:3] == [k[0], k[2], k[3]] and (len(w) < 4 or w[3] == k[1]) for w in want))]
    os.makedirs(os.path.join(a.work, "cache"), exist_ok=True)
    for s in sorted({k[0] for k in keys}):
        EV.asset_list(os.path.join(a.work, "cache"), "sub-" + s)
    with ProcessPoolExecutor(a.jobs) as ex:
        fits = list(ex.map(fit, [(k, a.work) for k in keys]))
    with open(os.path.join(a.work, "fit.pkl"), "wb") as h:
        pickle.dump(fits, h)
    with open(os.path.join(a.work, "level2.txt"), "w") as h:
        for q in sorted({q for r in fits for q in r["keys"]}):
            if not os.path.exists(os.path.join(a.work, "zarr", q)):
                h.write(f"cp s3://dandiarchive/zarr/{q} {os.path.join(a.work, 'zarr', q)}\n")
    for r in fits:
        print("/".join(r["key"]), r.get("error", ""), *(L.get("error") or f"{len(L['strips'])} strips, {len(L['crops'])} crops, {L['note']}"
                                                         for L in r["layers"]), sep=" | ")


if __name__ == "__main__":
    main()

"""The strips of a slab, from the archive: which are there, their coarse images, and where they lie at their corrected places. And the place of the slab in
the MRI (README.md in this folder). Only public images are read. Held-out slabs are never opened."""
import json
import os
import re
import sys
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import lib  # noqa: E402

sys.path.insert(0, str(lib.ROOT / "src"))
from allineate import strip_meta  # noqa: E402

NEEDED = ("archive.assets", "archive.zarr", "archive.folders", "level", "joins", "measured_on", "moves", "needs", "section_spacing_um")
PRIVATE = {
    "runs": 'for each strip that lost images: how much is missing before each image, and where the strip starts. Form: {"slabs": {"<sample>_<stain>": {"session", '
            '"strips": {"<strip>": {"used", "lost": [[number of the image, um missing before it]], "start_um", "start_today_um", "middle_layer"}}}}}',
    "decisions": 'what was decided by looking. Form: {"leave_out_strips": [{"sample", "stain", "strips"}], "faces_from": [{"sample", "stain", "from"}], '
                 '"bring_back": [{"sample", "stain"}], "places_added": [{"sample", "session", "stain", "strip", "checksum", "place_um"}]}'}


def use(path, **files):
    """Takes the parts slab_fit and slab_pieces of the settings. ``files``: the tables of PRIVATE that were given (path or None)."""
    global SETTINGS, API, S3, FOLDERS, LEVEL, K, SPACING, NAME
    lib.use(path)
    s = SETTINGS = lib.dataset_settings.load(path, "slab_pieces", NEEDED)
    for k, what in PRIVATE.items():
        if k in s["needs"] and not files.get(k):
            sys.exit(f"This dataset needs {k}.json, which is not public yet. Give it with --{k} FILE. It holds {what}. Nothing was written.")
        lib.TABLES[k] = lib.read(files[k]) if files.get(k) else {}
    API, S3, FOLDERS, LEVEL, SPACING = s["archive"]["assets"], s["archive"]["zarr"], s["archive"]["folders"], s["level"], s["section_spacing_um"]
    K = 2 ** LEVEL
    lib.TABLES.update(joins=lib.read(lib.ROOT / s["joins"])["slabs"], measured_on=lib.read(lib.ROOT / s["measured_on"])["strips"], moves=lib.read(lib.ROOT / s["moves"])["slabs"] if s["moves"] else {})
    NAME = re.compile(rf"sub-{lib.SUBJECT}/ses-(\w+)/micr/sub-{lib.SUBJECT}_ses-\w+?_sample-(\w+?)_stain-(\w+?)_run-(\d+)_chunk-(\d+)_SPIM\.ome\.zarr$")


def get(url, tries=5):
    for k in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=120) as f:
                return f.read()
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                return None
            if k == tries - 1:
                raise
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if k == tries - 1:
                raise
    return None


def list_inputs():
    """{path: Zarr id, date, size, checksum} of all strips of the subject, as the archive has them now"""
    out = {}
    for folder in FOLDERS:
        n = json.loads(get(f"{API}?path={folder}&page_size=1"))["count"]
        with ThreadPoolExecutor(6) as ex:
            pages = list(ex.map(lambda p: json.loads(get(f"{API}?path={folder}&metadata=true&page_size=200&page={p}")), range(1, -(-n // 200) + 1)))
        for r in (r for page in pages for r in page["results"]):
            if r["zarr"] and NAME.match(r["path"]):
                out[r["path"]] = dict(zarr=r["zarr"], modified=r["modified"], size=r["size"], checksum=r["metadata"].get("digest", {}).get("dandi:dandi-zarr-checksum"))
    return dict(sorted(out.items()))


def slabs_of(inputs):
    """{(sample, session): {stain: {strip number: path}}}, without the held-out samples"""
    out = {}
    for p in inputs:
        m = NAME.match(p)
        if m and not lib.held(m[2]) and m[4] == "1":
            out.setdefault((m[2], m[1]), {}).setdefault(m[3], {})[int(m[5])] = p
    return out


def decided(what, key, stain):
    """the entry of decisions.json for a stain of a slab, or None"""
    for d in lib.TABLES["decisions"].get(what, []):
        if d["sample"] == key[0] and d.get("session", key[1]) == key[1] and d["stain"] in (stain, "all"):
            return d
    return None


class Strips:
    """The strips of one stain of one slab: one coarse level, and where they lie. A place is the outer corner of the first voxel, um (z, y, x)."""

    def __init__(self, inputs, key, stain, cache):
        self.key, self.stain, self.cache, self.inputs = key, stain, Path(cache), inputs
        self.paths = slabs_of({p: v for p, v in inputs.items() if f"_sample-{key[0]}_" in p})[key][stain]
        with ThreadPoolExecutor(8) as ex:
            self.meta = dict(zip(self.paths, ex.map(lambda p: self._meta(inputs[p]), self.paths.values())))
        self.lost = [n for n, m in self.meta.items() if m is None]                      # no metadata in the archive
        self.meta = {n: m for n, m in self.meta.items() if m}
        size = [tuple(m["scale"]) for m in self.meta.values() if tuple(m["scale"]) != (1, 1, 1)]
        self.size = np.array(max(size, key=size.count), float) if size else np.ones(3)     # some strips state 1 um
        # The places were measured on certain files (measured_on.json). A strip whose file has changed since is shown as its new file states it,
        # so that nothing is moved twice.
        was = lib.TABLES["measured_on"]
        self.was = {n: was.get(inputs[self.paths[n]]["zarr"]) or next((was[i] for i in reversed(self.meta[n].get("was") or []) if i in was), None) for n in self.meta}      # also by the file that it replaces
        self.changed = [n for n, w in self.was.items() if not w or w[0] != inputs[self.paths[n]]["checksum"]]
        entry = lib.TABLES["joins"].get(f"{lib.SUBJECT}/{key[1]}/{key[0]}", {}).get("stains", {}).get(stain)
        self.stated = {n: np.array(m["translation"], float) for n, m in self.meta.items()}
        self.measured = entry is not None
        if entry:
            self.height = float(entry["h"])
            self.place = {int(r[0]): np.array(r[1:4], float) for r in entry["strips"] if int(r[0]) in self.meta}
            self.own_height = {int(r[0]): float(r[4]) for r in entry["strips"] if len(r) > 4}
            self.how = {int(s[1]): s[3] for s in entry["seams"]}                           # 1 measured, 2 usual step, 0 not known
            self.copies = entry.get("copies", [])
            for d in lib.TABLES["decisions"].get("places_added", []):                           # files that came back after the places were measured
                n = d["strip"]
                if (d["sample"], d["session"], d["stain"]) == (*key, stain) and n in self.meta and d["checksum"] == inputs[self.paths[n]]["checksum"]:
                    self.place[n], self.how[n] = np.array(d["place_um"], float), 1
            for n in self.changed:
                self.place[n], self.own_height[n] = self.stated[n], float(self.meta[n]["scale"][1])
                self.how.pop(n, None)
        else:                                                                               # not in the table: as stated
            self.height, self.place, self.own_height, self.how, self.copies = float(self.size[1]), dict(self.stated), {}, {}, []
        self.true_size = np.array([self.size[0], self.height, self.size[2]])
        # Images missing inside a strip. runs.json says how much is missing before each image of the camera; an image is a plane tilted by 45 degrees,
        # so its number is the column minus the layer.
        self.runs, self.shut = {}, {}
        g = lib.TABLES["runs"].get("slabs", {}).get(f"{key[0]}_{stain}", {})
        for n, e in ((int(n), e) for n, e in g.get("strips", {}).items()):
            if g["session"] != key[1] or n not in self.place or n in self.changed:
                continue
            if not e["used"]:                                                               # in one piece, or not shown
                if e["start_today_um"] is None:
                    del self.place[n]
                else:
                    self.place[n][2] = e["start_today_um"]
            else:
                self.runs[n] = np.array(e["lost"], float)                                   # image number, um missing before it
                self.place[n][2] = e["start_um"]
                self.shut[n] = e["middle_layer"]
        self.order = sorted(self.place, key=lambda n: self.place[n][1])

    def _meta(self, a):
        f = self.cache / "meta" / f"{a['zarr']}.json"
        if f.exists() and (d := lib.read(f))["checksum"] == a["checksum"] and d["meta"]:
            return d["meta"]
        z, s = get(f"{S3}{a['zarr']}/.zattrs"), get(f"{S3}{a['zarr']}/0/.zarray") or get(f"{S3}{a['zarr']}/1/.zarray")
        m = None
        if not z and (g := get(f"{S3}{a['zarr']}/zarr.json")):                              # Zarr v3, OME-Zarr 0.5 or 0.6
            q, s = strip_meta.describe(json.loads(g)["attributes"]), get(f"{S3}{a['zarr']}/0/zarr.json")
            if s and q.levels[0]:                                                           # its own place: with the correction, when the file carries one
                m = dict(translation=q.levels[0].translation, scale=q.levels[0].scale, shape=json.loads(s)["shape"][-3:], was=q.was, filled=q.filled)
        elif z and s:
            ds = json.loads(z)["multiscales"][0]["datasets"][0]
            t = {k: v for c in ds.get("coordinateTransformations", []) for k, v in c.items()}
            if "translation" in t:
                k = 1 if get(f"{S3}{a['zarr']}/0/.zarray") else 2
                m = dict(translation=t["translation"][-3:], scale=t.get("scale", [1, 1, 1])[-3:], shape=[n * k for n in json.loads(s)["shape"][-3:]])
        lib.write(f, dict(checksum=a["checksum"], meta=m))
        return m

    def volume(self, n):
        """the coarse level of a strip (z, y, x; uint16), or None; made from one of the two finer levels where the archive lacks it"""
        a = self.inputs[self.paths[n]]
        f = self.cache / f"level{LEVEL}" / f"{a['zarr']}.npz"
        if f.exists():
            with np.load(f) as d:
                if str(d["checksum"]) == str(a["checksum"]):
                    return d["v"] if d["v"].size else None
        v, how = None, "none"
        for lv in (LEVEL, LEVEL - 1, LEVEL - 2):
            v = level(a["zarr"], lv)
            if v is not None:
                for _ in range(LEVEL - lv):
                    v = half(v)
                how = lv
                break
        f.parent.mkdir(parents=True, exist_ok=True)
        tmp = f.with_name(f"{f.stem}.{os.getpid()}.tmp.npz")
        np.savez_compressed(tmp, v=np.zeros(0, np.uint16) if v is None else v, checksum=str(a["checksum"]), made_from=str(how))
        os.replace(tmp, f)
        return v

    def load(self):
        """[(number, volume)] of the strips that hold an image, from top to bottom"""
        with ThreadPoolExecutor(8) as ex:
            v = list(ex.map(self.volume, self.order))
        return [(n, self.opened(n, a) if n in self.runs else a) for n, a in zip(self.order, v) if a is not None]

    def lost_before(self, n, image):
        """um missing before an image of the camera (its number: column minus layer, voxels of level 0)"""
        r = self.runs[n]
        return r[np.clip(np.searchsorted(r[:, 0], image, side="right") - 1, 0, None), 1]

    def missing(self, n, x_um):
        """length missing before a place in the file, um from its first voxel; in the middle of the depth of the tissue"""
        return float(self.lost_before(n, x_um / self.size[2] - self.shut[n])) if n in self.runs else 0.0

    def opened(self, n, v, k=None):
        """a coarse level (made of k voxels) with the places of missing images as zeros, which stand for no data. Every voxel is moved, none is made up"""
        k = k or K
        size = self.true_size[2] * k
        z, x = np.arange(v.shape[0]), np.arange(v.shape[2])
        d = np.rint(self.lost_before(n, (x[None] - z[:, None]) * k) / size).astype(int)
        r = np.zeros(v.shape[:2] + (v.shape[2] + max(d.max(), 0),), v.dtype)
        for i in z:
            r[i][:, x + d[i]] = v[i]
        return r


def holes(S, n, v, k=None):
    """True where an opened strip has no voxel because its images are missing there, (z, x)"""
    k = k or K
    size, z, x = S.true_size[2] * k, np.arange(v.shape[0]), np.arange(S.meta[n]["shape"][2] // k)
    d = np.rint(S.lost_before(n, (x[None] - z[:, None]) * k) / size).astype(int)
    got = np.zeros((v.shape[0], v.shape[2]), bool)
    got[z[:, None], np.minimum(x + d, v.shape[2] - 1)] = True
    first, last = got.argmax(1), v.shape[2] - 1 - got[:, ::-1].argmax(1)
    i = np.arange(v.shape[2])[None]
    return ~got & ((i > first[:, None]) | (d[:, :1] > 0)) & (i < last[:, None])


def level(ident, lv):
    """One level of a strip, or None where less than half of it is in the archive or it holds only zeros."""
    import numcodecs
    m = get(f"{S3}{ident}/{lv}/.zarray")
    if not m:
        return level3(ident, lv)
    m = json.loads(m)
    shape, c = m["shape"][-3:], m["chunks"][-3:]
    codec = numcodecs.get_codec(m["compressor"]) if m["compressor"] else None
    out, idx = np.zeros(shape, np.uint16), list(np.ndindex(*[-(-n // k) for n, k in zip(shape, c)]))

    def one(i):
        b = get(f"{S3}{ident}/{lv}/0/0/" + "/".join(map(str, i)))
        if b is None:
            return False
        a = np.frombuffer(codec.decode(b) if codec else b, m["dtype"]).reshape(c)
        s = tuple(slice(k * n, min((k + 1) * n, e)) for k, n, e in zip(i, c, shape))
        out[s] = a[tuple(slice(0, q.stop - q.start) for q in s)]
        return True
    with ThreadPoolExecutor(16) as ex:
        have = sum(ex.map(one, idx))
    return out if have * 2 >= len(idx) and out.any() else None


def level3(ident, lv):
    """the same for Zarr v3: its files are fetched and zarr reads them (sharding, codecs)"""
    m = get(f"{S3}{ident}/{lv}/zarr.json")
    if not m:
        return None
    import zarr
    from zarr.core.buffer import default_buffer_prototype
    from zarr.core.sync import sync
    q, store = json.loads(m), zarr.storage.MemoryStore()
    grid = [-(-n // k) for n, k in zip(q["shape"], q["chunk_grid"]["configuration"]["chunk_shape"])]
    keys = ["c/" + "/".join(map(str, i)) for i in np.ndindex(*grid)]
    with ThreadPoolExecutor(8) as ex:
        files = dict(zip(keys, ex.map(lambda k: get(f"{S3}{ident}/{lv}/{k}"), keys)))
    for k, b in {"zarr.json": m, **files}.items():
        if b is not None:
            sync(store.set(k, default_buffer_prototype().buffer.from_bytes(b)))
    v = np.asarray(zarr.open_array(store, mode="r")).reshape(q["shape"][-3:]).astype(np.uint16)
    return v if sum(b is not None for b in files.values()) * 2 >= len(keys) and v.any() else None


def half(v, least=1, plain=False):
    """Mean over 2 x 2 x 2 voxels; 0 counts as no data unless ``plain``. ``least``: so many voxels must have data."""
    v = np.pad(v, [(0, n % 2) for n in v.shape], mode="edge" if plain else "constant")
    a, b, c = (n // 2 for n in v.shape)
    r = v.reshape(a, 2, b, 2, c, 2)
    if plain:
        return r.mean((1, 3, 5)).round().astype(v.dtype)
    n = (r > 0).sum((1, 3, 5), dtype=np.uint8)
    return np.where(n >= least, np.rint(r.sum((1, 3, 5), dtype=np.float64) / np.maximum(n, 1)), 0).astype(v.dtype)


def solve(X, Y, rounds=20):
    """Affine Y = X m + t (rows are points), by least squares that give far points less weight."""
    G, w = np.c_[X, np.ones(len(X))], np.ones(len(X))
    for _ in range(rounds):
        m = np.linalg.lstsq(G * w[:, None], Y * w[:, None], rcond=None)[0]
        r = np.linalg.norm(Y - G @ m, axis=1)
        w = 1 / np.sqrt(1 + (r / max(np.median(r) * 2, 20.0)) ** 2)
    return m.T, r


def slab_to_mri(key, strips):
    """One affine for the slab: corrected place (x, y, z), um -> the MRI's right, front, up, um. The first fit was made for each
    stain with the strips where the files state them (or put right by hand). Here the same tissue is taken at its corrected place, and one
    affine is laid through all stains. ``strips``: {stain: Strips}. Returns (3 x 4 matrix, what it moved by stain: median and 95 %, um)."""
    s = lib.TABLES["slabs"].get(key[0])
    if not s or not s["shown"]:
        return None, {}
    X, Y, who = [], [], []
    for st, S in strips.items():
        e = s["stains"].get(st)
        if not e or "left_out" in e or e.get("session", s["session"]) != key[1]:
            continue
        ident = {S.inputs[p]["zarr"]: n for n, p in S.paths.items()}
        ident.update({z: n for n, m in S.meta.items() if not m.get("filled") for z in m.get("was") or []})       # the fit names the files of its time
        ms = e.get("strip_matrices") or [e["scanner_um_from_file_um"]] * len(e["strips"])
        for z, m in zip(e["strips"], ms):
            n = ident.get(z)
            if n not in S.place or S.missing(n, 1e9) > 200:                  # its middle is not where one place puts it
                continue
            m, shape = np.array(m), np.array(S.meta[n]["shape"])
            mid = shape[0] * S.size[0] / 2
            i = np.array([[(mid + dz) / S.size[0], fy * shape[1], fx * shape[2]] for dz in (-400, 0, 400) for fy in (.1, .5, .9) for fx in (.1, .5, .9)])
            _, at, size = S.was[n] or (None, S.stated[n], S.meta[n]["scale"])                 # what the file said when the fit was made
            f, t = i * np.array(size) + np.array(at), i * S.true_size + S.place[n]
            Y.append(f[:, ::-1] @ m[:, :3].T + m[:, 3])
            X.append(t[:, ::-1])
            who += [str(st)] * len(i)
    if not X:
        return None, {}
    X, Y, who = np.concatenate(X), np.concatenate(Y), np.array(who)
    c = X.mean(0)                                                                           # places are up to 360 mm from 0
    m, r = solve(X - c, Y)
    m = np.c_[m[:, :3], m[:, 3] - m[:, :3] @ c]
    return m, {st: [round(float(v)) for v in np.percentile(r[who == st], [50, 95])] for st in dict.fromkeys(who.tolist())}


def moved(key, M):
    """the place of the first fit with the later move of the slab in its plane (approve.py)"""
    D = lib.TABLES["moves"].get(" ".join(key))
    if M is None or D is None:
        return M
    D = np.array(D)
    return np.c_[D[:, :3] @ M[:, :3], D[:, :3] @ M[:, 3] + D[:, 3]]

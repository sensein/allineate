"""Sparse label store: schema, provenance, versions, diffs and project-file conversion (issue #10).

The schema itself is documented in ``docs/labels/SCHEMA.md``; the QA protocol and the pseudo-label decision in
``docs/labels/QA.md``. In short:

* A :class:`LabelDocument` refers to one image volume (a DANDI asset at one pyramid level) and holds
  - *label sets*: chunked, sparse voxel arrays. ``semantic`` sets store class ids (uint8) plus a per-voxel provenance
    id array (uint16); ``instance`` sets store instance ids (uint32) plus an instance table (id -> class, provenance).
  - *annotations*: vector objects (points, polylines, polygons on a plane, boxes) in physical micrometres.
  - a *provenance* table: who or what made each label (source, tool, annotator, date, confidence).
  - a *version* record and history (content hash, parent hash, author, date, message).
* Voxel value 0 always means "not annotated" (sparse). Explicit background is class 1. ``unknown`` (254) and
  ``ignore`` (255) are excluded from training losses and from evaluation.
* On disk a document is a directory: ``labels.json`` (manifest, canonical JSON with per-chunk hashes),
  ``annotations.json`` (one canonical JSON list, so ``git diff`` shows annotation edits) and zarr v2 arrays under
  ``arrays/<set>/{labels,prov}``. In memory and in the project file (issue #22) arrays are dicts of chunks,
  encoded as zlib + base64 with a sha256 per chunk.

Agreement between two label sources (two annotators, or a model and a pseudo-label pipeline) is *consistency*, not
validation. Only human or consensus labels in the gold set are used to estimate accuracy; pseudo-labels from Cellpose,
StarDist, cellfinder or hand-written programs are weak training labels only (see :class:`PseudoLabelPolicy`).

Only numpy is needed for the in-memory and project-dict paths; zarr (v2) is imported lazily for the directory store.
"""
from __future__ import annotations

import base64
import copy
import datetime as _dt
import hashlib
import json
import math
import os
import re
import shutil
import zlib
from collections.abc import Iterable
from dataclasses import dataclass, field
from itertools import pairwise, product
from pathlib import Path
from typing import Any

import numpy as np

SCHEMA = "allineate.labels"
# 1.5.0: the records of shapes that are no longer in the document, `records`, and the history of each shape (issue #451)
# 1.6.0: a shape may lie on a tilted plane (issue #461)
SCHEMA_VERSION = "1.6.0"
# What a document without a shape on a tilted plane is written as: it is the same as before 1.6.0, so older readers open it
PLAIN_VERSION = "1.5.0"
# The oldest label format this library opens. 1.4.0 changed what an outline marks (holes and separate pieces, and a
# polygon without its fill marks nothing), and there is no release before it, so an older document is refused with a
# message, not read in another way (docs/labels/SCHEMA.md, "Compatibility").
OLDEST_VERSION = "1.4.0"
# The author of the version LabelDocument.from_dict records when it rewrites a document whose stored version held (#261)
REREAD_AUTHOR = SCHEMA
PROJECT_SCHEMA = "allineate.project"
PROJECT_SCHEMA_VERSION = "0.1.0"

UNLABELED = 0
BACKGROUND = 1
UNKNOWN = 254
IGNORE = 255

# Label set names: letters, digits, "_" and "-", 1 to SET_NAME_MAX characters. Project files use set names as path
# segments with this limit; both project readers (allineate.project and packages/annotate project.ts) and the merge's
# <task>__<author> names share it (issue #130).
SET_NAME_MAX = 64
SET_NAME_RE = re.compile(rf"^[A-Za-z0-9_-]{{1,{SET_NAME_MAX}}}$")


class SchemaError(ValueError):
    """Raised when a document or project dict does not follow the label schema."""

    def __init__(self, errors: list[str] | str):
        self.errors = [errors] if isinstance(errors, str) else list(errors)
        super().__init__("; ".join(self.errors))


# Caps a reader enforces on a label document before it decodes anything (security review F12, issue #77): label
# files are exchanged between people, and zlib expands up to about 1000 to 1. The project file readers (allineate.project,
# and PROJECT_LIMITS in packages/annotate/src/project.ts for the page) use the same numbers (docs/project/SCHEMA.md).
LIMITS = {
    "label_sets": 64,               # label sets in one document
    "chunks": 50000,                # stored chunks of all arrays together (as many as a project file has entries)
    "chunk_voxels": 256 ** 3,       # voxels in one chunk, from the declared chunk shape
    "label_bytes": 2 ** 31,         # decoded bytes of all stored chunks, from the declared shapes
    "provenance": 65535,            # provenance records (their ids are uint16 voxel values)
    "annotations": 200000,
    "records": 200000,              # the records of shapes that are no longer in the document (issue #451)
    "outline_points": 10000,        # points of one polygon, all its rings together, or polyline (MAX_VERTICES of the page's tracing)
}
_DTYPE_BYTES = {"uint8": 1, "uint16": 2, "uint32": 4}


def positive_ints(x, n: int) -> bool:
    """A list of ``n`` positive integers: JSON integers only, so not ``10.0`` (equal to ``10`` in Python, but the caps
    count it as nothing) nor ``true``. Shapes and chunk shapes of label arrays must be these (issue #77)."""
    return isinstance(x, list) and len(x) == n and all(isinstance(v, int) and not isinstance(v, bool) and v > 0
                                                       for v in x)


def chunk_nbytes(a: dict, key: str) -> int:
    """Decoded bytes of chunk ``key`` ("i.j.k") of an array dict, clipped to the array bounds as chunks are stored; 0
    for a key outside the chunk grid or a malformed array (validation reports those)."""
    shape, ch = a.get("shape"), a.get("chunks")
    parts = key.split(".") if isinstance(key, str) else []
    if not (positive_ints(shape, len(parts)) and positive_ints(ch, len(parts)) and all(p.isdigit() for p in parts)):
        return 0
    n = _DTYPE_BYTES.get(a.get("dtype"), 4)
    for i, p in enumerate(parts):
        n *= max(0, min(ch[i], shape[i] - int(p) * ch[i]))
    return n


def _array_caps(a: Any, where: str, lim: dict) -> tuple[list[str], int, int]:
    """(errors, stored chunks, decoded bytes) of one array dict, from its declared chunk shape and chunk keys only."""
    ch = a.get("chunks") if isinstance(a, dict) else None
    if not (isinstance(ch, list) and positive_ints(ch, len(ch)) and isinstance(a.get("data"), dict)):
        return [], 0, 0
    vox = math.prod(a["chunks"])
    if vox > lim["chunk_voxels"]:
        return [f"{where}.chunks: {a['chunks']} is {vox} voxels per chunk (limit {lim['chunk_voxels']})"], 0, 0
    n = len(a["data"])
    if n > lim["chunks"]:
        return [], n, 0                 # reported with the document's total; not worth summing
    return [], n, sum(chunk_nbytes(a, k) for k in a["data"])


def limit_errors(d: Any, limits: dict | None = None) -> list[str]:
    """The caps of :data:`LIMITS` on a label document dict (the JSON form or a project's ``entries`` form), from
    declared shapes and list lengths only: nothing is decoded, so a reader can refuse an oversized document before it
    allocates anything for it. Malformed parts are skipped (:func:`validate` reports them). ``limits`` overrides caps."""
    lim = {**LIMITS, **(limits or {})}
    if not isinstance(d, dict):
        return []
    e = []
    for key, cap, what in (("label_sets", "label_sets", "label sets"), ("provenance", "provenance", "records"),
                           ("annotations", "annotations", "annotations"), ("records", "records", "records")):
        v = d.get(key)
        if isinstance(v, (list, dict)) and len(v) > lim[cap]:
            e.append(f"{key}: {len(v)} {what} (limit {lim[cap]})")
    if e:
        return e
    chunks = nbytes = 0
    sets = d.get("label_sets")
    for name, s in sets.items() if isinstance(sets, dict) else ():
        for an in ("labels", "prov"):
            ae, n, b = _array_caps(s.get(an) if isinstance(s, dict) else None, f"label_sets[{name}].{an}", lim)
            e += ae
            chunks, nbytes = chunks + n, nbytes + b
    if chunks > lim["chunks"]:
        e.append(f"label_sets: {chunks} stored chunks (limit {lim['chunks']})")
    elif nbytes > lim["label_bytes"]:
        e.append(f"label_sets: the chunks decode to {nbytes} bytes (limit {lim['label_bytes']})")
    for i, a in enumerate(d.get("annotations") or []):
        g = a.get("geometry") if isinstance(a, dict) else None
        for key in ("vertices_um", "points_um"):
            pts = g.get(key) if isinstance(g, dict) else None
            if isinstance(pts, list) and len(pts) > lim["outline_points"]:
                e.append(f"annotations[{i}].geometry.{key}: {len(pts)} points (limit {lim['outline_points']})")
        rings = g.get("rings_um") if isinstance(g, dict) else None
        if isinstance(rings, list):
            n = sum(len(r) for r in [g.get("vertices_um"), *rings] if isinstance(r, list))
            if max(n, len(rings)) > lim["outline_points"]:
                e.append(f"annotations[{i}].geometry.rings_um: {n} points in {len(rings) + 1} rings (limit {lim['outline_points']})")
    return e


def inflate_exact(z: bytes, want: int, where: str) -> bytes:
    """Decompress one zlib stream that must hold exactly ``want`` bytes. It never expands past ``want + 1`` bytes: a
    stream that would decompress further (a zlib bomb, or a chunk shape that does not match its data) is refused."""
    d = zlib.decompressobj()
    try:
        raw = d.decompress(z, want + 1)
    except zlib.error as e:
        raise SchemaError(f"{where}: corrupt zlib data ({e})") from None
    if len(raw) != want or not d.eof or d.unconsumed_tail:
        raise SchemaError(f"{where}: does not decode to exactly {want} bytes")
    return raw


# --------------------------------------------------------------------------------------------- classes


@dataclass(frozen=True)
class ClassDef:
    id: int
    name: str
    kind: str  # "instance" (countable objects), "semantic" (regions), "special"
    parent: str | None
    description: str


CLASSES: tuple[ClassDef, ...] = (
    ClassDef(1, "background", "special", None, "Confirmed: none of the foreground classes of this label set."),
    ClassDef(2, "nucleus_soma", "instance", "tissue", "A cell nucleus or soma (one instance per cell)."),
    ClassDef(3, "vessel_segment", "instance", "tissue", "A blood-vessel segment between branch points."),
    ClassDef(4, "tissue", "semantic", None, "Any tissue (vs. mounting medium / empty slide)."),
    ClassDef(5, "cortex", "semantic", "tissue", "Cerebral cortex (grey matter), layer not specified."),
    ClassDef(6, "white_matter", "semantic", "tissue", "White matter."),
    ClassDef(7, "layer_1", "semantic", "cortex", "Cortical layer I."),
    ClassDef(8, "layer_2", "semantic", "cortex", "Cortical layer II."),
    ClassDef(9, "layer_3", "semantic", "cortex", "Cortical layer III."),
    ClassDef(10, "layer_4", "semantic", "cortex", "Cortical layer IV."),
    ClassDef(11, "layer_5", "semantic", "cortex", "Cortical layer V."),
    ClassDef(12, "layer_6", "semantic", "cortex", "Cortical layer VI."),
    ClassDef(UNKNOWN, "unknown", "special", None, "Looked at, could not decide. Excluded from loss and metrics."),
    ClassDef(IGNORE, "ignore", "special", None, "Excluded region (artefact, strip seam, fold, bubble)."),
)
CLASS_BY_ID = {c.id: c for c in CLASSES}
CLASS_BY_NAME = {c.name: c for c in CLASSES}
EXCLUDED_IDS = frozenset({UNLABELED, UNKNOWN, IGNORE})


def class_id(name_or_id: str | int) -> int:
    if isinstance(name_or_id, (int, np.integer)):
        if int(name_or_id) not in CLASS_BY_ID:
            raise SchemaError(f"unknown class id {name_or_id}")
        return int(name_or_id)
    if name_or_id not in CLASS_BY_NAME:
        raise SchemaError(f"unknown class name {name_or_id!r}")
    return CLASS_BY_NAME[name_or_id].id


def ancestors(name_or_id: str | int) -> list[str]:
    """Class hierarchy upwards, e.g. layer_3 -> [cortex, tissue]. A layer label implies cortex and tissue."""
    c = CLASS_BY_ID[class_id(name_or_id)]
    out = []
    while c.parent is not None:
        out.append(c.parent)
        c = CLASS_BY_NAME[c.parent]
    return out


# --------------------------------------------------------------------------------------------- provenance

SOURCES = ("human", "consensus", "pseudo", "program")
WEAK_SOURCES = frozenset({"pseudo", "program"})
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$")


def _now() -> str:
    return _dt.datetime.now(_dt.UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


@dataclass
class Provenance:
    """Who or what produced a label. ``source``: human | consensus | pseudo | program.

    * human: drawn by one annotator in the viewer (``annotator`` required).
    * consensus: adjudicated from several human annotations (``annotator`` = adjudicator; ``derived_from`` = ids).
    * pseudo: output of a model (Cellpose, StarDist, cellfinder, VesselBoost, our own trained models): ``tool`` required.
    * program: output of a hand-written program (pilot transformer programs, thresholds): ``tool`` required.
    """

    id: int
    source: str
    date: str
    tool: str | None = None
    tool_version: str | None = None
    annotator: str | None = None
    confidence: float | None = None
    params: dict = field(default_factory=dict)
    derived_from: list[int] = field(default_factory=list)
    notes: str = ""

    @property
    def is_weak(self) -> bool:
        return self.source in WEAK_SOURCES

    def to_dict(self) -> dict:
        d = {"id": self.id, "source": self.source, "date": self.date}
        for k in ("tool", "tool_version", "annotator", "confidence"):
            if getattr(self, k) is not None:
                d[k] = getattr(self, k)
        if self.params:
            d["params"] = self.params
        if self.derived_from:
            d["derived_from"] = list(self.derived_from)
        if self.notes:
            d["notes"] = self.notes
        return d

    @classmethod
    def from_dict(cls, d: dict) -> Provenance:
        return cls(id=int(d["id"]), source=d["source"], date=d["date"], tool=d.get("tool"),
                   tool_version=d.get("tool_version"), annotator=d.get("annotator"), confidence=d.get("confidence"),
                   params=dict(d.get("params", {})), derived_from=list(d.get("derived_from", [])),
                   notes=d.get("notes", ""))


def _validate_provenance(d: Any, where: str) -> list[str]:
    e = []
    if not isinstance(d, dict):
        return [f"{where}: must be an object"]
    if not isinstance(d.get("id"), int) or isinstance(d.get("id"), bool) or not 1 <= d["id"] <= 65535:
        e.append(f"{where}.id: integer in 1..65535 required")
    if d.get("source") not in SOURCES:
        e.append(f"{where}.source: one of {SOURCES} required, got {d.get('source')!r}")
    if not isinstance(d.get("date"), str) or not _DATE_RE.match(d.get("date", "")):
        e.append(f"{where}.date: ISO 8601 date/time required")
    if d.get("source") in ("human", "consensus") and not d.get("annotator"):
        e.append(f"{where}.annotator: required for source {d.get('source')!r}")
    if d.get("source") in WEAK_SOURCES and not d.get("tool"):
        e.append(f"{where}.tool: required for source {d.get('source')!r}")
    c = d.get("confidence")
    if c is not None and (not isinstance(c, (int, float)) or isinstance(c, bool) or not 0.0 <= c <= 1.0
                          or math.isnan(c)):
        e.append(f"{where}.confidence: number in [0, 1] or absent")
    if "params" in d and not isinstance(d["params"], dict):
        e.append(f"{where}.params: object required")
    if "derived_from" in d and not (isinstance(d["derived_from"], list)
                                    and all(isinstance(i, int) for i in d["derived_from"])):
        e.append(f"{where}.derived_from: list of provenance ids required")
    allowed = {"id", "source", "date", "tool", "tool_version", "annotator", "confidence", "params", "derived_from",
               "notes"}
    extra = set(d) - allowed
    if extra:
        e.append(f"{where}: unknown keys {sorted(extra)}")
    return e


# --------------------------------------------------------------------------------------------- sparse arrays

Region = tuple[slice, ...]


def _norm_region(region, shape) -> Region:
    if region is None:
        return tuple(slice(0, s) for s in shape)
    if len(region) != len(shape):
        raise ValueError(f"region has {len(region)} dims, array has {len(shape)}")
    out = []
    for r, s in zip(region, shape):
        if isinstance(r, (int, np.integer)):
            r = slice(int(r), int(r) + 1)
        start, stop, step = r.indices(s)
        if step != 1:
            raise ValueError("strided regions are not supported")
        out.append(slice(start, max(start, stop)))
    return tuple(out)


class SparseLabelArray:
    """A chunked array where only non-empty chunks exist (all-zero chunks are dropped).

    Chunks are stored clipped to the array bounds; keys are chunk-grid index tuples, serialised as ``"i.j.k"``
    (the zarr v2 key convention), so a chunk maps one-to-one to a zarr chunk file.
    """

    def __init__(self, shape, chunks, dtype):
        self.shape = tuple(int(s) for s in shape)
        self.chunks = tuple(int(c) for c in chunks)
        self.dtype = np.dtype(dtype)
        if len(self.shape) != len(self.chunks) or any(c <= 0 for c in self.chunks):
            raise ValueError("chunks must be positive and match shape rank")
        if self.dtype not in (np.dtype("uint8"), np.dtype("uint16"), np.dtype("uint32")):
            raise ValueError(f"unsupported dtype {self.dtype}")
        self.data: dict[tuple[int, ...], np.ndarray] = {}

    # -- geometry
    def chunk_slices(self, key) -> Region:
        return tuple(slice(k * c, min((k + 1) * c, s)) for k, c, s in zip(key, self.chunks, self.shape))

    def _keys_for(self, region: Region) -> Iterable[tuple[int, ...]]:
        ranges = [range(r.start // c, (r.stop - 1) // c + 1) if r.stop > r.start else range(0)
                  for r, c in zip(region, self.chunks)]
        return product(*ranges)

    # -- access
    def get(self, region=None) -> np.ndarray:
        region = _norm_region(region, self.shape)
        out = np.zeros([r.stop - r.start for r in region], self.dtype)
        for key in self._keys_for(region):
            ch = self.data.get(key)
            if ch is None:
                continue
            cs = self.chunk_slices(key)
            lo = [max(r.start, c.start) for r, c in zip(region, cs)]
            hi = [min(r.stop, c.stop) for r, c in zip(region, cs)]
            if any(h <= l for l, h in zip(lo, hi)):
                continue
            dst = tuple(slice(l - r.start, h - r.start) for l, h, r in zip(lo, hi, region))
            src = tuple(slice(l - c.start, h - c.start) for l, h, c in zip(lo, hi, cs))
            out[dst] = ch[src]
        return out

    def set(self, region, value, mask=None) -> None:
        """Write ``value`` (scalar or array of the region's shape) where ``mask`` (bool, region shape) is True."""
        region = _norm_region(region, self.shape)
        rshape = tuple(r.stop - r.start for r in region)
        val = np.broadcast_to(np.asarray(value), rshape)
        if np.any(val < 0) or np.any(val > np.iinfo(self.dtype).max):
            raise ValueError(f"values out of range for {self.dtype}")
        m = None if mask is None else np.broadcast_to(np.asarray(mask, bool), rshape)
        for key in self._keys_for(region):
            cs = self.chunk_slices(key)
            lo = [max(r.start, c.start) for r, c in zip(region, cs)]
            hi = [min(r.stop, c.stop) for r, c in zip(region, cs)]
            if any(h <= l for l, h in zip(lo, hi)):
                continue
            src = tuple(slice(l - r.start, h - r.start) for l, h, r in zip(lo, hi, region))
            dst = tuple(slice(l - c.start, h - c.start) for l, h, c in zip(lo, hi, cs))
            ch = self.data.get(key)
            if ch is None:
                ch = np.zeros([c.stop - c.start for c in cs], self.dtype)
            if m is None:
                ch[dst] = val[src]
            else:
                sub = ch[dst]
                sub[m[src]] = val[src][m[src]]
                ch[dst] = sub
            if ch.any():
                self.data[key] = ch
            else:
                self.data.pop(key, None)

    def clear(self, region=None, mask=None) -> None:
        self.set(region, 0, mask)

    # -- summaries
    def keys(self) -> list[str]:
        return sorted(".".join(map(str, k)) for k in self.data)

    def counts(self) -> dict[int, int]:
        tot: dict[int, int] = {}
        for ch in self.data.values():
            v, n = np.unique(ch, return_counts=True)
            for a, b in zip(v.tolist(), n.tolist()):
                if a:
                    tot[a] = tot.get(a, 0) + b
        return dict(sorted(tot.items()))

    def chunk_hash(self, key) -> str:
        ch = self.data[key]
        return hashlib.sha256(np.ascontiguousarray(ch).tobytes()).hexdigest()

    def copy(self) -> SparseLabelArray:
        a = SparseLabelArray(self.shape, self.chunks, self.dtype)
        a.data = {k: v.copy() for k, v in self.data.items()}
        return a

    def equals(self, other: SparseLabelArray) -> bool:
        return (self.shape == other.shape and self.chunks == other.chunks and self.dtype == other.dtype
                and self.data.keys() == other.data.keys()
                and all(np.array_equal(self.data[k], other.data[k]) for k in self.data))

    # -- encoding (project dict)
    def to_dict(self) -> dict:
        chunks = {}
        for key in sorted(self.data):
            raw = np.ascontiguousarray(self.data[key]).astype(self.dtype.newbyteorder("<"), copy=False).tobytes()
            chunks[".".join(map(str, key))] = {"data": base64.b64encode(zlib.compress(raw, 6)).decode("ascii"),
                                                "sha256": hashlib.sha256(raw).hexdigest()}
        return {"shape": list(self.shape), "chunks": list(self.chunks), "dtype": self.dtype.name,
                "encoding": "zlib+base64", "order": "C", "byteorder": "little", "fill_value": 0, "data": chunks}

    @classmethod
    def from_dict(cls, d: dict) -> SparseLabelArray:
        """Decode an array dict. The caps of :data:`LIMITS` (chunk shape, chunk count, decoded bytes) are checked
        before anything is decompressed; each chunk decompresses to exactly its size or is refused (:func:`inflate_exact`).
        Shape and chunk shape must be lists of positive integers (:func:`positive_ints`): the caps count them as declared."""
        shape = d.get("shape")
        if not (isinstance(shape, list) and positive_ints(shape, len(shape)) and positive_ints(d.get("chunks"), len(shape))):
            raise SchemaError("array: shape and chunks must be lists of positive integers, one per axis")
        a = cls(shape, d["chunks"], d["dtype"])
        if d.get("encoding", "zlib+base64") != "zlib+base64":
            raise SchemaError(f"unsupported chunk encoding {d.get('encoding')!r}")
        errs, n, nbytes = _array_caps({**d, "chunks": list(a.chunks), "data": d.get("data", {})}, "array", LIMITS)
        if errs or n > LIMITS["chunks"] or nbytes > LIMITS["label_bytes"]:
            raise SchemaError(errs or f"array: {n} chunks decoding to {nbytes} bytes "
                                      f"(limits {LIMITS['chunks']} chunks, {LIMITS['label_bytes']} bytes)")
        grid = [math.ceil(s / c) for s, c in zip(a.shape, a.chunks)]
        for skey, rec in d.get("data", {}).items():
            key = tuple(int(x) for x in skey.split("."))
            if len(key) != len(grid) or not all(0 <= k < g for k, g in zip(key, grid)):
                raise SchemaError(f"chunk {skey}: outside the chunk grid {grid}")
            shp = [c.stop - c.start for c in a.chunk_slices(key)]
            raw = inflate_exact(base64.b64decode(rec["data"]), int(np.prod(shp)) * a.dtype.itemsize, f"chunk {skey}")
            if hashlib.sha256(raw).hexdigest() != rec["sha256"]:
                raise SchemaError(f"chunk {skey}: sha256 mismatch (corrupt or edited data)")
            ch = np.frombuffer(raw, a.dtype.newbyteorder("<")).astype(a.dtype).reshape(shp)
            if ch.any():
                a.data[key] = ch
        return a


# --------------------------------------------------------------------------------------------- document


@dataclass
class VolumeRef:
    """The image grid labels refer to. Arrays are in voxels of this grid; annotations in micrometres."""

    shape: tuple[int, int, int]
    voxel_size_um: tuple[float, float, float]
    origin_um: tuple[float, float, float] = (0.0, 0.0, 0.0)
    dandiset: str | None = None
    asset: str | None = None  # DANDI asset path or id
    level: int = 0
    axes: str = "zyx"
    snapshot_id: str | None = None  # snapshot-bank view id (issue #8), if labels belong to a bank view
    orientation: tuple[int, ...] = ()  # EXIF orientation of each z plane's file; places are of the turned image (issue #272)
    pixel_axes: tuple[str, ...] = ()  # axes whose voxel size is not known: their "micrometres" count pixels (issue #269)
    places: str | None = None  # strips of a slab: "corrected 3.4" (version of the places), "stated" (as in the archive) or "mixed" (issue #295, allineate.places)
    content: str | None = None  # what an OME-Zarr held when the labels were made: 6 hex digits per file, or "......" (issue #320)

    def to_dict(self) -> dict:
        d = {"shape": list(self.shape), "voxel_size_um": list(self.voxel_size_um), "origin_um": list(self.origin_um),
             "level": self.level, "axes": self.axes}
        for k in ("dandiset", "asset", "snapshot_id", "places", "content"):
            if getattr(self, k) is not None:
                d[k] = getattr(self, k)
        if self.orientation:
            d["orientation"] = list(self.orientation)
        if self.pixel_axes:
            d["pixel_axes"] = list(self.pixel_axes)
        return d

    @classmethod
    def from_dict(cls, d: dict) -> VolumeRef:
        return cls(shape=tuple(d["shape"]), voxel_size_um=tuple(d["voxel_size_um"]),
                   origin_um=tuple(d.get("origin_um", (0.0, 0.0, 0.0))), dandiset=d.get("dandiset"),
                   asset=d.get("asset"), level=int(d.get("level", 0)), axes=d.get("axes", "zyx"),
                   snapshot_id=d.get("snapshot_id"), orientation=tuple(d.get("orientation", ())),
                   pixel_axes=tuple(d.get("pixel_axes", ())), places=d.get("places"), content=d.get("content"))

    def um_to_voxel(self, p_um) -> np.ndarray:
        return (np.asarray(p_um, float) - np.asarray(self.origin_um)) / np.asarray(self.voxel_size_um)


TASKS = {
    "cells": ("instance", {"background", "nucleus_soma", "unknown", "ignore"}),
    "vessels": ("instance", {"background", "vessel_segment", "unknown", "ignore"}),
    "tissue": ("semantic", {"background", "tissue", "unknown", "ignore"}),
    "regions": ("semantic", {"background", "cortex", "white_matter", "unknown", "ignore"}),
    "layers": ("semantic", {"background", "layer_1", "layer_2", "layer_3", "layer_4", "layer_5", "layer_6",
                            "white_matter", "unknown", "ignore"}),
}


@dataclass
class LabelSet:
    """One task's voxel labels. ``semantic``: ``labels`` holds class ids and ``prov`` per-voxel provenance ids.
    ``instance``: ``labels`` holds instance ids and ``instances`` maps id -> {"class": id, "prov": id}."""

    name: str
    task: str
    kind: str
    labels: SparseLabelArray
    prov: SparseLabelArray | None = None
    instances: dict[int, dict] = field(default_factory=dict)

    @property
    def allowed_classes(self) -> set[int]:
        return {CLASS_BY_NAME[n].id for n in TASKS[self.task][1]}


@dataclass
class Annotation:
    """A vector annotation in micrometres (axes ``zyx``).

    type = point (``position_um``), polyline (``points_um``, optional ``radius_um``; vessel centrelines),
    polygon (``plane`` = {"axis": "z"|"y"|"x", "position_um": v}, ``vertices_um`` 2-D in the other two axes, in order),
    since 1.6.0 also ``plane`` = {"point_um", "a", "b"}, a tilted plane (:func:`is_tilted`),
    since 1.4.0 with ``rings_um``, more rings for holes and further pieces (:func:`polygon_rings`),
    box (``min_um``, ``max_um``). ``label_set`` + ``instance`` optionally link it to a voxel instance.

    Since 1.1.0 (vector shapes, issue #145): a polyline may be bound to a plane (``plane``, as a polygon's; every point lies on
    it); ``label`` is a label record (``source``: list | ontology | text, ``text``, and ``list`` / ``class`` / ``term`` ...),
    ``author`` and ``created`` say who drew the annotation and when. Since 1.2.0 (issue #148) a label's ``term`` is a CURIE,
    its ``iri`` an absolute http(s) IRI, and an ontology label names its term, IRI and ``ontology`` (``version``: the
    release). Keys this version does not know are kept in ``extra`` and written back.
    """

    id: str
    type: str
    cls: int
    prov: int
    geometry: dict
    label_set: str | None = None
    instance: int | None = None
    properties: dict = field(default_factory=dict)
    label: dict | None = None
    author: str | None = None
    created: str | None = None
    extra: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        d = {**copy.deepcopy(self.extra), "id": self.id, "type": self.type, "class": CLASS_BY_ID[self.cls].name,
             "prov": self.prov, "geometry": self.geometry}
        for k in ("label_set", "instance", "label", "author", "created"):
            if getattr(self, k) is not None:
                d[k] = getattr(self, k)
        if self.properties:
            d["properties"] = self.properties
        return d

    @classmethod
    def from_dict(cls, d: dict) -> Annotation:
        return cls(id=d["id"], type=d["type"], cls=class_id(d["class"]), prov=int(d["prov"]),
                   geometry=copy.deepcopy(d["geometry"]), label_set=d.get("label_set"),
                   instance=d.get("instance"), properties=copy.deepcopy(d.get("properties", {})),
                   label=copy.deepcopy(d.get("label")), author=d.get("author"), created=d.get("created"),
                   extra={k: copy.deepcopy(v) for k, v in d.items() if k not in _ANNOTATION_KEYS})


ANNOTATION_TYPES = ("point", "polyline", "polygon", "box")
_ANNOTATION_KEYS = frozenset({"id", "type", "class", "prov", "geometry", "label_set", "instance", "properties", "label",
                              "author", "created"})
LABEL_SOURCES = ("list", "ontology", "text")
SHAPE_KINDS = ("line", "polygon", "freehand")   # properties.kind of the viewer's traced shapes (issue #145)
_KNOWN_KEYS = frozenset({"schema", "schema_version", "doc_id", "volume", "classes", "provenance", "label_sets",
                         "annotations", "records", "numbers", "version", "history", "extra"})
_LABEL_CODE = re.compile(r"[0-9a-f]{8}")


def join_numbers(*lists) -> dict[str, int]:
    """The highest number that a shape of each label ever got, over several documents: ``{code of the label: number}``
    (``numbers``; docs/labels/SCHEMA.md). What is no such entry is left out."""
    out: dict[str, int] = {}
    for d in lists:
        for k, n in d.items() if isinstance(d, dict) else ():
            if _LABEL_CODE.fullmatch(str(k)) and type(n) is int and 1 <= n <= 1_000_000:
                out[k] = max(n, out.get(k, 0))
    return dict(sorted(out.items()))


_RECORD_ID = re.compile(r"[A-Za-z0-9_-]{8,64}")
_RECORD_KIND = re.compile(r"[a-z]{1,20}\.[a-z_]{1,30}")
_RECORD_FIELD = re.compile(r"[a-z][a-z0-9_]{0,39}")
_RECORD_TIME = re.compile(r"(20\d\d)-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z")
ANONYMOUS = "anonymous"   # the name on what was written without one, or saved without names (records.ts NO_NAME)
_NAMED_FIELDS = frozenset({"by", "author", "annotator"})   # a name goes before ANONYMOUS in these


def _is_text(v, n: int) -> bool:
    """1 to ``n`` characters, without half a character (records.ts ``isText``)."""
    return isinstance(v, str) and 0 < len(v) <= n and not any(0xD800 <= ord(c) <= 0xDFFF for c in v)


def _size_of(v, deep: int = 0) -> float:
    """How much a value of a record holds (records.ts ``sizeOf``): characters and values; infinite for one that a record
    cannot have. Only texts, whole numbers, true, false, null, and lists and objects of them, four levels deep."""
    if isinstance(v, str):
        return math.inf if any(0xD800 <= ord(c) <= 0xDFFF for c in v) else len(v)
    if v is None or isinstance(v, bool) or (isinstance(v, (int, float)) and abs(v) <= 2 ** 53 - 1 and float(v).is_integer()):
        return 1
    if not isinstance(v, (dict, list)) or deep >= 4:
        return math.inf
    if isinstance(v, list):
        return sum(1 + _size_of(x, deep + 1) for x in v)
    return sum(_size_of(k) + _size_of(x, deep + 1) for k, x in v.items())


def _is_time(v) -> bool:
    if not (isinstance(v, str) and _RECORD_TIME.fullmatch(v)):
        return False
    try:
        _dt.datetime.strptime(v, "%Y-%m-%dT%H:%M:%S.%fZ")
    except ValueError:
        return False
    return True


def is_record(r) -> bool:
    """Whether ``r`` looks like a record of a shape (issues #462, #451; packages/annotate/src/records.ts ``isRec``): an object
    with an ``id``, a ``kind`` (``word.word``), the ``shape``, who (``by``) and when (``at``, UTC with milliseconds, years
    2000 to 2099), at most 20 fields with plain names, and at most 10,000 characters and values. Only such objects are read
    as records; anything else is left where it was."""
    return (isinstance(r, dict) and len(r) <= 20 and all(isinstance(k, str) and _RECORD_FIELD.fullmatch(k) for k in r)
            and isinstance(r.get("id"), str) and bool(_RECORD_ID.fullmatch(r["id"]))
            and isinstance(r.get("kind"), str) and bool(_RECORD_KIND.fullmatch(r["kind"]))
            and _is_text(r.get("shape"), 300) and _is_text(r.get("by"), 200) and _is_time(r.get("at"))
            and _size_of(r) <= 10_000)


def _text_of(v) -> str:
    """A value as one text whatever the order of its keys, as records.ts ``textOf`` writes it."""
    if isinstance(v, list):
        return "[" + ",".join(_text_of(x) for x in v) + "]"
    if isinstance(v, dict):
        return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + _text_of(v[k]) for k in sorted(v)) + "}"
    return json.dumps(v, ensure_ascii=False)


def _join_fields(a: dict, b: dict) -> dict:
    out = dict(a)
    for k, y in b.items():
        if k not in out:
            out[k] = y
            continue
        x = out[k]
        if k == "from" and isinstance(x, dict) and isinstance(y, dict):
            out[k] = _join_fields(x, y)
        elif k in _NAMED_FIELDS and (x == ANONYMOUS) != (y == ANONYMOUS):
            out[k] = y if x == ANONYMOUS else x
        elif (y > x if isinstance(x, str) and isinstance(y, str) else _text_of(y) > _text_of(x)):
            out[k] = y
    return out


def same_record(a: dict, b: dict) -> dict:
    """One record from two copies of it (records.ts ``sameRec``): the earlier one whole when their times differ; else, field
    by field, a value before none, a name before "anonymous" (``by``, ``author``, ``from.annotator``), and else the larger
    one, so that the order of the copies does not matter."""
    if a.get("at") != b.get("at"):
        return a if str(a.get("at")) < str(b.get("at")) else b
    return _join_fields(a, b)


def join_records(*lists) -> list[dict]:
    """Records of shapes (issues #462, #451) from several copies, each once (by ``kind`` and ``id``, :func:`same_record`), in
    the order of time (``at``, then ``id``, then ``kind``), as the page joins them. Only what :func:`is_record` takes is read;
    what a record means is for the reader of its kind. tests/fixtures/history/join.json holds the cases for both."""
    out: dict = {}
    for lst in lists:
        for r in lst or ():
            if is_record(r):
                key = (r["kind"], r["id"])
                out[key] = copy.deepcopy(r) if key not in out else same_record(out[key], copy.deepcopy(r))
    return sorted(out.values(), key=lambda r: (r["at"], r["id"], r["kind"]))


# ---- the records of one shape as the page reads them (packages/annotate/src/comments.ts readRecords, issue #462), and copies
# of one shape (issue #469). The rules of comments are those of docs/labels/SCHEMA.md, "Comments"
COMMENT_LIMITS = {"text": 4000, "shape": 200, "others": 1000}   # characters of a text, comments of a shape, records of other kinds
_COMMENT_KINDS = frozenset({"comment.add", "comment.edit", "comment.delete", "thread.resolve", "thread.open"})
_WAS = "comment.was"


def _is_id(v) -> bool:
    return isinstance(v, str) and bool(_RECORD_ID.fullmatch(v))


def _in_time(r: dict) -> tuple:
    return r["at"], r["id"], r["kind"]


def _known(r: dict, n: int) -> bool:
    """The rules of each kind of comment record (comments.ts ``isKnown``); a text that no longer stands is missing."""
    k = r["kind"]
    if k == _WAS:
        return _is_id(r.get("of")) and _is_text(r.get("text"), n)
    if k not in _COMMENT_KINDS:
        return True
    if k == "comment.add":
        return ("text" not in r or _is_text(r["text"], n)) and ("to" not in r or _is_id(r["to"]))
    if k == "comment.delete" and "own" in r and r["own"] is not True:
        return False
    return _is_id(r.get("of")) and (k != "comment.edit" or _is_text(r.get("text"), n))


def _by_writer(add: dict, r: dict) -> bool:
    return r.get("own") is True and (r["by"] == add["by"] or ANONYMOUS in (r["by"], add["by"]))


def _by_comment(lst: list[dict]) -> dict[str, dict]:
    """What stands of each comment: its ``add``, the last ``edit``, the deletion that counts (``gone``) and the last ``state``."""
    said = {r["id"]: {"add": r} for r in lst if r["kind"] == "comment.add"}
    for r in lst:
        k = r["kind"]
        c = said.get(r["of"]) if k in _COMMENT_KINDS and k != "comment.add" else None
        if c is None:
            continue
        if k == "comment.delete":
            old = c.get("gone")
            if old is None or _by_writer(c["add"], old) == _by_writer(c["add"], r):
                c["gone"] = r if old is None or _in_time(r) < _in_time(old) else old
            elif _by_writer(c["add"], r):
                c["gone"] = r
        else:
            slot = "edit" if k == "comment.edit" else "state"
            if slot not in c or _in_time(c[slot]) < _in_time(r):
                c[slot] = r
    return said


def _once(lst: list[dict]) -> list[dict]:
    """Each record once (comments.ts ``once``): one about a comment is the same only when it is about the same one, and where
    the last one counts, of the same time. Without the earlier texts of comments that their writers deleted."""
    def also(r):
        k = r["kind"]
        if k == _WAS:
            return f"{r['of']} {r['text']}"
        if k not in _COMMENT_KINDS or k == "comment.add":
            return ""
        return f"{r['of']} {'' if k == 'comment.delete' else r['at']}"
    out: dict = {}
    for r in lst:
        key = (r["kind"], r["id"], also(r))
        out[key] = same_record(out[key], r) if key in out else r
    lst = sorted(out.values(), key=_in_time)
    said = _by_comment(lst)
    wiped = {i for i, c in said.items() if "gone" in c and _by_writer(c["add"], c["gone"])}
    return [r for r in lst if r["kind"] != _WAS or r["of"] not in wiped]


def _standing(lst: list[dict], limits: dict) -> list[dict]:
    """What is kept (comments.ts ``standing``): what stands, the earliest comments up to the limit, in the order of time."""
    out = []
    for c in sorted(_by_comment(lst).values(), key=lambda c: _in_time(c["add"]))[: limits["shape"]]:
        add = {k: v for k, v in c["add"].items() if k != "text"} if "gone" in c or "edit" in c else c["add"]
        out += [add, *(c[k] for k in ("edit", "gone", "state") if k in c and not (k == "edit" and "gone" in c))]
    return sorted(out + [r for r in lst if r["kind"] not in _COMMENT_KINDS][: limits["others"]], key=_in_time)


def read_records(v, limits: dict = COMMENT_LIMITS) -> tuple[list[dict], int]:
    """The records of one shape as the page reads them (comments.ts ``readRecords``): what breaks a rule or is over the limit
    is left out, and of each comment only what still stands is kept. It looks at this list alone, so lists read this way can
    be joined in any order. Gives the records and how many were left out, beyond those that no longer stand."""
    if v is None:
        return [], 0
    if not isinstance(v, list):
        return [], 1
    good = [copy.deepcopy(r) for r in v if is_record(r) and _known(r, limits["text"])]
    lst = _once(good)
    said = _by_comment(lst)

    def stands(r):                                                       # a comment without a text that nothing took away is not one
        k = r["kind"]
        if k not in _COMMENT_KINDS:
            return True
        c = said.get(r["id"] if k == "comment.add" else r["of"])
        return c is not None and ("text" in c["add"] or "edit" in c or "gone" in c)
    fine = [r for r in lst if stands(r)]
    over = max(0, sum(r["kind"] == "comment.add" for r in fine) - limits["shape"])
    others = max(0, sum(r["kind"] not in _COMMENT_KINDS for r in fine) - limits["others"])
    return _standing(fine, limits), len(v) - len(good) + len(lst) - len(fine) + over + others


_TALK = _COMMENT_KINDS | {_WAS}                    # what copies of a shape share (#469); the history and other kinds are each copy's own
_NO_CUT = {"text": COMMENT_LIMITS["text"], "shape": 10 ** 9, "others": 10 ** 9}


def _text_now(c: dict):
    return None if "gone" in c else (c.get("edit") or c["add"]).get("text")


def _by_another(c: dict) -> bool:
    """Whether what took the text of a comment away or replaced it is not by its writer."""
    add, e = c["add"], c.get("gone") or c.get("edit")
    if e is None:
        return False
    if "gone" in c:
        return not _by_writer(add, e)
    return e["by"] != add["by"] and ANONYMOUS not in (e["by"], add["by"])


def join_copies(lists, limits: dict = COMMENT_LIMITS) -> tuple[list[list], list[int]] | None:
    """The records of the copies of one shape (issue #469; comments.ts ``joinTalk``): each keeps its own history, and all get the
    comments of all, read as one list is read. A text that one copy has and somebody other than its writer took away or replaced
    in another stays as ``comment.was``, as when comments are added from a file. Records that break a rule stay where they were,
    at the end of their copy. Gives the new list of each copy, and how many records of each were left out (comments without a
    text); None when together they would be more than a shape can have: then each copy keeps its own. The order of the lists
    does not matter, and joining the result again changes nothing."""
    lists = list(lists)
    read = [read_records(lst, _NO_CUT) for lst in lists]
    own = [[r for r in got if r["kind"] not in _TALK] for got, _ in read]
    talk = read_records([r for got, _ in read for r in got if r["kind"] in _TALK], _NO_CUT)[0]
    said, was = _by_comment(talk), []
    for got, _ in read:
        for i, old in _by_comment(got).items():
            had, c = _text_now(old), said.get(i)
            if had is not None and c is not None and _text_now(c) != had and _by_another(c):
                r = old.get("edit") or old["add"]
                was.append({"id": r["id"], "shape": r["shape"], "by": r["by"], "at": r["at"], "kind": _WAS, "of": i, "text": had})
    talk = read_records(talk + was, _NO_CUT)[0]
    others = sum(r["kind"] not in _COMMENT_KINDS for r in talk)
    if sum(r["kind"] == "comment.add" for r in talk) > limits["shape"] or any(len(o) + others > limits["others"] for o in own):
        return None
    aside = [[copy.deepcopy(r) for r in (lst if isinstance(lst, list) else ()) if not (is_record(r) and _known(r, limits["text"]))]
             for lst in lists]
    return ([sorted(o + copy.deepcopy(talk), key=_in_time) + x for o, x in zip(own, aside)],
            [n - len(x) for (_, n), x in zip(read, aside)])


def _field(a, k: str):
    return a.get(k) if isinstance(a, dict) else getattr(a, k, None)


def shape_id(a, had: dict | None = None) -> str | None:
    """The id that an annotation had in the file it was drawn in (issue #469): ``properties.shape`` when its id is that id or ends
    with "/" and it (a merge writes ``<person>/<id>``), else ``had[id]`` (allineate.merge), else its id."""
    aid, props = _field(a, "id"), _field(a, "properties") or {}
    same = props.get("shape") if isinstance(props, dict) else None
    if isinstance(same, str) and same and isinstance(aid, str) and (aid == same or aid.endswith("/" + same)):
        return same
    return (had or {}).get(aid) or aid


def shape_key(a, had: dict | None = None) -> tuple[str, str, str] | None:
    """The shape that an annotation (an :class:`Annotation` or its dict) is a copy of (issue #469): the id it had in its file
    (:func:`shape_id`), who drew it (``author``, none for a model's shape) and when (``created``). Two copies with the same key
    are one shape. None without an id or a time: such a shape is only itself."""
    sid, author, created = shape_id(a, had), _field(a, "author") or "", _field(a, "created")
    return (sid, author, created) if all(isinstance(x, str) for x in (sid, author, created)) and sid and created else None


def join_same_shapes(annotations: Iterable, had: dict | None = None) -> dict:
    """Copies of one shape (issue #469; :func:`shape_key`), as a merge makes them when two files have the shape: each keeps its
    outline and its history, and each gets ``properties.shape`` (the id it had in its file) and the comments of all copies
    (:func:`join_copies`). A shape with one copy stays as it is. The order of the annotations does not matter, and a second call
    changes nothing. ``had``: annotation id -> the id it had in its file (allineate.merge). Changes the annotations in place. Gives
    ``joined`` (shapes with more than one copy), ``apart`` (those whose copies together would be more than a shape can have:
    each keeps its own) and ``left_out`` (annotation id -> records left out). packages/annotate/src/same.ts does the same
    (tests/fixtures/history/same.json)."""
    by: dict[tuple, list] = {}
    for a in annotations:
        if (key := shape_key(a, had)) is not None:
            by.setdefault(key, []).append(a)
    done: dict = {"joined": 0, "apart": 0, "left_out": {}}
    for key, copies in by.items():
        if len(copies) < 2:
            continue
        got = join_copies([(_field(c, "properties") or {}).get("records") for c in copies])
        done["joined" if got else "apart"] += 1
        for i, c in enumerate(copies):
            props = {**(_field(c, "properties") or {}), "shape": key[0]}
            if got:
                props.pop("records", None)
                if got[0][i]:
                    props["records"] = got[0][i]
                if got[1][i]:
                    done["left_out"][_field(c, "id")] = got[1][i]
            if isinstance(c, dict):
                c["properties"] = props
            else:
                c.properties = props
    return done


class LabelDocument:
    """All labels for one volume: label sets, vector annotations, provenance table, version and history."""

    def __init__(self, volume: VolumeRef, *, doc_id: str | None = None):
        self.volume = volume
        self.doc_id = doc_id or hashlib.sha256(os.urandom(16)).hexdigest()[:16]
        self.label_sets: dict[str, LabelSet] = {}
        self.annotations: dict[str, Annotation] = {}
        self.provenance: dict[int, Provenance] = {}
        # whether the version held in the form the document was read from (verify_stored; issue #261): None when it was
        # not read, or had no version, or was committed since. verify_version is false while it is False.
        self.stored_version_held: bool | None = None
        self.version: dict | None = None
        self.history: list[dict] = []
        # the records of shapes that are no longer in the document (label schema 1.5.0, issue #451): each with its
        # shape.delete, so that the history of a shape stays when it is deleted, joined or split; kept as they are
        self.records: list[dict] = []
        # the highest number that a shape of each label ever got, by the code of the label, so that none is given twice
        self.numbers: dict[str, int] = {}
        self.extra: dict = {}  # unknown keys, preserved on round trip

    # -- provenance
    def add_provenance(self, source: str, *, date: str | None = None, **kw) -> int:
        pid = max(self.provenance, default=0) + 1
        p = Provenance(id=pid, source=source, date=date or _now(), **kw)
        errs = _validate_provenance(p.to_dict(), f"provenance[{pid}]")
        if errs:
            raise SchemaError(errs)
        self.provenance[pid] = p
        return pid

    def _check_prov(self, pid: int) -> None:
        if pid not in self.provenance:
            raise SchemaError(f"provenance id {pid} not in the provenance table")

    # -- label sets
    def add_label_set(self, name: str, task: str, chunks=(32, 128, 128)) -> LabelSet:
        if task not in TASKS:
            raise SchemaError(f"unknown task {task!r}; one of {sorted(TASKS)}")
        if not SET_NAME_RE.match(name):
            raise SchemaError(f"label set names: letters, digits, '_' and '-' only, 1 to {SET_NAME_MAX} characters")
        if name in self.label_sets:
            raise SchemaError(f"label set {name!r} exists")
        kind = TASKS[task][0]
        shape = self.volume.shape
        if kind == "semantic":
            ls = LabelSet(name, task, kind, SparseLabelArray(shape, chunks, "uint8"),
                          SparseLabelArray(shape, chunks, "uint16"))
        else:
            ls = LabelSet(name, task, kind, SparseLabelArray(shape, chunks, "uint32"))
        self.label_sets[name] = ls
        return ls

    def paint(self, set_name: str, region, cls, prov: int, mask=None) -> None:
        """Semantic sets: write class ``cls`` with provenance ``prov`` into region (optionally masked)."""
        ls = self.label_sets[set_name]
        if ls.kind != "semantic":
            raise SchemaError(f"{set_name} is an instance set; use add_instance")
        cid = class_id(cls)
        if cid not in ls.allowed_classes:
            raise SchemaError(f"class {CLASS_BY_ID[cid].name} not allowed in task {ls.task}")
        self._check_prov(prov)
        ls.labels.set(region, cid, mask)
        ls.prov.set(region, prov, mask)

    def erase(self, set_name: str, region, mask=None) -> None:
        ls = self.label_sets[set_name]
        ls.labels.clear(region, mask)
        if ls.prov is not None:
            ls.prov.clear(region, mask)

    def add_instance(self, set_name: str, region, cls, prov: int, mask=None, instance_id: int | None = None) -> int:
        """Instance sets: create (or extend) an instance of class ``cls``; returns its id."""
        ls = self.label_sets[set_name]
        if ls.kind != "instance":
            raise SchemaError(f"{set_name} is a semantic set; use paint")
        cid = class_id(cls)
        if cid not in ls.allowed_classes:
            raise SchemaError(f"class {CLASS_BY_ID[cid].name} not allowed in task {ls.task}")
        self._check_prov(prov)
        iid = instance_id if instance_id is not None else max(ls.instances, default=0) + 1
        if iid in ls.instances and ls.instances[iid]["class"] != cid:
            raise SchemaError(f"instance {iid} already has class {ls.instances[iid]['class']}")
        ls.instances[iid] = {"class": cid, "prov": prov}
        ls.labels.set(region, iid, mask)
        return iid

    def remove_instance(self, set_name: str, iid: int) -> None:
        ls = self.label_sets[set_name]
        for key, ch in list(ls.labels.data.items()):
            ch = ch.copy()
            ch[ch == iid] = 0
            if ch.any():
                ls.labels.data[key] = ch
            else:
                del ls.labels.data[key]
        ls.instances.pop(iid, None)

    def class_and_prov(self, set_name: str, region=None) -> tuple[np.ndarray, np.ndarray]:
        """Dense (class id, provenance id) arrays over ``region`` for either kind of label set."""
        ls = self.label_sets[set_name]
        lab = ls.labels.get(region)
        if ls.kind == "semantic":
            return lab, ls.prov.get(region)
        cls = np.zeros(lab.shape, np.uint8)
        prov = np.zeros(lab.shape, np.uint16)
        for iid in np.unique(lab):
            if iid == 0:
                continue
            rec = ls.instances.get(int(iid))
            if rec is None:
                raise SchemaError(f"{set_name}: voxel instance {iid} missing from instance table")
            m = lab == iid
            cls[m] = rec["class"]
            prov[m] = rec["prov"]
        return cls, prov

    # -- annotations
    def add_annotation(self, type: str, cls, prov: int, geometry: dict, *, ann_id: str | None = None,
                       label_set: str | None = None, instance: int | None = None, properties=None,
                       label: dict | None = None, author: str | None = None, created: str | None = None) -> str:
        self._check_prov(prov)
        aid = ann_id or f"a{len(self.annotations) + 1:06d}"
        while ann_id is None and aid in self.annotations:
            aid = f"a{int(aid[1:]) + 1:06d}"
        if aid in self.annotations:
            raise SchemaError(f"annotation id {aid} exists")
        a = Annotation(aid, type, class_id(cls), prov, copy.deepcopy(geometry), label_set, instance,
                       dict(properties or {}), copy.deepcopy(label), author, created)
        errs = _validate_annotation(a.to_dict(), f"annotations[{aid}]", self.volume.voxel_size_um)
        if errs:
            raise SchemaError(errs)
        self.annotations[aid] = a
        return aid

    def rasterize_annotation(self, ann_id: str, set_name: str, prov: int | None = None) -> int:
        """Burn a polygon or box annotation into a label set (MicroDraw polygons -> label rasters).
        Returns the number of voxels written. Points and polylines are not rasterised here.
        Nor is a polygon that is not filled (``properties["fill"] = false``, an outline alone); a box always is.
        An erase outline (``properties["mode"] == "subtract"``) erases its voxels (sets 0) instead of painting its class."""
        a = self.annotations[ann_id]
        if is_outline_only(a):  # an outline without a fill marks no voxels
            return 0
        mask, region = annotation_mask(a, self.volume)
        if mask is None or not mask.any():
            return 0
        ls = self.label_sets[set_name]
        if a.properties.get("mode") == "subtract":
            if ls.kind == "semantic":
                self.erase(set_name, region, mask)
            else:
                ls.labels.clear(region, mask)
            return int(mask.sum())
        p = a.prov if prov is None else prov
        if ls.kind == "semantic":
            self.paint(set_name, region, a.cls, p, mask)
        else:
            iid = self.add_instance(set_name, region, a.cls, p, mask, a.instance)
            a.label_set, a.instance = set_name, iid
        return int(mask.sum())

    # -- (de)serialisation
    @property
    def schema_version(self) -> str:
        """The label schema this document is written in: the newest one only when it has a shape on a tilted plane."""
        return SCHEMA_VERSION if any(is_tilted(a.geometry.get("plane")) for a in self.annotations.values()) else PLAIN_VERSION

    def to_dict(self, *, include_version: bool = True) -> dict:
        d = {
            "schema": SCHEMA,
            "schema_version": self.schema_version,
            "doc_id": self.doc_id,
            "volume": self.volume.to_dict(),
            "classes": {str(c.id): c.name for c in CLASSES},
            "provenance": [self.provenance[k].to_dict() for k in sorted(self.provenance)],
            "label_sets": {},
            "annotations": [self.annotations[k].to_dict() for k in sorted(self.annotations)],
        }
        for name in sorted(self.label_sets):
            ls = self.label_sets[name]
            e = {"task": ls.task, "kind": ls.kind, "labels": ls.labels.to_dict()}
            if ls.kind == "semantic":
                e["prov"] = ls.prov.to_dict()
            else:
                e["instances"] = {str(k): {"class": CLASS_BY_ID[v["class"]].name, "prov": v["prov"]}
                                  for k, v in sorted(ls.instances.items())}
            d["label_sets"][name] = e
        if self.records:
            d["records"] = copy.deepcopy(self.records)
        if self.numbers:
            d["numbers"] = dict(self.numbers)
        if self.extra:
            d["extra"] = copy.deepcopy(self.extra)
        if include_version:
            d["version"] = copy.deepcopy(self.version)
            d["history"] = copy.deepcopy(self.history)
        return d

    @classmethod
    def from_dict(cls, d: dict, *, deep: bool = True) -> LabelDocument:
        """Read a document dict (the JSON form); one older than :data:`OLDEST_VERSION` is refused (:func:`validate`). When
        its stored version held (:func:`verify_stored`) and the document in this library's form differs from the stored
        one, a version records the change, so it still verifies (:func:`_record_reread`; issue #261). When it did not
        hold, the document does not verify until it is committed (``stored_version_held``)."""
        errs = validate(d)
        if errs:
            raise SchemaError(errs)
        doc = cls(VolumeRef.from_dict(d["volume"]), doc_id=d["doc_id"])
        for p in d["provenance"]:
            doc.provenance[p["id"]] = Provenance.from_dict(p)
        for name, e in d["label_sets"].items():
            labels = SparseLabelArray.from_dict(e["labels"])
            if e["kind"] == "semantic":
                ls = LabelSet(name, e["task"], "semantic", labels, SparseLabelArray.from_dict(e["prov"]))
            else:
                inst = {int(k): {"class": class_id(v["class"]), "prov": int(v["prov"])}
                        for k, v in e["instances"].items()}
                ls = LabelSet(name, e["task"], "instance", labels, None, inst)
            doc.label_sets[name] = ls
        for a in d["annotations"]:
            doc.annotations[a["id"]] = Annotation.from_dict(a)
        doc.version = copy.deepcopy(d.get("version"))
        doc.history = copy.deepcopy(d.get("history", []))
        doc.extra = copy.deepcopy(d.get("extra", {}))
        ours = (_parse_version(d.get("schema_version")) or (0, 0, 0)) >= (1, 5, 0)   # before 1.5.0, `records` is a key of another program
        for k in set(d) - (_KNOWN_KEYS if ours else _KNOWN_KEYS - {"records"}):  # keys of another program: keep them
            doc.extra[k] = copy.deepcopy(d[k])
        doc.numbers = join_numbers(d.get("numbers"))
        if "numbers" in d and doc.numbers != d["numbers"]:   # of another program, or with entries that are none: kept as it was
            doc.numbers, doc.extra["numbers"] = {}, copy.deepcopy(d["numbers"])
        # the records of deleted shapes (issue #451); a reader before 1.5.0 kept a document's `records` under `extra`: what looks
        # like a record comes back from there, and the rest stays as it was
        older = doc.extra.get("records")
        if isinstance(older, list) and any(is_record(r) for r in older):
            rest = [r for r in older if not is_record(r)]
            doc.extra.pop("records")
            if rest:
                doc.extra["records"] = rest
        else:
            older = None
        doc.records = join_records(d.get("records") if ours else None, older)
        # a record that breaks a rule (of another program, say) is not read: it stays under `extra`, before what is there,
        # each once, so that opening and saving again does not add it twice
        refused = [r for r in (d.get("records") or ()) if not is_record(r)] if ours else []
        if refused:
            had = doc.extra.get("records", [])
            had = had if isinstance(had, list) else [had]
            seen = {_text_of(r) for r in refused}
            doc.extra["records"] = refused + [r for r in had if _text_of(r) not in seen]
        if deep:
            errs = validate_deep(doc)
            if errs:
                raise SchemaError(errs)
        doc.stored_version_held = _record_reread(doc, d)
        return doc

    def copy(self) -> LabelDocument:
        out = LabelDocument.from_dict(self.to_dict())
        out.stored_version_held = self.stored_version_held
        return out

    def content_hash(self) -> str:
        """The hash of this document in the form this library writes (its ``schema_version``): what :func:`commit` records
        and :func:`verify_version` checks. :func:`stored_hash` gives a stored document's own."""
        return stored_hash(self.to_dict(include_version=False))

    def equals(self, other: LabelDocument) -> bool:
        return self.content_hash() == other.content_hash()


def canonical_json(obj) -> str:
    """Deterministic JSON (sorted keys, fixed separators, newline-terminated) so files diff cleanly; see :func:`json_text`."""
    return json_text(obj, sort_keys=True, indent=1, separators=(",", ": ")) + "\n"


_LONE_SURROGATE = re.compile(r"[\ud800-\udfff]")


def json_text(obj, **kw) -> str:
    """``json.dumps(obj, ensure_ascii=False, **kw)`` that is always valid UTF-8: half a character (a lone surrogate, which
    JSON holds as ``"\\ud83d"``) stays that escape, as JavaScript's ``JSON.stringify`` writes it. So the page and this
    library write and hash the same text, and a text holding one does not stop the hash or the writer (issue #261)."""
    t = json.dumps(obj, ensure_ascii=False, **kw)
    try:
        t.encode()
    except UnicodeEncodeError:
        t = t.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "surrogatepass")  # a pair split in two is one
        t = _LONE_SURROGATE.sub(lambda m: f"\\u{ord(m[0]):04x}", t)
    return t


# --------------------------------------------------------------------------------------------- validation


def older_error(version: str) -> str:
    """What a reader says of a label document older than :data:`OLDEST_VERSION`: it is not opened, and the file stays as it is."""
    return (f"made with an earlier version of the label format ({version}); this version opens label files of "
            f"{OLDEST_VERSION} or later only, since {OLDEST_VERSION} changed what an outline marks (holes and separate "
            "pieces). The file is unchanged.")


def _parse_version(v) -> tuple[int, int, int] | None:
    # fullmatch: "$" would also match before a final line break, as in "1.4.0\n", which the page refuses; no part of 5000
    # digits, which int() refuses
    m = re.fullmatch(r"(\d{1,9})\.(\d{1,9})\.(\d{1,9})", v) if isinstance(v, str) else None
    return tuple(int(x) for x in m.groups()) if m else None


def _finite(v) -> bool:
    try:
        return math.isfinite(v)
    except OverflowError:  # an integer too large for a float, such as 10**400
        return False


def _is_num_list(x, n, positive=False) -> bool:
    return (isinstance(x, list) and len(x) == n
            and all(isinstance(v, (int, float)) and not isinstance(v, bool) and _finite(v) for v in x)
            and (not positive or all(v > 0 for v in x)))


def is_tilted(plane: Any) -> bool:
    """A plane given by a point and two directions (label schema 1.6.0, issue #461), not one across z, y or x."""
    return isinstance(plane, dict) and "axis" not in plane and any(k in plane for k in ("point_um", "a", "b"))


def _tilted_errors(plane: dict, where: str) -> list[str]:
    p, a, b = (plane.get(k) for k in ("point_um", "a", "b"))
    if not all(_is_num_list(x, 3) for x in (p, a, b)):
        return [f"{where}: {{point_um, a, b}}, each [z, y, x], required for a tilted plane"]
    a, b = np.asarray(a, float), np.asarray(b, float)
    if max(abs(a @ a - 1), abs(b @ b - 1), abs(a @ b)) > 1e-6:
        return [f"{where}: a and b must have length 1 and be at right angles"]
    return []


def plane_frame(plane: dict) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """A tilted plane as (its point, its directions a and b, the direction across it), each ``[z, y, x]``."""
    p, a, b = (np.asarray(plane[k], float) for k in ("point_um", "a", "b"))
    return p, a, b, np.cross(a, b)


def tilted_reach(plane: dict, voxel_size_um) -> float:
    """How far (um) the center of a voxel can be from a tilted plane that still passes through the voxel. For a plane
    across z, y or x that is half a voxel."""
    return float(np.abs(plane_frame(plane)[3]) @ np.asarray(voxel_size_um, float)) / 2


def _plane_tol(axis: str, pos: float, voxel_size_um) -> float:
    """How far a point may sit from its plane: a hundredth of a voxel along the axis (rounding to 4 decimals in the browser
    stays well inside it), or, without a voxel size, 1e-3 relative to the coordinate."""
    if voxel_size_um is not None and _is_num_list(list(voxel_size_um), 3, positive=True):
        return 0.01 * float(voxel_size_um["zyx".index(axis)])
    return 1e-3 * max(1.0, abs(pos))


def _shape_errors(a: dict, where: str, voxel_size_um=None) -> list[str]:
    """The rules of vector shapes (1.1.0, #145). label / author / created and a polyline's plane are checked on every
    annotation; properties.kind / fill only on traced shapes (properties.tool == "trace"), since properties stay free-form
    for every other tool."""
    e = []
    props = a.get("properties", {})
    if isinstance(props, dict) and props.get("tool") == "trace":
        t = a.get("type")
        if "kind" in props:
            want = {"line": "polyline", "polygon": "polygon", "freehand": "polygon"}.get(props["kind"])
            if want is None:
                e.append(f"{where}.properties.kind: one of {SHAPE_KINDS} required")
            elif t != want:
                e.append(f"{where}.properties.kind: a {props['kind']} is a {want} annotation")
        if "fill" in props and not isinstance(props["fill"], bool):
            e.append(f"{where}.properties.fill: true or false required")
    e += _validate_label(a.get("label"), f"{where}.label")
    for k in ("author", "created"):
        if k in a and not (isinstance(a[k], str) and a[k]):
            e.append(f"{where}.{k}: non-empty string required")
    g = a.get("geometry")
    if a.get("type") == "polyline" and isinstance(g, dict) and "plane" in g:
        pl, pts = g["plane"], g.get("points_um")
        if is_tilted(pl):
            te = _tilted_errors(pl, f"{where}.geometry.plane")
            e += te
            if not te and isinstance(pts, list) and pts and all(_is_num_list(p, 3) for p in pts):
                known = voxel_size_um is not None and _is_num_list(list(voxel_size_um), 3, positive=True)
                p0, _, _, n = plane_frame(pl)
                tol = 0.02 * tilted_reach(pl, voxel_size_um) if known else 1e-3 * max(1.0, float(np.abs(p0).max()))
                if np.any(np.abs((np.asarray(pts, float) - p0) @ n) > tol):
                    e.append(f"{where}.geometry.points_um: every point must lie on the plane")
        elif not (isinstance(pl, dict) and pl.get("axis") in ("z", "y", "x")
                  and _is_num_list([pl.get("position_um")], 1)):
            e.append(f"{where}.geometry.plane: {{axis: z|y|x, position_um: number}} required")
        elif isinstance(pts, list) and all(_is_num_list(p, 3) for p in pts):
            i, v = "zyx".index(pl["axis"]), pl["position_um"]
            tol = _plane_tol(pl["axis"], v, voxel_size_um)
            if any(abs(p[i] - v) > tol for p in pts):
                e.append(f"{where}.geometry.points_um: every point must lie on the plane")
    return e


def _validate_annotation(a: Any, where: str, voxel_size_um=None) -> list[str]:
    e = []
    if not isinstance(a, dict):
        return [f"{where}: must be an object"]
    if not isinstance(a.get("id"), str) or not a.get("id"):
        e.append(f"{where}.id: non-empty string required")
    t = a.get("type")
    if t not in ANNOTATION_TYPES:
        e.append(f"{where}.type: one of {ANNOTATION_TYPES} required")
    if a.get("class") not in CLASS_BY_NAME:
        e.append(f"{where}.class: unknown class {a.get('class')!r}")
    if not isinstance(a.get("prov"), int):
        e.append(f"{where}.prov: provenance id required")
    props = a.get("properties", {})
    if not isinstance(props, dict):
        e.append(f"{where}.properties: object required")
    else:
        if "mode" in props and props["mode"] not in ("add", "subtract"):
            e.append(f"{where}.properties.mode: 'add' or 'subtract' required")
    e += _shape_errors(a, where, voxel_size_um)
    g = a.get("geometry")
    if not isinstance(g, dict):
        return e + [f"{where}.geometry: object required"]
    if t == "point" and not _is_num_list(g.get("position_um"), 3):
        e.append(f"{where}.geometry.position_um: [z, y, x] required")
    elif t == "polyline":
        pts = g.get("points_um")
        if not (isinstance(pts, list) and len(pts) >= 2 and all(_is_num_list(p, 3) for p in pts)):
            e.append(f"{where}.geometry.points_um: >= 2 [z, y, x] points required")
        if "radius_um" in g and not (isinstance(g["radius_um"], (int, float)) and g["radius_um"] > 0):
            e.append(f"{where}.geometry.radius_um: positive number required")
    elif t == "polygon":
        pl = g.get("plane")
        if is_tilted(pl):
            e += _tilted_errors(pl, f"{where}.geometry.plane")
        elif not (isinstance(pl, dict) and pl.get("axis") in ("z", "y", "x")
                  and _is_num_list([pl.get("position_um")], 1)):
            e.append(f"{where}.geometry.plane: {{axis: z|y|x, position_um: number}} required")
        vs = g.get("vertices_um")
        if not (isinstance(vs, list) and len(vs) >= 3 and all(_is_num_list(v, 2) for v in vs)):
            e.append(f"{where}.geometry.vertices_um: >= 3 2-D vertices required")
        if "rings_um" in g:
            rs = g["rings_um"]
            if not (isinstance(rs, list) and rs and all(
                    isinstance(r, list) and len(r) >= 3 and all(_is_num_list(v, 2) for v in r) for r in rs)):
                e.append(f"{where}.geometry.rings_um: a list of rings, each of >= 3 2-D vertices, required")
    elif t == "box":
        lo, hi = g.get("min_um"), g.get("max_um")
        if not (_is_num_list(lo, 3) and _is_num_list(hi, 3) and all(a_ < b_ for a_, b_ in zip(lo, hi))):
            e.append(f"{where}.geometry: min_um < max_um ([z, y, x]) required")
    return e


def _validate_array(d: Any, where: str, dtype: str, shape: list) -> list[str]:
    if not isinstance(d, dict):
        return [f"{where}: object required"]
    e = []
    if d.get("dtype") != dtype:
        e.append(f"{where}.dtype: {dtype} required, got {d.get('dtype')!r}")
    if not (positive_ints(d.get("shape"), len(shape)) and d["shape"] == shape):
        e.append(f"{where}.shape: must equal volume shape {shape} (integers)")
    ch = d.get("chunks")
    if not positive_ints(ch, len(shape)):
        e.append(f"{where}.chunks: positive integers, one per axis")
        return e
    if d.get("encoding", "zlib+base64") != "zlib+base64":
        e.append(f"{where}.encoding: zlib+base64 required")
    data = d.get("data", {})
    if not isinstance(data, dict):
        return e + [f"{where}.data: object required"]
    grid = [math.ceil(s / c) for s, c in zip(shape, ch)]
    for k, rec in data.items():
        parts = k.split(".")
        if len(parts) != len(shape) or not all(p.isdigit() for p in parts) or \
                any(int(p) >= g for p, g in zip(parts, grid)):
            e.append(f"{where}.data[{k}]: chunk key outside the chunk grid {grid}")
        if not (isinstance(rec, dict) and isinstance(rec.get("data"), str) and isinstance(rec.get("sha256"), str)):
            e.append(f"{where}.data[{k}]: {{data, sha256}} required")
    return e


CURIE_RE = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,63}:[A-Za-z0-9_.~-]{1,192}")  # use fullmatch: "$" would accept a trailing newline
IRI_RE = re.compile(r"https?://[^\s\"'<>]{1,2040}")


def _validate_label(lab: Any, where: str) -> list[str]:
    """A label record (1.1.0): {source: list|ontology|text, text, list?, class?, term?, iri?, ontology?, version?}.
    Since 1.2.0 (#148): ``term`` is a CURIE and ``iri`` an absolute http(s) IRI; an ontology label carries ``term``,
    ``iri`` and ``ontology``; text, list, term, ontology and version are at most 256 characters, iri at most 2048."""
    if lab is None:
        return []
    if not isinstance(lab, dict):
        return [f"{where}: object required"]
    e = []
    if lab.get("source") not in LABEL_SOURCES:
        e.append(f"{where}.source: one of {LABEL_SOURCES} required")
    if not isinstance(lab.get("text"), str) or not lab.get("text"):
        e.append(f"{where}.text: non-empty string required")
    for k in ("list", "term", "iri", "ontology", "version"):
        if k in lab and not isinstance(lab[k], str):
            e.append(f"{where}.{k}: string required")
    if lab.get("source") == "list" and not lab.get("list"):
        e.append(f"{where}.list: the list id is required for a list label")
    if lab.get("source") == "ontology" and not lab.get("term"):
        e.append(f"{where}.term: a CURIE is required for an ontology label")
    if "class" in lab and not (isinstance(lab["class"], int) and not isinstance(lab["class"], bool)
                               and lab["class"] in CLASS_BY_ID and lab["class"] != UNLABELED):
        e.append(f"{where}.class: a class id required")
    for k in ("text", "list", "term", "ontology", "version", "iri"):
        if isinstance(lab.get(k), str) and len(lab[k]) > (2048 if k == "iri" else 256):
            e.append(f"{where}.{k}: at most {2048 if k == 'iri' else 256} characters")
    if isinstance(lab.get("term"), str) and not CURIE_RE.fullmatch(lab["term"]):
        e.append(f"{where}.term: a CURIE (PREFIX:LOCAL) required")
    if isinstance(lab.get("iri"), str) and not IRI_RE.fullmatch(lab["iri"]):
        e.append(f"{where}.iri: an absolute http(s) IRI required")
    if lab.get("source") == "ontology":
        for k in ("iri", "ontology"):
            if not lab.get(k):
                e.append(f"{where}.{k}: required for an ontology label")
    return e


def label_key(lab: dict | None) -> str | None:
    """The key that identifies a label across documents (#148; merges, #25 / #63, key on it): ``term:<CURIE>`` when the
    label has a term, else ``list:<list>:<text>`` for a list label and ``text:<text, lower case>`` for free text."""
    if not isinstance(lab, dict) or not isinstance(lab.get("text"), str):
        return None
    if lab.get("term"):
        return "term:" + lab["term"]
    if lab.get("source") == "list":
        return f"list:{lab.get('list', '')}:{lab['text']}"
    return "text:" + lab["text"].lower()


def validate(d: Any) -> list[str]:
    """Structural validation of a label document dict (the JSON form). Returns a list of errors (empty = valid).

    Hand-written (no jsonschema dependency); the rules are the ones in docs/labels/SCHEMA.md.
    A document of another major version, or of a newer minor version, is refused: what it adds could change what is labeled
    (a hole, say), so it is not guessed at. A newer patch version is accepted. A document older than :data:`OLDEST_VERSION`
    is refused with a message (:func:`older_error`). Unknown keys go to ``extra``."""
    if not isinstance(d, dict):
        return ["document must be an object"]
    e: list[str] = limit_errors(d)
    if e:                               # an oversized document: say so, without walking its lists
        return e
    if d.get("schema") != SCHEMA:
        e.append(f"schema: {SCHEMA!r} required")
    v = _parse_version(d.get("schema_version"))
    if v is None or v[0] != _parse_version(SCHEMA_VERSION)[0]:      # the same words as the page
        e.append(f"schema_version: {OLDEST_VERSION} or later in {SCHEMA_VERSION.split('.')[0]}.x required")
    elif v[:2] > _parse_version(SCHEMA_VERSION)[:2]:
        return [(f"schema_version: made by a newer version of the label format ({d['schema_version']}); this library reads up to "
                 f"{SCHEMA_VERSION}: update allineate")]
    elif v < _parse_version(OLDEST_VERSION):
        return [f"schema_version: {older_error(d['schema_version'])}"]
    if not isinstance(d.get("doc_id"), str) or not d.get("doc_id"):
        e.append("doc_id: non-empty string required")
    gone = d.get("records", [])            # before 1.5.0 a key of another program, kept under `extra`
    if v is not None and v >= (1, 5, 0) and (not isinstance(gone, list) or not all(isinstance(r, dict) for r in gone)):
        e.append("records: a list of objects required (the records of shapes that are no longer in the document)")
    vol = d.get("volume")
    vox = vol.get("voxel_size_um") if isinstance(vol, dict) else None
    shape = None
    if not isinstance(vol, dict):
        e.append("volume: object required")
    else:
        if not positive_ints(vol.get("shape"), 3):
            e.append("volume.shape: three positive integers required")
        else:
            shape = vol["shape"]
        if not _is_num_list(vol.get("voxel_size_um"), 3, positive=True):
            e.append("volume.voxel_size_um: three positive numbers required")
        px = vol.get("pixel_axes", [])
        if not isinstance(px, list) or not all(a in ("z", "y", "x") for a in px) or len(set(map(str, px))) != len(px):
            e.append("volume.pixel_axes: a list of distinct axes (z, y, x) required")
        if "places" in vol and not re.fullmatch(r"stated|mixed|corrected [\w.-]{1,20}", str(vol["places"])):
            e.append("volume.places: stated, mixed, or corrected and the version of the places required")
        if vol.get("content") is not None and not re.fullmatch(r"(?:[0-9a-f]{6}|\.{6})+|[0-9a-f]{16}", str(vol["content"])):  # 16: files saved before
            e.append("volume.content: 6 hexadecimal digits or 6 dots per file required")
        turn = vol.get("orientation", [])
        if not isinstance(turn, list) or not all(type(o) is int and 1 <= o <= 8 for o in turn):
            e.append("volume.orientation: a list of EXIF orientations (1 to 8) required")
        elif turn and shape is not None and len(turn) != shape[0]:
            e.append(f"volume.orientation: one number for each z plane required ({shape[0]}, not {len(turn)})")
        if "origin_um" in vol and not _is_num_list(vol["origin_um"], 3):
            e.append("volume.origin_um: three numbers required")
        if vol.get("axes", "zyx") != "zyx":
            e.append("volume.axes: only 'zyx' is supported")
    classes = d.get("classes")
    if isinstance(classes, dict):
        for k, name in classes.items():
            if not k.isdigit() or int(k) not in CLASS_BY_ID or CLASS_BY_ID[int(k)].name != name:
                e.append(f"classes[{k}]={name!r}: does not match the class table of schema {SCHEMA_VERSION}")
    elif classes is not None:
        e.append("classes: object required")
    provs = d.get("provenance")
    pids = set()
    if not isinstance(provs, list):
        e.append("provenance: list required")
    else:
        for i, p in enumerate(provs):
            e += _validate_provenance(p, f"provenance[{i}]")
            if isinstance(p, dict) and isinstance(p.get("id"), int):
                if p["id"] in pids:
                    e.append(f"provenance[{i}].id: duplicate id {p['id']}")
                pids.add(p["id"])
        for i, p in enumerate(provs):
            if isinstance(p, dict):
                for ref in p.get("derived_from", []) or []:
                    if ref not in pids:
                        e.append(f"provenance[{i}].derived_from: unknown id {ref}")
    sets = d.get("label_sets")
    if not isinstance(sets, dict):
        e.append("label_sets: object required")
    else:
        for name, s in sets.items():
            w = f"label_sets[{name}]"
            if not SET_NAME_RE.match(name):
                e.append(f"{w}: invalid name (letters, digits, '_' and '-', 1 to {SET_NAME_MAX} characters)")
            if not isinstance(s, dict) or s.get("task") not in TASKS:
                e.append(f"{w}.task: one of {sorted(TASKS)} required")
                continue
            kind = TASKS[s["task"]][0]
            if s.get("kind") != kind:
                e.append(f"{w}.kind: task {s['task']} is {kind}")
                continue
            if shape is None:
                continue
            if kind == "semantic":
                e += _validate_array(s.get("labels"), f"{w}.labels", "uint8", shape)
                e += _validate_array(s.get("prov"), f"{w}.prov", "uint16", shape)
                if isinstance(s.get("labels"), dict) and isinstance(s.get("prov"), dict) and \
                        s["labels"].get("chunks") != s["prov"].get("chunks"):
                    e.append(f"{w}: labels and prov must share chunks")
            else:
                e += _validate_array(s.get("labels"), f"{w}.labels", "uint32", shape)
                inst = s.get("instances")
                if not isinstance(inst, dict):
                    e.append(f"{w}.instances: object required")
                else:
                    allowed = TASKS[s["task"]][1]
                    for k, r in inst.items():
                        if not k.isdigit() or int(k) == 0:
                            e.append(f"{w}.instances[{k}]: positive integer id required")
                        if not isinstance(r, dict) or r.get("class") not in allowed:
                            e.append(f"{w}.instances[{k}].class: one of {sorted(allowed)} required")
                        elif r.get("prov") not in pids:
                            e.append(f"{w}.instances[{k}].prov: unknown provenance id {r.get('prov')}")
    anns = d.get("annotations")
    if not isinstance(anns, list):
        e.append("annotations: list required")
    else:
        ids = set()
        for i, a in enumerate(anns):
            e += _validate_annotation(a, f"annotations[{i}]", vox)
            g = a.get("geometry") if isinstance(a, dict) else None
            if v is not None and v < (1, 6, 0) and isinstance(g, dict) and is_tilted(g.get("plane")):
                e.append(f"annotations[{i}].geometry.plane: a tilted plane requires schema_version 1.6.0")
            if isinstance(a, dict):
                if a.get("id") in ids:
                    e.append(f"annotations[{i}].id: duplicate {a.get('id')!r}")
                ids.add(a.get("id"))
                if isinstance(a.get("prov"), int) and a["prov"] not in pids:
                    e.append(f"annotations[{i}].prov: unknown provenance id {a['prov']}")
                if a.get("label_set") is not None and isinstance(sets, dict) and a["label_set"] not in sets:
                    e.append(f"annotations[{i}].label_set: unknown label set {a['label_set']!r}")
    ver = d.get("version")
    if ver is not None:
        if not isinstance(ver, dict) or not all(k in ver for k in ("number", "content_hash", "author", "date")):
            e.append("version: {number, content_hash, parent, author, date, message} required")
    if not isinstance(d.get("history", []), list):
        e.append("history: list required")
    return e


def validate_deep(doc: LabelDocument) -> list[str]:
    """Checks that need decoded arrays: class ids allowed per task, provenance ids exist, no orphan voxels."""
    e = []
    for name, ls in doc.label_sets.items():
        if ls.kind == "semantic":
            allowed = ls.allowed_classes
            for key, ch in ls.labels.data.items():
                pr = ls.prov.data.get(key)
                pr = np.zeros_like(ch, np.uint16) if pr is None else pr
                bad = set(np.unique(ch).tolist()) - allowed - {0}
                if bad:
                    e.append(f"label_sets[{name}] chunk {key}: classes {sorted(bad)} not allowed for {ls.task}")
                if np.any((ch > 0) & (pr == 0)):
                    e.append(f"label_sets[{name}] chunk {key}: labelled voxels without provenance")
                if np.any((ch == 0) & (pr > 0)):
                    e.append(f"label_sets[{name}] chunk {key}: provenance on unlabelled voxels")
                missing = set(np.unique(pr).tolist()) - set(doc.provenance) - {0}
                if missing:
                    e.append(f"label_sets[{name}] chunk {key}: unknown provenance ids {sorted(missing)}")
            for key in set(ls.prov.data) - set(ls.labels.data):
                e.append(f"label_sets[{name}] chunk {key}: provenance chunk without labels")
        else:
            for key, ch in ls.labels.data.items():
                orphans = set(np.unique(ch).tolist()) - set(ls.instances) - {0}
                if orphans:
                    e.append(f"label_sets[{name}] chunk {key}: instance ids {sorted(orphans)[:5]} not in table")
    return e


# --------------------------------------------------------------------------------------------- versions and diffs


def commit(doc: LabelDocument, author: str, message: str, date: str | None = None) -> dict:
    """Record a new version. The version is identified by the sha256 of the canonical content (version and
    history excluded), and links to its parent's hash, so a chain of versions can be verified."""
    if not author:
        raise SchemaError("commit: author required")
    errs = validate(doc.to_dict()) + validate_deep(doc)
    if errs:
        raise SchemaError(errs)
    h = doc.content_hash()
    parent = doc.version
    if parent is not None:
        doc.history.append(copy.deepcopy(parent))
    doc.version = {"number": (parent["number"] + 1) if parent else 1, "content_hash": h,
                   "parent": parent["content_hash"] if parent else None, "author": author,
                   "date": date or _now(), "message": message}
    doc.stored_version_held = None
    return doc.version


def verify_version(doc: LabelDocument) -> bool:
    """True if the current content matches the recorded version hash and the history chain is consistent. A document read
    from a file verifies exactly when the file does (:func:`verify_stored`), also one of a newer patch version: reading
    records the change of form as a version (:func:`_record_reread`; docs/labels/SCHEMA.md, "Versions and diffs"). One whose
    file did not verify stays unverified until it is committed, even when reading it undid the edit (a class removed from
    the class table, which this library always writes in full)."""
    if doc.stored_version_held is False or not isinstance(doc.version, dict) \
            or doc.content_hash() != doc.version.get("content_hash"):
        return False
    return _chain_holds(doc.history, doc.version)


def stored_hash(d: dict) -> str:
    """The content hash of a document dict as it is stored: SHA-256 of its canonical JSON without ``version`` and
    ``history``, with its own ``schema_version`` (issue #261). A version's ``content_hash`` is this hash of the document as
    it was written. Equal to :meth:`LabelDocument.content_hash` for a document this library writes, and to
    ``labelContentHash`` in packages/annotate/src/project.ts for any document."""
    return hashlib.sha256(canonical_json({k: v for k, v in d.items() if k not in ("version", "history")})
                          .encode()).hexdigest()


def verify_stored(d: Any) -> bool:
    """:func:`verify_version` for a document dict as it is stored, before a reader rewrites it: its :func:`stored_hash`
    matches its recorded version and the history chain is consistent. The page's check is the same
    (``labelVersionHolds`` in packages/annotate/src/project.ts)."""
    ver, hist = (d.get("version"), d.get("history", [])) if isinstance(d, dict) else (None, None)
    if not isinstance(ver, dict) or not isinstance(hist, list):
        return False
    return stored_hash(d) == ver.get("content_hash") and _chain_holds(hist, ver)


def _chain_holds(history: list, version: dict) -> bool:
    """Each version names the previous one's hash as its parent and numbers one more; the first has no parent."""
    chain = [*history, version]
    if not all(isinstance(v, dict) for v in chain):
        return False
    for prev, cur in pairwise(chain):
        if cur.get("parent") != prev.get("content_hash") or not _is_count(prev.get("number")) \
                or cur.get("number") != prev["number"] + 1:
            return False
    return chain[0].get("parent") is None


def _is_count(n: Any) -> bool:
    return isinstance(n, int) and not isinstance(n, bool)


def _record_reread(doc: LabelDocument, d: dict) -> bool | None:
    """Record a version when reading changed the form of a document whose stored version held (issue #261). Returns
    whether it held (:func:`verify_stored`), or None for a document without a version.

    A version's hash covers the document as it was written, with its own ``schema_version``. This library holds and writes
    a document in its own form: ``schema_version`` is ``LabelDocument.schema_version`` (a newer patch version is written as this one),
    unknown top-level keys go to ``extra``, chunks are re-encoded. When that form differs from the stored one, and the stored
    version held, the change becomes a new version, as a save without names records one (docs/project/SCHEMA.md, "Names"):
    ``number`` + 1, ``parent`` the stored hash, ``content_hash`` the hash of this form, author ``REREAD_AUTHOR``, the stored
    version's date (the content dates from then, and reading a file twice gives the same document) and a message naming both
    schema versions. So the document verifies here, and so does what this library writes of it, also after the next schema
    bump. A stored version that did not hold is left as it was."""
    if not isinstance(doc.version, dict):
        return None
    if not verify_stored(d):
        return False
    old = doc.version
    h = doc.content_hash()
    if h != old["content_hash"] and _is_count(old.get("number")):
        doc.history.append(copy.deepcopy(old))
        doc.version = {"number": old["number"] + 1, "content_hash": h, "parent": old["content_hash"],
                       "author": REREAD_AUTHOR, "date": copy.deepcopy(old.get("date")),
                       "message": f"read as label schema {doc.schema_version} (written as {d.get('schema_version')}); "
                                  "the version held as written"}
    return True


def diff(a: LabelDocument, b: LabelDocument) -> dict:
    """What changed from ``a`` to ``b``: provenance and annotations (added/removed/changed ids), and per label set
    the changed chunks, number of voxels whose value changed and the class transitions ("from->to": count)."""
    out: dict = {"provenance": _diff_ids({k: v.to_dict() for k, v in a.provenance.items()},
                                         {k: v.to_dict() for k, v in b.provenance.items()}),
                 "annotations": _diff_ids({k: v.to_dict() for k, v in a.annotations.items()},
                                          {k: v.to_dict() for k, v in b.annotations.items()}),
                 "label_sets": {}}
    names = sorted(set(a.label_sets) | set(b.label_sets))
    for n in names:
        if n not in a.label_sets or n not in b.label_sets:
            out["label_sets"][n] = {"status": "added" if n in b.label_sets else "removed"}
            continue
        la, lb = a.label_sets[n], b.label_sets[n]
        rec: dict = {"status": "same", "changed_chunks": [], "voxels_changed": 0, "class_transitions": {}}
        keys = sorted(set(la.labels.data) | set(lb.labels.data)
                      | (set(la.prov.data) | set(lb.prov.data) if la.kind == "semantic" else set()))
        for key in keys:
            region = la.labels.chunk_slices(key)
            ca, pa = a.class_and_prov(n, region)
            cb, pb = b.class_and_prov(n, region)
            ia, ib = la.labels.get(region), lb.labels.get(region)
            changed = (ca != cb) | (pa != pb) | (ia != ib)
            if changed.any():
                rec["changed_chunks"].append(".".join(map(str, key)))
                rec["voxels_changed"] += int(changed.sum())
                pairs, cnt = np.unique(np.stack([ca[changed], cb[changed]]), axis=1, return_counts=True)
                for (x, y), c in zip(pairs.T.tolist(), cnt.tolist()):
                    nx = CLASS_BY_ID[x].name if x else "unlabeled"
                    ny = CLASS_BY_ID[y].name if y else "unlabeled"
                    k = f"{nx}->{ny}"
                    rec["class_transitions"][k] = rec["class_transitions"].get(k, 0) + c
        if la.kind == "instance":
            rec["instances"] = _diff_ids(la.instances, lb.instances)
            if any(rec["instances"].values()):
                rec["status"] = "changed"
        if rec["voxels_changed"]:
            rec["status"] = "changed"
        out["label_sets"][n] = rec
    out["identical"] = a.content_hash() == b.content_hash()
    return out


def _diff_ids(a: dict, b: dict) -> dict:
    return {"added": sorted(set(b) - set(a)), "removed": sorted(set(a) - set(b)),
            "changed": sorted(k for k in set(a) & set(b) if a[k] != b[k])}


# --------------------------------------------------------------------------------------------- directory store


def _empty_array(path: str, arr: SparseLabelArray) -> Path:
    """Make ``path`` a zarr v2 array without chunks, and return ``path``. ``.zarray`` is written here, not by zarr, so it
    is the same, byte for byte, whichever version of zarr writes the chunks: what zarr 2.18 wrote.

    A ``Path``, not a text: zarr 3.4 reads a text as an address, and cuts it at a "#" or "?" in a folder's name."""
    shutil.rmtree(path, ignore_errors=True)
    os.makedirs(path)
    meta = {"zarr_format": 2, "shape": list(arr.shape), "chunks": list(arr.chunks), "dtype": arr.dtype.str, "order": "C",
            "fill_value": 0, "filters": None, "dimension_separator": ".",
            "compressor": {"id": "blosc", "cname": "lz4", "clevel": 5, "shuffle": 1, "blocksize": 0}}
    with open(os.path.join(path, ".zarray"), "w") as f:
        json.dump(meta, f, indent=4, sort_keys=True)
    return Path(path)


def write_store(doc: LabelDocument, path: str | os.PathLike) -> None:
    """Write ``doc`` as a directory: labels.json (manifest + chunk hashes), annotations.json, zarr v2 arrays.

    The directory is rewritten in place: chunks that no longer exist are removed, so a git checkout of the
    directory shows exactly which chunk files changed."""
    import zarr  # lazy: only the directory store needs zarr

    path = os.fspath(path)
    os.makedirs(os.path.join(path, "arrays"), exist_ok=True)
    full = doc.to_dict()
    manifest = {k: v for k, v in full.items() if k != "annotations"}
    manifest["label_sets"] = {}
    for name, ls in sorted(doc.label_sets.items()):
        entry = {"task": ls.task, "kind": ls.kind, "arrays": {}}
        arrays = {"labels": ls.labels} | ({"prov": ls.prov} if ls.kind == "semantic" else {})
        for an, arr in arrays.items():
            z = zarr.open_array(_empty_array(os.path.join(path, "arrays", name, an), arr), mode="r+")
            for key, ch in arr.data.items():
                z[arr.chunk_slices(key)] = ch
            entry["arrays"][an] = {"path": f"arrays/{name}/{an}", "dtype": arr.dtype.name, "shape": list(arr.shape),
                                   "chunks": list(arr.chunks),
                                   "chunk_sha256": {k: arr.chunk_hash(tuple(map(int, k.split("."))))
                                                    for k in arr.keys()}}
        if ls.kind == "instance":
            entry["instances"] = full["label_sets"][name]["instances"]
        manifest["label_sets"][name] = entry
    # drop arrays of label sets that no longer exist
    for stale in set(os.listdir(os.path.join(path, "arrays"))) - set(doc.label_sets):
        shutil.rmtree(os.path.join(path, "arrays", stale))
    with open(os.path.join(path, "labels.json"), "w") as f:
        f.write(canonical_json(manifest))
    with open(os.path.join(path, "annotations.json"), "w") as f:
        f.write(canonical_json(full["annotations"]))


def read_store(path: str | os.PathLike) -> LabelDocument:
    """Read a directory written by :func:`write_store`; verifies every chunk against the manifest hashes."""
    import zarr

    path = os.fspath(path)
    with open(os.path.join(path, "labels.json")) as f:
        manifest = json.load(f)
    with open(os.path.join(path, "annotations.json")) as f:
        annotations = json.load(f)
    d = {k: v for k, v in manifest.items() if k != "label_sets"}
    d["annotations"] = annotations
    d["label_sets"] = {}
    for name, entry in manifest.get("label_sets", {}).items():
        s = {"task": entry["task"], "kind": entry["kind"]}
        for an, meta in entry["arrays"].items():
            arr = SparseLabelArray(meta["shape"], meta["chunks"], meta["dtype"])
            z = zarr.open_array(Path(path, meta["path"]), mode="r")
            if list(z.shape) != meta["shape"] or list(z.chunks) != meta["chunks"] or z.dtype.name != meta["dtype"]:
                raise SchemaError(f"{meta['path']}: zarr metadata disagrees with labels.json")
            stored = {k for k in os.listdir(os.path.join(path, meta["path"])) if re.match(r"^\d+(\.\d+)*$", k)}
            if stored != set(meta["chunk_sha256"]):
                raise SchemaError(f"{meta['path']}: chunk files {sorted(stored ^ set(meta['chunk_sha256']))[:5]} "
                                  "disagree with labels.json")
            for k in sorted(stored):
                key = tuple(int(x) for x in k.split("."))
                ch = np.asarray(z[arr.chunk_slices(key)])
                arr.data[key] = ch
                if arr.chunk_hash(key) != meta["chunk_sha256"][k]:
                    raise SchemaError(f"{meta['path']} chunk {k}: sha256 mismatch")
            s[an] = arr.to_dict()
        if entry["kind"] == "instance":
            s["instances"] = entry.get("instances", {})
        d["label_sets"][name] = s
    return LabelDocument.from_dict(d)


# --------------------------------------------------------------------------------------------- project file (issue #22)


def to_project(doc: LabelDocument, *, view_state: dict | None = None, model_runs: list | None = None,
               created_by: str | None = None, sources: list | None = None) -> dict:
    """A JSON-serialisable project-file dict (issue #22 draft): view state, data sources, model runs and the
    label document (annotations + painted labels + provenance). Pure JSON, so it can go in a zip or a download."""
    return {
        "schema": PROJECT_SCHEMA,
        "schema_version": PROJECT_SCHEMA_VERSION,
        "created": _now(),
        "created_by": created_by,
        "sources": list(sources) if sources is not None else (
            [{"dandiset": doc.volume.dandiset, "asset": doc.volume.asset, "level": doc.volume.level}]
            if doc.volume.asset else []),
        "neuroglancer_state": copy.deepcopy(view_state) if view_state is not None else {},
        "model_runs": copy.deepcopy(model_runs) if model_runs is not None else [],
        "labels": doc.to_dict(),
    }


def from_project(p: dict) -> tuple[LabelDocument, dict]:
    """Inverse of :func:`to_project`: returns (label document, the rest of the project dict)."""
    if not isinstance(p, dict) or p.get("schema") != PROJECT_SCHEMA:
        raise SchemaError(f"schema: {PROJECT_SCHEMA!r} required")
    v = _parse_version(p.get("schema_version"))
    if v is None or v[0] != _parse_version(PROJECT_SCHEMA_VERSION)[0]:
        raise SchemaError(f"project schema_version {p.get('schema_version')!r} not supported")
    if "labels" not in p:
        raise SchemaError("project: 'labels' required")
    rest = {k: copy.deepcopy(v) for k, v in p.items() if k != "labels"}
    return LabelDocument.from_dict(p["labels"]), rest


# --------------------------------------------------------------------------------------------- annotations -> masks


def polygon_mask(vertices: np.ndarray, shape: tuple[int, int]) -> np.ndarray:
    """Even-odd fill of a 2-D polygon (vertices in pixel units, pixel centres at integer coordinates)."""
    v = np.asarray(vertices, float)
    rr, cc = np.meshgrid(np.arange(shape[0]), np.arange(shape[1]), indexing="ij")
    inside = np.zeros(shape, bool)
    x0, y0 = v[:, 0], v[:, 1]
    x1, y1 = np.roll(x0, -1), np.roll(y0, -1)
    for a0, b0, a1, b1 in zip(x0, y0, x1, y1):
        if a0 == a1:
            continue
        cond = (rr >= min(a0, a1)) & (rr < max(a0, a1))
        b_at = b0 + (rr - a0) * (b1 - b0) / (a1 - a0)
        inside ^= cond & (cc < b_at)
    return inside


def is_outline_only(a: Annotation) -> bool:
    """A polygon with ``properties.fill = false``: an outline alone, which marks no voxels, is no merge object with an area
    and no coverage region. ``fill`` means nothing on other types: a box with it is still a box."""
    return a.type == "polygon" and a.properties.get("fill") is False


def polygon_rings(geometry: dict) -> list[np.ndarray]:
    """The rings of a polygon annotation (rows of um in the two other axes): ``vertices_um``, then those of ``rings_um``.
    A place is inside when an odd number of rings go around it, so a ring in another one is a hole, and one beside it a piece."""
    return [np.asarray(r, float) for r in [geometry["vertices_um"], *geometry.get("rings_um", [])]]


def in_rings(p: np.ndarray, rings: list[np.ndarray]) -> np.ndarray:
    """Which points (rows of ``p``, in the plane) an odd number of ``rings`` go around; ties fall as in :func:`polygon_mask`."""
    order = np.argsort(p[:, 0], kind="stable")                     # so that an edge meets only the points between its two ends
    x, y = p[order, 0], p[order, 1]
    inside = np.zeros(len(p), bool)
    for r in rings:
        q = np.roll(r, -1, axis=0)
        first, last = (np.searchsorted(x, f(r[:, 0], q[:, 0])) for f in (np.minimum, np.maximum))
        for (a0, b0), (a1, b1), i, j in zip(r, q, first, last):
            if i < j:
                inside[i:j] ^= y[i:j] < b0 + (x[i:j] - a0) * (b1 - b0) / (a1 - a0)
    out = np.zeros(len(p), bool)
    out[order] = inside
    return out


def on_tilted(p: np.ndarray, geometry: dict, reach_um: float) -> np.ndarray:
    """Which places (rows of ``p``, um) are inside a polygon on a tilted plane and at most ``reach_um`` from the plane."""
    p0, a, b, n = plane_frame(geometry["plane"])
    d = p - p0
    out = np.abs(d @ n) <= reach_um
    out[out] = in_rings(np.stack([d[out] @ a, d[out] @ b], 1), polygon_rings(geometry))
    return out


def polygon_points(geometry: dict) -> np.ndarray:
    """The corners of a polygon annotation, all rings together, as rows of ``[z, y, x]`` in um."""
    v, pl = np.concatenate(polygon_rings(geometry)), geometry["plane"]
    if is_tilted(pl):
        p0, a, b, _ = plane_frame(pl)
        return p0 + v[:, :1] * a + v[:, 1:] * b
    ax = "zyx".index(pl["axis"])
    return np.insert(v, ax, pl["position_um"], axis=1)


# Voxels in the box around one filled shape on a tilted plane. The box is mostly empty, so such shapes have a limit of their own
TILTED_BOX_VOXELS = 2 ** 29


def _tilted_mask(a: Annotation, vol: VolumeRef) -> tuple[np.ndarray | None, Region | None]:
    """The voxels of a polygon on a tilted plane: those that the plane passes through, with their center inside the outline
    as seen from across the plane. So the fill has no holes, and on a plane across z, y or x it is that plane's (issue #461)."""
    vs, org = np.asarray(vol.voxel_size_um, float), np.asarray(vol.origin_um, float)
    p0, _, _, n = plane_frame(a.geometry["plane"])
    reach = tilted_reach(a.geometry["plane"], vs)
    pts = (polygon_points(a.geometry) - org) / vs
    more = reach * np.abs(n) / vs
    lo = np.clip(np.floor(pts.min(0) - more), 0, vol.shape).astype(int)
    hi = np.clip(np.ceil(pts.max(0) + more) + 1, 0, vol.shape).astype(int)
    if np.any(hi <= lo):
        return None, None
    size = [int(x) for x in hi - lo]
    if math.prod(size) > TILTED_BOX_VOXELS:
        raise SchemaError(f"annotation {a.id}: the box around this shape on a tilted plane has {math.prod(size)} voxels "
                          f"(limit {TILTED_BOX_VOXELS}): use a coarser level")
    # along the axis that the plane is most across, it passes through at most three voxels of each column
    ax = int(np.argmax(np.abs(n) * vs))
    rest = [i for i in range(3) if i != ax]
    mask = np.zeros(size, bool)
    block = max(1, 2 ** 18 // size[rest[1]])                       # rows at a time
    for row in range(0, size[rest[0]], block):
        rows, cols = np.meshgrid(np.arange(row, min(row + block, size[rest[0]])), np.arange(size[rest[1]]), indexing="ij")
        idx = np.zeros((rows.size, 3))
        idx[:, rest[0]], idx[:, rest[1]] = rows.ravel(), cols.ravel()
        at = org + (idx + lo) * vs                                 # the first voxel of each column
        step = n[ax] * vs[ax]
        mid, half = -((at - p0) @ n) / step, reach / abs(step)
        first = np.ceil(mid - half - 1e-9)
        for k in range(3):
            ok = (first + k < mid + half - 1e-9) & (first + k >= 0) & (first + k < size[ax])
            idx[:, ax] = first + k
            i = idx[ok].astype(int)
            mask[tuple(i.T)] = on_tilted(org + (i + lo) * vs, a.geometry, math.inf)
    return mask, tuple(slice(int(l), int(h)) for l, h in zip(lo, hi))


def annotation_mask(a: Annotation, vol: VolumeRef) -> tuple[np.ndarray | None, Region | None]:
    """Voxel mask (and its bounding region) of a polygon or box annotation on the volume grid."""
    vs = np.asarray(vol.voxel_size_um, float)
    org = np.asarray(vol.origin_um, float)
    shape = np.asarray(vol.shape)
    if a.type == "box":
        lo = np.ceil((np.asarray(a.geometry["min_um"]) - org) / vs - 0.5).astype(int)
        hi = np.floor((np.asarray(a.geometry["max_um"]) - org) / vs - 0.5).astype(int) + 1
        lo, hi = np.clip(lo, 0, shape), np.clip(hi, 0, shape)
        if np.any(hi <= lo):
            return None, None
        region = tuple(slice(int(l), int(h)) for l, h in zip(lo, hi))
        return np.ones([h - l for l, h in zip(lo, hi)], bool), region
    if a.type == "polygon" and is_tilted(a.geometry["plane"]):
        return _tilted_mask(a, vol)
    if a.type == "polygon":
        ax = "zyx".index(a.geometry["plane"]["axis"])
        idx = int(round((a.geometry["plane"]["position_um"] - org[ax]) / vs[ax]))
        if not 0 <= idx < shape[ax]:
            return None, None
        others = [i for i in range(3) if i != ax]
        rings = [(r - org[others]) / vs[others] for r in polygon_rings(a.geometry)]
        v = np.concatenate(rings)
        lo = np.clip(np.floor(v.min(0)).astype(int), 0, shape[others])
        hi = np.clip(np.ceil(v.max(0)).astype(int) + 1, 0, shape[others])
        if np.any(hi <= lo):
            return None, None
        m2 = np.zeros(tuple(int(x) for x in hi - lo), bool)
        for r in rings:
            m2 ^= polygon_mask(r - lo, m2.shape)
        region = [None, None, None]
        region[ax] = slice(idx, idx + 1)
        for o, l, h in zip(others, lo, hi):
            region[o] = slice(int(l), int(h))
        return np.expand_dims(m2, ax), tuple(region)
    return None, None


# --------------------------------------------------------------------------------------------- training / evaluation policy


MERGE_SET_SEP = "__"  # SCHEMA.md 1.3.0: <task>__<author> and <task>__candidate sets of a merged document
ACCEPTED = "accepted"  # SCHEMA.md 1.3.0: params.status of a consensus record a reviewer accepted


def is_accepted_consensus(p: Provenance) -> bool:
    """A consensus record that a reviewer accepted: ``params.status == "accepted"`` (SCHEMA.md 1.3.0). The merge's
    candidates (``"candidate"``) and consensus records without a status are not: only a reviewer's acceptance
    promotes annotations to truth (docs/security/REVIEW.md)."""
    return p.source == "consensus" and (p.params or {}).get("status") == ACCEPTED


def is_merge_set_name(doc: LabelDocument, name: str) -> bool:
    """A merge author or candidate set (``<task>__<author>``, ``<task>__candidate``; SCHEMA.md 1.3.0): a name with
    ``__``."""
    return MERGE_SET_SEP in name


def _unaccepted_consensus_ids(doc: LabelDocument) -> list[int]:
    return [pid for pid, p in doc.provenance.items() if p.source == "consensus" and not is_accepted_consensus(p)]


@dataclass
class PseudoLabelPolicy:
    """How labels of each source enter training (decision recorded in docs/labels/QA.md).

    weight(voxel) = source_weight[source] * (confidence if use_confidence and given, else 1), set to 0 when
    confidence < min_confidence, and 0 for unlabelled / unknown / ignore voxels. Defaults: human and consensus 1.0,
    pseudo 0.25, program 0.1. A consensus record that no reviewer accepted (:func:`is_accepted_consensus` is false:
    the merge's candidates, or no ``params.status``) is not truth: it takes ``unaccepted_consensus_weight`` (default 0)
    instead of ``source_weight["consensus"]``. Weak labels never override human labels: where a human label exists
    in another document or set, merge with :func:`merge_for_training` (human wins). Evaluation never uses weak labels
    or unaccepted consensus (:func:`evaluation_labels`)."""

    source_weight: dict = field(default_factory=lambda: {"human": 1.0, "consensus": 1.0, "pseudo": 0.25,
                                                         "program": 0.1})
    use_confidence: bool = True
    min_confidence: float = 0.0
    exclude_tools: frozenset = frozenset()
    unaccepted_consensus_weight: float = 0.0

    def prov_weights(self, doc: LabelDocument) -> dict[int, float]:
        out = {0: 0.0}
        for pid, p in doc.provenance.items():
            w = float(self.source_weight.get(p.source, 0.0))
            if p.source == "consensus" and not is_accepted_consensus(p):
                w = float(self.unaccepted_consensus_weight)
            if p.tool in self.exclude_tools:
                w = 0.0
            if p.confidence is not None:
                if p.confidence < self.min_confidence:
                    w = 0.0
                elif self.use_confidence:
                    w *= float(p.confidence)
            out[pid] = w
        return out


def training_targets(doc: LabelDocument, set_name: str, region=None,
                     policy: PseudoLabelPolicy | None = None) -> tuple[np.ndarray, np.ndarray]:
    """(class ids, per-voxel loss weights) for training. Unlabelled, unknown and ignore voxels get weight 0."""
    policy = policy or PseudoLabelPolicy()
    cls, prov = doc.class_and_prov(set_name, region)
    pw = policy.prov_weights(doc)
    lut = np.zeros(int(prov.max()) + 1 if prov.size else 1, np.float32)
    for pid, w in pw.items():
        if pid < lut.size:
            lut[pid] = w
    w = lut[prov]
    w[np.isin(cls, list(EXCLUDED_IDS))] = 0.0
    return cls, w


def merge_for_training(strong: LabelDocument, weak: LabelDocument, set_name: str, region=None,
                       policy: PseudoLabelPolicy | None = None) -> tuple[np.ndarray, np.ndarray]:
    """Combine a human-labelled document with a pseudo-labelled one: human labels (incl. ignore/unknown, which
    zero the weight) take precedence; weak labels fill only voxels no human touched."""
    cs, ws = training_targets(strong, set_name, region, policy)
    cw, ww = training_targets(weak, set_name, region, policy)
    _, ps = strong.class_and_prov(set_name, region)
    human = ps > 0
    return np.where(human, cs, cw), np.where(human, ws, ww).astype(np.float32)


def evaluation_labels(doc: LabelDocument, set_name: str, region=None, *, strict: bool = False) -> np.ndarray:
    """Class ids usable as evaluation truth: human labels and accepted consensus only. Voxels from pseudo or program
    sources, from consensus records no reviewer accepted (:func:`is_accepted_consensus`), and unknown/ignore voxels
    become 0 (not evaluated). ``strict=True`` (the gold set, used by ``allineate.evaluate``) raises instead: for a merge
    author or candidate set (:func:`is_merge_set_name`; SCHEMA.md 1.3.0: only the accepted ``<task>`` set is truth),
    and if any weak-source or unaccepted-consensus voxel is present in the region."""
    if strict and is_merge_set_name(doc, set_name):
        raise SchemaError(f"{set_name}: a merge author or candidate set (name with '{MERGE_SET_SEP}') is never evaluation "
                          "truth; only the accepted <task> set is (SCHEMA.md 1.3.0)")
    cls, prov = doc.class_and_prov(set_name, region)
    weak_ids = [pid for pid, p in doc.provenance.items() if p.is_weak]
    weak = np.isin(prov, weak_ids)
    if strict and weak.any():
        raise SchemaError(f"{set_name}: {int(weak.sum())} voxels from pseudo/program sources in an evaluation region")
    unaccepted = np.isin(prov, _unaccepted_consensus_ids(doc))
    if strict and unaccepted.any():
        raise SchemaError(f"{set_name}: {int(unaccepted.sum())} voxels from consensus records no reviewer accepted "
                          f"(params.status is not {ACCEPTED!r}) in an evaluation region")
    out = cls.copy()
    out[weak | unaccepted | np.isin(cls, [UNKNOWN, IGNORE])] = 0
    return out


# --------------------------------------------------------------------------------------------- QA: agreement


def semantic_agreement(a: np.ndarray, b: np.ndarray) -> dict:
    """Agreement between two semantic label arrays on voxels both labelled (not 0/unknown/ignore).

    Reports overlap counts, per-class Dice and per-class prevalence in each source, macro-Dice, Cohen's kappa.
    This is *consistency* between two sources; it is validation only when one side is gold-set truth."""
    a, b = np.asarray(a), np.asarray(b)
    if a.shape != b.shape:
        raise ValueError("shape mismatch")
    la = ~np.isin(a, list(EXCLUDED_IDS))
    lb = ~np.isin(b, list(EXCLUDED_IDS))
    both = la & lb
    out: dict = {"kind": "consistency", "n_labelled_a": int(la.sum()), "n_labelled_b": int(lb.sum()),
                 "n_overlap": int(both.sum()), "per_class": {}}
    if not both.any():
        out.update(macro_dice=None, kappa=None, observed_agreement=None)
        return out
    x, y = a[both].astype(int), b[both].astype(int)
    classes = sorted(set(x.tolist()) | set(y.tolist()))
    n = x.size
    dices = []
    pe = 0.0
    for c in classes:
        ta, tb = x == c, y == c
        inter = int((ta & tb).sum())
        d = 2 * inter / (int(ta.sum()) + int(tb.sum()))
        dices.append(d)
        pe += (ta.sum() / n) * (tb.sum() / n)
        out["per_class"][CLASS_BY_ID[c].name] = {"dice": d, "prevalence_a": float(ta.mean()),
                                                 "prevalence_b": float(tb.mean()), "n_a": int(ta.sum()),
                                                 "n_b": int(tb.sum())}
    po = float((x == y).mean())
    out["observed_agreement"] = po
    out["macro_dice"] = float(np.mean(dices))
    out["kappa"] = float((po - pe) / (1 - pe)) if pe < 1 else 1.0
    return out


def instance_agreement(a: np.ndarray, b: np.ndarray, iou_threshold: float = 0.5) -> dict:
    """Greedy one-to-one matching of instances (ids > 0) by IoU >= threshold. Returns matched / unmatched counts,
    F1, precision and recall of ``b`` against ``a``, and the mean IoU of matches (consistency unless ``a`` is gold)."""
    a, b = np.asarray(a), np.asarray(b)
    ia = [i for i in np.unique(a) if i]
    ib = [i for i in np.unique(b) if i]
    pairs = []
    if ia and ib:
        m = (a > 0) & (b > 0)
        pa, pb = a[m], b[m]
        keys, inter = np.unique(np.stack([pa, pb]), axis=1, return_counts=True)
        size_a = dict(zip(*np.unique(a[a > 0], return_counts=True)))
        size_b = dict(zip(*np.unique(b[b > 0], return_counts=True)))
        for (x, y), n in zip(keys.T.tolist(), inter.tolist()):
            iou = n / (size_a[x] + size_b[y] - n)
            if iou >= iou_threshold:
                pairs.append((iou, x, y))
    pairs.sort(reverse=True)
    used_a, used_b, ious = set(), set(), []
    for iou, x, y in pairs:
        if x in used_a or y in used_b:
            continue
        used_a.add(x)
        used_b.add(y)
        ious.append(iou)
    tp = len(ious)
    fp, fn = len(ib) - tp, len(ia) - tp
    prec = tp / (tp + fp) if tp + fp else None
    rec = tp / (tp + fn) if tp + fn else None
    f1 = 2 * tp / (2 * tp + fp + fn) if (tp + fp + fn) else None
    return {"kind": "consistency", "iou_threshold": iou_threshold, "n_a": len(ia), "n_b": len(ib), "matched": tp,
            "unmatched_a": fn, "unmatched_b": fp, "precision": prec, "recall": rec, "f1": f1,
            "mean_iou": float(np.mean(ious)) if ious else None}

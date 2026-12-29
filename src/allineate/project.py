"""Project files (issue #22): read and write the ZIP the viewer saves, so analysis code can use a session's labels, outlines,
model-run parameters and view, and scripts can make project files the viewer opens.

Format: ``docs/project/SCHEMA.md`` (JSON Schema: ``packages/annotate/schema/project-1.schema.json``). In short, a ZIP with

* ``project.json``: the manifest (``schema`` = ``allineate.project``, ``schema_version`` 1.x): who and when (self-asserted),
  the view (sidebar state + Neuroglancer state, model-run layers as ``run:<n>``), data sources, model runs, label
  documents, Python code references;
* ``labels/<name>/document.json``: a label document (:mod:`allineate.labels`, ``docs/labels/SCHEMA.md``) whose chunks are
  separate entries ``labels/<name>/chunks/<set>/<array>/<i.j.k>`` (each one zlib stream: the bytes the JSON form holds in
  base64);
* ``code/*.py``: Python code with its SHA-256 in the manifest. Nothing here runs it.

The same rules as the browser reader (``packages/annotate/src/project.ts``) apply: size, entry-count and compression caps,
safe entry names, exact chunk sizes and hashes, code hashes, refusal of newer major versions, migration of the 0.x
single-JSON draft (:func:`allineate.labels.to_project`). Only numpy (through :mod:`allineate.labels`) and the standard library.

Example::

    from allineate import project
    p = project.read("session.allineate.zip")
    doc = p.labels["trace"]                       # a allineate.labels.LabelDocument
    classes, prov = doc.class_and_prov("regions")
    for run in p.model_runs: print(run["layer"], run["params"].get("kind"))
    project.write_project("out.allineate.zip", p, labels={**p.labels, "pseudo": doc2}, created_by="script")
"""
from __future__ import annotations

import base64
import copy
import datetime as _dt
import hashlib
import io
import json
import math
import os
import re
import sys
import zipfile
from dataclasses import dataclass, field
from typing import Any

from . import labels as L

SCHEMA = "allineate.project"
SCHEMA_VERSION = "1.1.0"
MANIFEST = "project.json"
SUFFIX = ".allineate.zip"

LIMITS = {
    "file_bytes": 512 << 20, "entries": 50000, "entry_bytes": 256 << 20, "total_bytes": 1 << 30, "ratio": 1000,
    "json_bytes": 64 << 20, "json_depth": 256, "label_bytes": L.LIMITS["label_bytes"], "label_docs": 16,
    "annotations_per_doc": L.LIMITS["annotations"], "code_bytes": 1 << 20, "runs": 64, "layers": 100,
    "view_annotations": 200000,
}
"""Caps of a project file. Each label document in it also meets :data:`allineate.labels.LIMITS` (label sets, chunks, chunk
shape, provenance records, points per outline), checked before any chunk is decompressed."""
TRACE_PREFIX, TRACE_OUTLINES = "trace: ", "trace outlines"

_SEMVER = re.compile(r"(\d{1,9})\.(\d{1,9})\.(\d{1,9})")         # fullmatch: "$" would accept "1.4.0\n"
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$")
_HEX64 = re.compile(r"^[0-9a-f]{64}$")
_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
# label set and label document names: allineate.labels.SET_NAME_MAX, the limit the TypeScript reader (project.ts SET_NAME_MAX)
# and the merge's <task>__<author> names share (issue #130)
SET_NAME_MAX = L.SET_NAME_MAX
_NAME = L.SET_NAME_RE
_NAME_RULE = f"letters, digits, '_' and '-', 1 to {SET_NAME_MAX} characters"
_CODE_ENTRY = re.compile(r"^code/[A-Za-z0-9_-]{1,64}\.py$")
_CHUNK_KEY = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
_RUN_REF = re.compile(r"^run:(\d+)$")
_SEG_URL = re.compile(r"virtual/(?:[0-9a-f]{32}/)?seg/([A-Za-z0-9_-]+)")
_PAGE_TOKEN = re.compile(r"virtual/[0-9a-f]{32}/(slab|seg)/")
_SEG_KIND = re.compile(r"virtual/(?:[0-9a-f]{32}/)?seg/")


class ProjectError(ValueError):
    """A file that is not a valid project file (the message lists what is wrong)."""

    def __init__(self, errors: list[str] | str):
        self.errors = [errors] if isinstance(errors, str) else list(errors)
        super().__init__("; ".join(self.errors[:8]) + (f"; ... ({len(self.errors) - 8} more)" if len(self.errors) > 8 else ""))


def _version(v) -> tuple[int, int, int] | None:
    m = _SEMVER.fullmatch(v) if isinstance(v, str) else None
    return tuple(int(x) for x in m.groups()) if m else None


def safe_entry_name(name: str) -> bool:
    """Relative paths of [A-Za-z0-9._-] segments, no '.' or '..' segment (the browser reader's rule)."""
    if not name or len(name) > 255 or name.startswith("/") or name.endswith("/"):
        return False
    return all(re.match(r"^[A-Za-z0-9._-]+$", s) and s not in (".", "..") for s in name.split("/"))


def _chunk_entry(doc: str, s: str, array: str, key: str) -> str:
    return f"labels/{doc}/chunks/{s}/{array}/{key}"


def _layer_url(layer: dict) -> str | None:
    s = layer.get("source")
    s = s[0] if isinstance(s, list) and s else s
    if isinstance(s, str):
        return s
    if isinstance(s, dict) and isinstance(s.get("url"), str):
        return s["url"]
    return None


def _with_url(layer: dict, url: str) -> dict:
    out = dict(layer)
    s = layer.get("source")
    if isinstance(s, list) and s:
        out["source"] = [dict(s[0], url=url) if isinstance(s[0], dict) else url, *s[1:]]
    elif isinstance(s, dict):
        out["source"] = dict(s, url=url)
    else:
        out["source"] = url
    return out


def encode_params(params: dict) -> str:
    """Run parameters -> segmentation volume id (base64url of the JSON, no padding), as core's encodeParams; half a character
    (a lone surrogate) is written as its escape, as there."""
    raw = L.json_text(params, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_params(vid: str) -> dict:
    """Segmentation volume id (without its ``.stamp``) -> run parameters."""
    vid = vid.split(".")[0]
    return json.loads(base64.urlsafe_b64decode(vid + "=" * (-len(vid) % 4)).decode())


def is_traced_shape(a: Any) -> bool:
    """A vector shape of the viewer's tracing tools (label schema 1.1, issue #145): a line, polygon or freehand region.
    The same rule as project.ts isTracedShape."""
    props = a.get("properties") if isinstance(a, dict) else None
    return isinstance(props, dict) and props.get("tool") == "trace" and props.get("kind") in ("line", "polygon", "freehand")


def without_page_token(url: str) -> str:
    """A virtual volume URL without its page token (``.../virtual/<token>/<kind>/...`` -> ``.../virtual/<kind>/...``, issue
    #73): a token means nothing outside the page that made it. The same rule as project.ts withoutPageToken."""
    return _PAGE_TOKEN.sub(r"virtual/\1/", url, count=1)


def run_params_of(url: str | None) -> dict | None:
    """Run parameters of a ``virtual/[<page token>/]seg/<id>`` layer source, or None."""
    m = _SEG_URL.search(url or "")
    if not m:
        return None
    try:
        p = decode_params(m.group(1))
    except (ValueError, UnicodeDecodeError):
        return None
    return p if isinstance(p, dict) and isinstance(p.get("kind"), str) else None


# --------------------------------------------------------------------------------------------- validation


def _code_ref_errors(c: Any, where: str) -> list[str]:
    if not isinstance(c, dict):
        return [f"{where}: {{entry, sha256, bytes}} required"]
    e = []
    if not (isinstance(c.get("entry"), str) and _CODE_ENTRY.match(c["entry"])):
        e.append(f"{where}.entry: a code/<name>.py entry required")
    if not (isinstance(c.get("sha256"), str) and _HEX64.match(c["sha256"])):
        e.append(f"{where}.sha256: 64 lowercase hex digits required")
    b = c.get("bytes")
    if not (isinstance(b, int) and not isinstance(b, bool) and 0 <= b <= LIMITS["code_bytes"]):
        e.append(f"{where}.bytes: an integer from 0 to {LIMITS['code_bytes']} required")
    return e


def validate_manifest(m: Any) -> list[str]:
    """Structural validation of ``project.json`` (version 1.x); the same rules as the browser's ``validateManifest``."""
    if not isinstance(m, dict):
        return ["project.json: an object required"]
    e: list[str] = []
    if m.get("schema") != SCHEMA:
        e.append(f"schema: {SCHEMA!r} required")
    v = _version(m.get("schema_version"))
    if v is None:
        e.append("schema_version: MAJOR.MINOR.PATCH required")
    elif v[0] != 1:
        e.append(f"schema_version: {m.get('schema_version')} is not a 1.x version (this reader reads {SCHEMA_VERSION})")
    if not (isinstance(m.get("created"), str) and _DATE.match(m["created"])):
        e.append("created: an ISO 8601 date or date-time required")
    cb = m.get("created_by", 0)                   # missing: an error, as null must be written out
    if cb is not None and not (isinstance(cb, str) and len(cb) <= 200):
        e.append("created_by: a string (<= 200 characters) or null required")
    app = m.get("app")
    if app is not None and not (isinstance(app, dict) and isinstance(app.get("name"), str)):
        e.append("app: {name, url?} or null required")
    if "title" in m and not (isinstance(m["title"], str) and len(m["title"]) <= 500):
        e.append("title: a string (<= 500 characters) required")
    runs, run_layers = m.get("model_runs"), {}
    if not isinstance(runs, list):
        e.append("model_runs: a list required")
    else:
        if len(runs) > LIMITS["runs"]:
            e.append(f"model_runs: {len(runs)} runs (limit {LIMITS['runs']})")
        for i, r in enumerate(runs):
            w = f"model_runs[{i}]"
            if not isinstance(r, dict):
                e.append(f"{w}: an object required")
                continue
            layer = r.get("layer", 0)                 # missing: an error (null means a run without a layer)
            if layer is not None and not (isinstance(layer, str) and layer):
                e.append(f"{w}.layer: a layer name or null required")
            params = r.get("params")
            if not isinstance(params, dict):
                e.append(f"{w}.params: an object required")
            else:
                if layer is not None and not isinstance(params.get("kind"), str):
                    e.append(f"{w}.params.kind: a string required for a run that backs a layer")
                if "code" in params:
                    e.append(f"{w}.params.code: Python code is stored as its own entry (model_runs[].code), not in the parameters")
            if "code" not in r:
                e.append(f"{w}.code: required (null when there is none)")
            elif r["code"] is not None:
                e += _code_ref_errors(r["code"], f"{w}.code")
            if "code_stripped" in r and not isinstance(r["code_stripped"], bool):
                e.append(f"{w}.code_stripped: true or false required")
            if r.get("code_stripped") and layer is not None:
                e.append(f"{w}: a run saved without its code backs no layer (layer: null)")
            if isinstance(params, dict) and params.get("kind") == "py" and layer is not None and r.get("code") is None:
                e.append(f"{w}: a Python run that backs a layer needs its code")
            run_layers[i] = layer if isinstance(layer, str) else None
    view = m.get("view")
    if not (isinstance(view, dict) and isinstance(view.get("ui"), dict) and isinstance(view.get("neuroglancer"), dict)):
        e.append("view: {ui: object, neuroglancer: object} required")
    else:
        layers = view["neuroglancer"].get("layers")
        if layers is not None and not isinstance(layers, list):
            e.append("view.neuroglancer.layers: a list required")
        elif isinstance(layers, list):
            if len(layers) > LIMITS["layers"]:
                e.append(f"view.neuroglancer.layers: {len(layers)} layers (limit {LIMITS['layers']})")
            names, used, n_ann = set(), set(), 0
            for i, lay in enumerate(layers):
                w = f"view.neuroglancer.layers[{i}]"
                if not (isinstance(lay, dict) and isinstance(lay.get("name"), str) and isinstance(lay.get("type"), str)):
                    e.append(f"{w}: {{name, type}} required")
                    continue
                if lay["name"] in names:
                    e.append(f"{w}: duplicate layer name {lay['name']!r}")
                names.add(lay["name"])
                if isinstance(lay.get("annotations"), list):
                    n_ann += len(lay["annotations"])
                url = _layer_url(lay)
                ref = _RUN_REF.match(url) if url else None
                if ref:
                    k = int(ref.group(1))
                    if k not in run_layers:
                        e.append(f"{w}: source run:{k} names no model run")
                    elif run_layers[k] != lay["name"]:
                        e.append(f"{w}: source run:{k} belongs to layer {run_layers[k]!r}")
                    else:
                        used.add(k)
                elif url and _SEG_KIND.search(url):
                    e.append(f"{w}: a model-run layer must reference model_runs (source run:<n>), not a virtual/seg URL")
            if n_ann > LIMITS["view_annotations"]:
                e.append(f"view: {n_ann} annotations (limit {LIMITS['view_annotations']})")
            for k, name in run_layers.items():
                if name is not None and k not in used:
                    e.append(f"model_runs[{k}].layer: no view layer {name!r} with source run:{k}")
        else:
            for k, name in run_layers.items():
                if name is not None:
                    e.append(f"model_runs[{k}].layer: the view has no layers")
    srcs = m.get("sources")
    if not isinstance(srcs, list):
        e.append("sources: a list required")
    else:
        for i, s in enumerate(srcs):
            w = f"sources[{i}]"
            if not isinstance(s, dict):
                e.append(f"{w}: an object required")
                continue
            if not any(isinstance(s.get(k), str) for k in ("zarr", "url", "asset")):
                e.append(f"{w}: one of zarr, url, asset required")
            if "zarr" in s and not (isinstance(s["zarr"], str) and _UUID.match(s["zarr"])):
                e.append(f"{w}.zarr: a DANDI zarr id (UUID) required")
            if "layers" in s and not (isinstance(s["layers"], list) and all(isinstance(x, str) for x in s["layers"])):
                e.append(f"{w}.layers: a list of layer names required")
    labs = m.get("labels")
    if not isinstance(labs, list):
        e.append("labels: a list required")
    else:
        if len(labs) > LIMITS["label_docs"]:
            e.append(f"labels: {len(labs)} documents (limit {LIMITS['label_docs']})")
        seen = set()
        for i, r in enumerate(labs):
            w = f"labels[{i}]"
            if not (isinstance(r, dict) and isinstance(r.get("name"), str) and _NAME.match(r["name"])):
                e.append(f"{w}.name: {_NAME_RULE} required")
                continue
            if r["name"] in seen:
                e.append(f"{w}.name: duplicate {r['name']}")
            seen.add(r["name"])
            if r.get("entry") != f"labels/{r['name']}/document.json":
                e.append(f"{w}.entry: labels/{r['name']}/document.json required")
    if "editor_code" not in m:
        e.append("editor_code: required (null when there is none)")
    elif m["editor_code"] is not None:
        e += _code_ref_errors(m["editor_code"], "editor_code")
    return e


def _label_doc_errors(d: Any, name: str, form: str) -> list[str]:
    """Structural checks of a label document inside a project (chunks ``inline`` or as ``entries``); allineate.labels does the rest."""
    where = f"labels[{name}]"
    if not isinstance(d, dict):
        return [f"{where}: an object required"]
    e = []
    if d.get("schema") != L.SCHEMA:
        e.append(f"{where}.schema: {L.SCHEMA!r} required")
    v = _version(d.get("schema_version"))
    if v is None or v[0] != _version(L.SCHEMA_VERSION)[0]:
        e.append(f"{where}.schema_version: {L.OLDEST_VERSION} or later in {L.SCHEMA_VERSION.split('.')[0]}.x required")
    elif v[:2] > _version(L.SCHEMA_VERSION)[:2]:  # it may hold what this reader would drop, such as the holes of 1.4.0
        return [(f"{where}.schema_version: made by a newer version of the label format ({d['schema_version']}); this library reads "
                 f"up to {L.SCHEMA_VERSION}: update allineate")]
    elif v < _version(L.OLDEST_VERSION):     # not opened, so that nothing of the project is read in another way
        return [f"{where}.schema_version: {L.older_error(d['schema_version'])}"]
    shape = (d.get("volume") or {}).get("shape") if isinstance(d.get("volume"), dict) else None
    if not L.positive_ints(shape, 3):         # integers, not 10.0 or true: the caps count shapes as declared (#77)
        e.append(f"{where}.volume.shape: three positive integers required")
        shape = None
    caps = L.limit_errors(d, {"annotations": LIMITS["annotations_per_doc"], "label_bytes": LIMITS["label_bytes"]})
    if caps:                            # sizes and counts first: nothing below walks an oversized document
        return e + [f"{where}.{x}" for x in caps]
    sets = d.get("label_sets")
    if not isinstance(sets, dict):
        return e + [f"{where}.label_sets: an object required"]
    for sname, s in sets.items():
        w = f"{where}.label_sets[{sname}]"
        if not _NAME.match(sname):
            e.append(f"{w}: invalid name ({_NAME_RULE}; this one has {len(sname)})")
        if not isinstance(s, dict) or s.get("kind") not in ("semantic", "instance"):
            e.append(f"{w}.kind: semantic or instance required")
            continue
        arrays = [("labels", "uint8"), ("prov", "uint16")] if s["kind"] == "semantic" else [("labels", "uint32")]
        for an, dtype in arrays:
            a, wa = s.get(an), f"{w}.{an}"
            if not isinstance(a, dict):
                e.append(f"{wa}: an array object required")
                continue
            if a.get("dtype") != dtype:
                e.append(f"{wa}.dtype: {dtype} required")
            if shape is not None and not (L.positive_ints(a.get("shape"), 3) and a["shape"] == shape):
                e.append(f"{wa}.shape: must equal volume.shape {shape} (integers)")
            chunks = a.get("chunks")
            if not L.positive_ints(chunks, 3):
                e.append(f"{wa}.chunks: three positive integers required")
                chunks = None
            want = "zlib+base64" if form == "inline" else "zlib"
            if a.get("encoding") != want:
                e.append(f"{wa}.encoding: {want} required")
            data = a.get("data")
            if not isinstance(data, dict):
                e.append(f"{wa}.data: an object required")
                continue
            for k, rec in data.items():
                if not _CHUNK_KEY.match(k):          # one spelling per chunk: a document decodes to at most its grid
                    e.append(f"{wa}.data[{k[:40]}]: chunk key i.j.k (whole numbers, no leading zeros) required")
                elif shape and chunks and any(int(p) >= math.ceil(shape[i] / chunks[i]) for i, p in enumerate(k.split("."))):
                    e.append(f"{wa}.data[{k}]: chunk key outside the chunk grid")
                if not (isinstance(rec, dict) and isinstance(rec.get("sha256"), str) and _HEX64.match(rec["sha256"])):
                    e.append(f"{wa}.data[{k}].sha256: 64 lowercase hex digits required")
                elif form == "inline" and not isinstance(rec.get("data"), str):
                    e.append(f"{wa}.data[{k}]: data (base64) required")
                elif form == "entries" and rec.get("file") != _chunk_entry(name, sname, an, k):
                    e.append(f"{wa}.data[{k}]: file (its chunk entry) required")
    return e


# Annotate's settings (version 1.1.0, issue #253): ``view.ui.annotate`` keeps the modes UI's label set, class, stroke and
# blind (1.0.0, also in links) and, in project files, fill, outline simplification and smoothing, the edit tolerance, the
# label for new shapes, the ontologies searched and the shapes hidden in the list of annotations. The same checks as
# readAnnotateSettings in packages/annotate/src/project.ts.
ANNOTATE_CHOICES = {"simplify": (0, 0.5, 1, 2), "smooth": (0, 1, 2), "edit_tol": (0.5, 1, 2, 4), "ontologies": ("uberon,cl", "uberon", "cl", "")}
_SETTING_KEYS = ("task", "cls", "stroke", "blind", "fill", "simplify", "smooth", "edit_tol", "label", "ontologies", "hidden")
_ONLY_FILES = ("fill", "simplify", "smooth", "edit_tol", "label", "ontologies")   # the settings links do not keep
_LABEL_KEYS = ("source", "text", "list", "class", "term", "iri", "ontology", "version")
_SHAPE_ID = re.compile(r"[A-Za-z0-9_./-]{1,128}")        # "alice/s0freehand1" after a merge (#453). fullmatch: "$" would also match before a final line break


def annotate_settings(x: Any) -> tuple[dict, list[str]]:
    """Annotate's settings from ``view.ui.annotate``, each one checked: ``(settings, dropped)``. A value that breaks its rule
    is left out and named in ``dropped`` (the file still loads, with the default for it); keys that are not settings are not
    returned."""
    out: dict = {}
    dropped: list[str] = []
    if x is None:
        return out, dropped
    if not isinstance(x, dict):
        return out, ["view.ui.annotate: an object required"]

    def one(k: str, ok: bool, v: Any, why: str) -> None:
        if k not in x:
            return
        if ok:
            out[k] = v
        else:
            dropped.append(f"view.ui.annotate.{k}: {why}")

    num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
    one("task", isinstance(x.get("task"), str) and len(x["task"]) <= 40, x.get("task"), "a label set name (at most 40 characters)")
    one("cls", isinstance(x.get("cls"), int) and not isinstance(x["cls"], bool) and 0 <= x["cls"] <= 255, x.get("cls"),
        "a class id from 0 to 255")
    one("stroke", x.get("stroke") in ("add", "subtract"), x.get("stroke"), "add or subtract")
    one("blind", isinstance(x.get("blind"), bool), x.get("blind"), "true or false")
    one("fill", isinstance(x.get("fill"), bool), x.get("fill"), "true or false")
    for k, allowed in ANNOTATE_CHOICES.items():
        v = x.get(k)
        ok = v in allowed and (isinstance(v, str) if k == "ontologies" else num(v))
        one(k, ok, v, f"one of {json.dumps(list(allowed))}")
    lab = x.get("label")
    lab_ok = lab is None or (isinstance(lab, dict) and lab.get("source") in ("ontology", "text") and not L._validate_label(lab, "label"))
    one("label", lab_ok, None if lab is None else {k: copy.deepcopy(lab[k]) for k in _LABEL_KEYS if isinstance(lab, dict) and k in lab},
        "null, or an ontology or free-text label (label schema 1.2)")
    if "hidden" in x:
        ids = x["hidden"] if isinstance(x["hidden"], list) else None
        if ids is None or len(ids) > LIMITS["annotations_per_doc"]:
            dropped.append(f"view.ui.annotate.hidden: a list of at most {LIMITS['annotations_per_doc']} shape ids required")
        else:
            ok = [i for i in ids if isinstance(i, str) and _SHAPE_ID.fullmatch(i)]
            out["hidden"] = list(dict.fromkeys(ok))
            if len(ok) < len(ids):
                dropped.append(f"view.ui.annotate.hidden: {len(ids) - len(ok)} entries that are not shape ids")
    return out, dropped


def _with_annotate_settings(ui: dict) -> tuple[dict, list[str]]:
    """``view.ui`` with its Annotate settings as :func:`annotate_settings` accepts them; other keys of ``ui.annotate`` kept."""
    if "annotate" not in ui:
        return ui, []
    settings, dropped = annotate_settings(ui["annotate"])
    rest = {k: v for k, v in ui["annotate"].items() if k not in _SETTING_KEYS} if isinstance(ui["annotate"], dict) else {}
    return {**ui, "annotate": {**rest, **settings}}, dropped


# --------------------------------------------------------------------------------------------- the review queue

REVIEW_SCHEMA = "allineate.review/1"
REVIEW_LIMITS = {"items": 1000, "strips": 200, "reasons": 10, "note": 2000, "reviewer": 200, "layers": 200}
_DECISIONS = ("accept", "reject", "unsure")
_IMAGES = ("even", "stored", "seams", "mixed")  # the image a decision was made on (a record's view.image, #273)


def review_errors(r: Any) -> list[str]:
    """The problems of the review queue of a project file (``review``, 1.1.0, issue #253; empty: none), as the browser reader
    finds them: the viewer's Review export (``allineate.review/1``) with the slab it is for (its names and the zarr ids of its
    strips), the queue's items and one record per decided item."""
    if not isinstance(r, dict):
        return ["review: an object required"]
    R, e = REVIEW_LIMITS, []

    def text(v, n):
        return isinstance(v, str) and len(v) <= n

    def num(v):
        return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)

    def nums(v):
        return isinstance(v, list) and 1 <= len(v) <= 32 and all(num(x) for x in v)

    def scale(d, k):
        return k not in d or (num(d[k]) and d[k] > 0)

    if r.get("schema") != REVIEW_SCHEMA:
        e.append(f"review.schema: {json.dumps(REVIEW_SCHEMA)} required")
    slab = r.get("slab")
    if not isinstance(slab, dict):
        e.append("review.slab: the slab of the queue required")
    else:
        st = slab.get("strips")
        if not isinstance(st, list) or not 1 <= len(st) <= R["strips"] or not all(isinstance(v, str) and _UUID.match(v) for v in st):
            e.append(f"review.slab.strips: 1 to {R['strips']} zarr ids required")
        e += [f"review.slab.{k}: a name of at most 80 characters required" for k in ("sub", "stain", "sample", "session")
              if k in slab and not text(slab[k], 80)]
        if "mode" in slab and slab["mode"] not in ("slab", "strip"):
            e.append("review.slab.mode: slab or strip required")
    if "queue_without_slab" in r and not isinstance(r["queue_without_slab"], bool):
        e.append("review.queue_without_slab: true or false required")
    ids: set[str] = set()
    items = r.get("items")
    if not isinstance(items, list) or not 1 <= len(items) <= R["items"]:
        e.append(f"review.items: a list of 1 to {R['items']} items required")
    else:
        for i, it in enumerate(items):
            w = f"review.items[{i}]"
            if not isinstance(it, dict):
                e.append(f"{w}: an object required")
                continue
            if not text(it.get("id"), 80) or it["id"] in ids:
                e.append(f"{w}.id: an id of at most 80 characters, not used before, required")
            else:
                ids.add(it["id"])
            if not nums(it.get("position")):
                e.append(f"{w}.position: a list of numbers required")
            if not scale(it, "crossSectionScale"):
                e.append(f"{w}.crossSectionScale: a positive number required")
            if "question" in it and not text(it["question"], 300):
                e.append(f"{w}.question: a text of at most 300 characters required")
    recs = r.get("records")
    if not isinstance(recs, list) or len(recs) > len(ids):
        e.append("review.records: a list of at most one record per item required")
    else:
        done: set[str] = set()
        for i, x in enumerate(recs):
            w = f"review.records[{i}]"
            if not isinstance(x, dict):
                e.append(f"{w}: an object required")
                continue
            if not isinstance(x.get("item"), str) or x["item"] not in ids or x["item"] in done:
                e.append(f"{w}.item: an item of the queue, once, required")
            else:
                done.add(x["item"])
            if x.get("decision") not in _DECISIONS:
                e.append(f"{w}.decision: one of {', '.join(_DECISIONS)} required")
            rs = x.get("reasons")
            if not isinstance(rs, list) or len(rs) > R["reasons"] or not all(text(v, 80) for v in rs):
                e.append(f"{w}.reasons: a list of at most {R['reasons']} texts required")
            if not text(x.get("note"), R["note"]):
                e.append(f"{w}.note: a text of at most {R['note']} characters required")
            if not text(x.get("reviewer"), R["reviewer"]):
                e.append(f"{w}.reviewer: a name of at most {R['reviewer']} characters required")
            if not isinstance(x.get("time"), str) or not _DATE.match(x["time"]):
                e.append(f"{w}.time: an ISO 8601 date-time required")
            v = x.get("view")
            if not isinstance(v, dict) or not nums(v.get("position")) or not scale(v, "crossSectionScale"):
                e.append(f"{w}.view: {{position, crossSectionScale?}} required")
            elif "image" in v and v["image"] not in _IMAGES:
                e.append(f"{w}.view.image: one of {', '.join(_IMAGES)} required")
            ls = x.get("layers")
            if not isinstance(ls, list) or len(ls) > R["layers"] or not all(text(v, 200) for v in ls):
                e.append(f"{w}.layers: a list of at most {R['layers']} layer names required")
    return e


def _review_slab(s: dict) -> str:
    return f"{s.get('sub', '')} {s.get('stain', '')} sample {s.get('sample', '')}" + (", one strip" if s.get("mode") == "strip" else "")


# --------------------------------------------------------------------------------------------- the project


@dataclass
class Project:
    """A project read from a file. ``labels``: name -> :class:`allineate.labels.LabelDocument` (``"trace"``: the viewer's
    tracing labels); ``code``: entry -> text (never run here); ``label_json``: name -> the document in JSON form."""

    manifest: dict
    labels: dict[str, L.LabelDocument] = field(default_factory=dict)
    code: dict[str, str] = field(default_factory=dict)
    label_json: dict[str, dict] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)

    @property
    def view(self) -> dict:
        return self.manifest["view"]

    @property
    def model_runs(self) -> list[dict]:
        return self.manifest["model_runs"]

    @property
    def sources(self) -> list[dict]:
        return self.manifest["sources"]

    @property
    def review(self) -> dict | None:
        """The viewer's review queue and decisions with their slab (``allineate.review/1``), or None."""
        return self.manifest.get("review")

    @property
    def created(self) -> str:
        """When the file says it was saved (self-asserted)."""
        return self.manifest["created"]

    @property
    def created_by(self) -> str | None:
        """Who the file says saved it (self-asserted, not verified)."""
        return self.manifest["created_by"]

    def run_params(self, i: int, *, with_code: bool = True) -> dict:
        """Parameters of model run ``i`` as the viewer encodes them in a layer URL (Python code put back when present)."""
        r = self.model_runs[i]
        p = copy.deepcopy(r["params"])
        if with_code and r.get("code"):
            p["code"] = self.code[r["code"]["entry"]]
        return p

    def neuroglancer_state(self, base: str = "https://sensein.group/allineate/", stamp: str = "p") -> dict:
        """The Neuroglancer state with model-run layers pointing at ``base``'s virtual volumes (as the viewer loads it)."""
        ng = copy.deepcopy(self.view["neuroglancer"])
        out = []
        for lay in ng.get("layers", []) or []:
            m = _RUN_REF.match(_layer_url(lay) or "")
            if m:
                lay = _with_url(lay, f"precomputed://{base.rstrip('/')}/virtual/seg/{encode_params(self.run_params(int(m.group(1))))}.{stamp}")
            out.append(lay)
        if "layers" in ng:
            ng["layers"] = out
        return ng

    def summary(self) -> list[str]:
        m = self.manifest
        lines = [f"{SCHEMA} {m['schema_version']}, saved {m['created']}" + (f" by {m['created_by']}" if m["created_by"] else "")
                 + " (self-asserted)",
                 f"view: {len(m['view']['neuroglancer'].get('layers', []) or [])} layers; sources: "
                 + (", ".join(s.get("zarr") or s.get("asset") or s.get("url", "?") for s in m["sources"]) or "none")]
        for i, r in enumerate(m["model_runs"]):
            lines.append(f"run {i}: {r['params'].get('kind', '?')} -> layer {r['layer']!r}"
                         + (f", Python code {r['code']['entry']} ({r['code']['bytes']} bytes)" if r.get("code") else "")
                         + (" (code left out)" if r.get("code_stripped") else ""))
        for name, doc in self.labels.items():
            sets = ", ".join(f"{k} ({ls.kind}, {sum(ls.labels.counts().values())} voxels)" for k, ls in sorted(doc.label_sets.items()))
            shapes = sum(1 for a in doc.annotations.values() if is_traced_shape(a.to_dict()))
            lines.append(f"labels {name!r}: level {doc.volume.level}, grid {list(doc.volume.shape)}, {sets or 'no label sets'}, "
                         f"{len(doc.annotations)} annotations ({shapes} traced shapes)")
        if m.get("editor_code"):
            lines.append(f"editor code: {m['editor_code']['entry']} ({m['editor_code']['bytes']} bytes)")
        an = annotate_settings(m["view"]["ui"].get("annotate"))[0]
        if any(k in an for k in _ONLY_FILES) or an.get("hidden"):
            lines.append("Annotate settings" + (f", label {an['label']['text']!r}" if an.get("label") else "")
                         + (f", {len(an['hidden'])} shapes hidden in the list of annotations" if an.get("hidden") else ""))
        if m.get("review"):
            rv = m["review"]
            n, d = len(rv["items"]), len(rv["records"])
            lines.append(f"review queue of {_review_slab(rv['slab'])}: {n} item{'s' * (n != 1)}, {d} decision{'s' * (d != 1)}")
        return lines + self.warnings


def _read_entries(zf: zipfile.ZipFile, lim: dict) -> dict[str, bytes]:
    infos = [i for i in zf.infolist() if not (i.filename.endswith("/") and i.file_size == 0)]
    if len(infos) > lim["entries"]:
        raise ProjectError(f"{len(infos)} entries (limit {lim['entries']})")
    total, names = 0, set()
    for i in infos:
        if not safe_entry_name(i.filename):
            raise ProjectError(f"unsafe entry name {i.filename[:80]!r}")
        if i.filename in names:
            raise ProjectError(f"duplicate entry {i.filename}")
        names.add(i.filename)
        if i.flag_bits & 0x41:
            raise ProjectError(f"{i.filename}: encrypted entries are not supported")
        if i.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise ProjectError(f"{i.filename}: compression method {i.compress_type} is not supported (stored or deflate only)")
        if i.file_size > lim["entry_bytes"]:
            raise ProjectError(f"{i.filename}: {i.file_size} bytes (limit {lim['entry_bytes']})")
        if i.compress_type == zipfile.ZIP_DEFLATED and i.file_size > max(1, i.compress_size) * lim["ratio"]:
            raise ProjectError(f"{i.filename}: compression ratio above {lim['ratio']}")
        total += i.file_size
        if total > lim["total_bytes"]:
            raise ProjectError(f"more than {lim['total_bytes']} uncompressed bytes in total")
    out = {}
    for i in infos:
        with zf.open(i) as f:                       # reads at most file_size bytes and checks the CRC
            b = f.read(i.file_size + 1)
        if len(b) != i.file_size:
            raise ProjectError(f"{i.filename}: {len(b)} bytes, the directory says {i.file_size}")
        out[i.filename] = b
    return out


def _json(b: bytes, where: str, lim: dict) -> Any:
    """JSON from the file, within the size and nesting limits; any failure is a ProjectError (never a RecursionError)."""
    if len(b) > lim["json_bytes"]:
        raise ProjectError(f"{where}: {len(b)} bytes (limit {lim['json_bytes']})")
    try:
        d = json.loads(b.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as e:
        raise ProjectError(f"{where}: not valid JSON: {e}") from None
    except RecursionError:
        raise ProjectError(f"{where}: nested more than {lim['json_depth']} levels deep") from None
    stack = [(d, 1)]
    while stack:                                    # iterative: deep nesting must not reach Python's recursion limit later
        v, depth = stack.pop()
        if isinstance(v, (dict, list)):
            if depth > lim["json_depth"]:
                raise ProjectError(f"{where}: nested more than {lim['json_depth']} levels deep")
            stack.extend((c, depth + 1) for c in (v.values() if isinstance(v, dict) else v))
    return d


def _inflate_exact(z: bytes, want: int, where: str) -> bytes:
    try:
        return L.inflate_exact(z, want, where)
    except L.SchemaError as e:
        raise ProjectError(e.errors) from None


def read(src: str | os.PathLike | bytes, *, limits: dict | None = None) -> Project:
    """Read a project file (a path or the bytes): a 1.x ZIP, or a 0.x JSON draft (migrated). Validates everything the
    browser reader does, then the label documents deeply (:func:`allineate.labels.validate_deep`). Runs no code."""
    lim = {**LIMITS, **(limits or {})}
    if isinstance(src, (bytes, bytearray)):
        data = bytes(src)
    else:
        if os.path.getsize(src) > lim["file_bytes"]:
            raise ProjectError(f"the file is larger than {lim['file_bytes']} bytes")
        with open(src, "rb") as f:
            data = f.read()
    if len(data) > lim["file_bytes"]:
        raise ProjectError(f"the file has {len(data)} bytes (limit {lim['file_bytes']})")
    if data.lstrip()[:1] == b"{":
        d = _json(data, "the JSON project", lim)
        if isinstance(d, dict) and d.get("schema") == L.SCHEMA:
            raise ProjectError("this is a label file (allineate.labels), not a project: use allineate.labels.LabelDocument.from_dict")
        v = _version(d.get("schema_version")) if isinstance(d, dict) else None
        if not isinstance(d, dict) or d.get("schema") != SCHEMA or v is None or v[0] != 0:
            raise ProjectError("not a project file (a JSON project must be the 0.x draft; 1.x projects are ZIP files)")
        p = read(_migrate(d), limits=limits)
        p.warnings.insert(0, f"migrated from project version {d.get('schema_version')} (the single-JSON draft) to {SCHEMA_VERSION}")
        return p
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as e:
        raise ProjectError(f"not a project file ({e})") from None
    try:
        files = _read_entries(zf, lim)
    except zipfile.BadZipFile as e:                 # CRC errors and truncated entries
        raise ProjectError(str(e)) from None
    if MANIFEST not in files:
        raise ProjectError("project.json missing: not a project file")
    m = _json(files[MANIFEST], MANIFEST, lim)
    v = _version(m.get("schema_version")) if isinstance(m, dict) else None
    if v and v[0] > 1:
        raise ProjectError(f"made by a newer version of the format ({m['schema_version']}); this reader reads 1.x: update allineate")
    errs = validate_manifest(m)
    if errs:
        raise ProjectError(errs)
    used, p = {MANIFEST}, Project(manifest=m)
    m["view"]["ui"], dropped = _with_annotate_settings(m["view"]["ui"])   # Annotate's settings (1.1.0): a broken one left out
    p.warnings += [f"a setting was left out ({d})" for d in dropped]
    bad = review_errors(m["review"]) if "review" in m else []           # the review queue (1.1.0): left out when broken
    if bad:
        del m["review"]
        p.warnings.append(f"the review queue was left out ({'; '.join(bad[:3])}{'; ...' if len(bad) > 3 else ''})")
    for ref in [r.get("code") for r in m["model_runs"]] + [m.get("editor_code")]:
        if not ref or ref["entry"] in p.code:
            continue
        b = files.get(ref["entry"])
        if b is None:
            raise ProjectError(f"{ref['entry']}: missing")
        if len(b) != ref["bytes"] or len(b) > lim["code_bytes"]:
            raise ProjectError(f"{ref['entry']}: {len(b)} bytes, the manifest says {ref['bytes']}")
        if hashlib.sha256(b).hexdigest() != ref["sha256"]:
            raise ProjectError(f"{ref['entry']}: SHA-256 does not match the manifest")
        try:
            p.code[ref["entry"]] = b.decode("utf-8")
        except UnicodeDecodeError:
            raise ProjectError(f"{ref['entry']}: not UTF-8 text") from None
        used.add(ref["entry"])
    label_bytes = 0
    for ref in m["labels"]:
        b = files.get(ref["entry"])
        if b is None:
            raise ProjectError(f"{ref['entry']}: missing")
        used.add(ref["entry"])
        doc = _json(b, ref["entry"], lim)
        errs = _label_doc_errors(doc, ref["name"], "entries")
        if errs:
            raise ProjectError(errs)
        arrays = [a for s in doc["label_sets"].values() for a in (s.get("labels"), s.get("prov")) if a]
        label_bytes += sum(L.chunk_nbytes(a, k) for a in arrays for k in a["data"])
        if label_bytes > lim["label_bytes"]:
            raise ProjectError(f"label chunks decode to more than {lim['label_bytes']} bytes")
        for a in arrays:
            for k, rec in list(a["data"].items()):
                z = files.get(rec["file"])
                if z is None:
                    raise ProjectError(f"{rec['file']}: missing")
                raw = _inflate_exact(z, L.chunk_nbytes(a, k), rec["file"])
                if hashlib.sha256(raw).hexdigest() != rec["sha256"]:
                    raise ProjectError(f"{rec['file']}: SHA-256 does not match (corrupt or edited)")
                a["data"][k] = {"data": base64.b64encode(z).decode("ascii"), "sha256": rec["sha256"]}
                used.add(rec["file"])
            a["encoding"] = "zlib+base64"
        p.label_json[ref["name"]] = doc
        try:
            p.labels[ref["name"]] = L.LabelDocument.from_dict(copy.deepcopy(doc))
        except L.SchemaError as e:
            raise ProjectError([f"labels[{ref['name']}]: {x}" for x in e.errors]) from None
    unused = sorted(set(files) - used)
    if unused:
        p.warnings.append(f"{len(unused)} entries not named by project.json ignored ({', '.join(unused[:3])})")
    return p


# --------------------------------------------------------------------------------------------- writing


def _strip_view(ng: dict, include_code: bool) -> tuple[dict, list[dict], dict[str, str]]:
    """Viewer state -> (state without tracing layers and with run:<n> sources, runs, code entries): the browser's rules."""
    ng = copy.deepcopy(ng or {})
    runs, code, layers = [], {}, []
    for lay in ng.get("layers", []) or []:
        url = _layer_url(lay)
        params = run_params_of(url) if lay.get("type") == "segmentation" else None
        if str(lay.get("name", "")).startswith(TRACE_PREFIX) or (params or {}).get("kind") == "trace":
            continue
        if lay.get("name") == TRACE_OUTLINES:
            own = [a for a in lay.get("annotations", []) or [] if not str((a or {}).get("id", "")).startswith("trace-")]
            if own:
                layers.append(dict(lay, annotations=own))
            continue
        if params is None:
            layers.append(_with_url(lay, without_page_token(url)) if url and without_page_token(url) != url else lay)
            continue
        text = params.pop("code", None)
        run = {"layer": lay["name"], "params": params, "code": None}
        if isinstance(text, str):
            if not include_code:
                runs.append(dict(run, layer=None, code_stripped=True))
                continue
            run["code"] = _code_ref(text, code)
        layers.append(_with_url(lay, f"run:{len(runs)}"))
        runs.append(run)
    if "layers" in ng:
        ng["layers"] = layers
    return ng, runs, code


def _well_formed(text: str) -> str:
    """Half a character (a lone surrogate) -> U+FFFD, as the page's TextEncoder writes it; a pair split in two is one."""
    return text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace")


def _code_ref(text: str, code: dict[str, str], name: str | None = None) -> dict:
    text = _well_formed(text)
    b = text.encode()
    if len(b) > LIMITS["code_bytes"]:
        raise ProjectError(f"Python code of {len(b)} bytes (limit {LIMITS['code_bytes']})")
    sha = hashlib.sha256(b).hexdigest()
    entry = f"code/{name or sha[:16]}.py"
    code[entry] = text
    return {"entry": entry, "sha256": sha, "bytes": len(b)}


def _view_sources(ng: dict) -> list[dict]:
    out: dict[str, dict] = {}
    for lay in ng.get("layers", []) or []:
        if lay.get("type") != "image":
            continue
        txt = json.dumps(lay.get("source", ""))
        ids = [i for m in re.finditer(r"virtual/(?:[0-9a-f]{32}/)?slab/([0-9a-f+-]+)", txt) for i in m.group(1).split("+")]
        ids += re.findall(r"dandiarchive\.s3\.amazonaws\.com/zarr/([0-9a-f-]{36})", txt)
        for i in ids:
            if _UUID.match(i):
                s = out.setdefault(i, {"zarr": i, "url": f"https://dandiarchive.s3.amazonaws.com/zarr/{i}/", "layers": []})
                if lay["name"] not in s["layers"]:
                    s["layers"].append(lay["name"])
    return list(out.values())


def build(*, labels: dict[str, L.LabelDocument | dict] | None = None, neuroglancer: dict | None = None,
          ui: dict | None = None, view: dict | None = None, runs: list[dict] | None = None, code: dict[str, str] | None = None,
          model_runs: list[dict] | None = None, sources: list[dict] | None = None, editor_code: str | None = None,
          created_by: str | None = None, created: str | None = None, app: dict | None = None, title: str | None = None,
          include_code: bool = True, extra: dict | None = None, review: dict | None = None) -> tuple[dict, list[tuple[str, bytes]]]:
    """A project as (manifest, ZIP entries).

    The view comes either from a viewer state, ``neuroglancer`` (model-run layers as ``virtual/seg`` URLs, as the viewer
    holds it) plus ``ui``, which is split the way the viewer does it (tracing layers dropped, runs and code taken out); or,
    already split, from ``view`` ({ui, neuroglancer} of a manifest), ``runs`` (its model runs) and ``code`` (entry ->
    text), e.g. from a project read earlier. ``model_runs`` are more runs recorded without a layer (provenance only, e.g.
    the offline Cellpose run that made pseudo-labels: ``{"params": {...}}`` or a bare parameter object). ``review`` is the
    viewer's review queue with its slab (``allineate.review/1``, :func:`review_errors`)."""
    if review is not None and review_errors(review):
        raise ProjectError(review_errors(review))
    if view is not None:
        ng, ui = copy.deepcopy(view.get("neuroglancer", {})), copy.deepcopy(view.get("ui", {}) if ui is None else ui)
        runs, code = copy.deepcopy(runs or []), dict(code or {})
    else:
        ng, runs, code = _strip_view(neuroglancer or {}, include_code)
    runs += [{"code": None, **copy.deepcopy(r), "layer": None} if isinstance(r.get("params"), dict)
             else {"layer": None, "params": copy.deepcopy(r), "code": None} for r in (model_runs or [])]
    entries: list[tuple[str, bytes]] = []
    refs = []
    for name, doc in (labels or {}).items():
        d = doc.to_dict() if isinstance(doc, L.LabelDocument) else copy.deepcopy(doc)
        errs = _label_doc_errors(d, name, "inline") if _NAME.match(name) else [f"label document name {name!r}: {_NAME_RULE} required"]
        if errs:
            raise ProjectError(errs)
        for sname, s in d["label_sets"].items():
            for an in ("labels", "prov"):
                a = s.get(an)
                if not a:
                    continue
                for k, rec in list(a["data"].items()):
                    f = _chunk_entry(name, sname, an, k)
                    entries.append((f, base64.b64decode(rec["data"])))
                    a["data"][k] = {"file": f, "sha256": rec["sha256"]}
                a["encoding"] = "zlib"
        entries.append((f"labels/{name}/document.json", L.json_text(d).encode()))
        refs.append({"name": name, "entry": f"labels/{name}/document.json"})
    editor = _code_ref(editor_code, code, "editor") if include_code and editor_code and editor_code.strip() else None
    m = {"schema": SCHEMA, "schema_version": SCHEMA_VERSION,
         "created": created or _dt.datetime.now(_dt.UTC).isoformat(timespec="seconds").replace("+00:00", "Z"),
         "created_by": created_by, "app": app if app is not None else {"name": "allineate.project (Python)"},
         **({"title": title} if title else {}),
         "view": {"ui": copy.deepcopy(ui or {}), "neuroglancer": ng},
         "sources": copy.deepcopy(sources) if sources is not None else _view_sources(ng),
         "model_runs": runs, "labels": refs, "editor_code": editor,
         **({"review": copy.deepcopy(review)} if review is not None else {})}
    for k, v in (extra or {}).items():
        m.setdefault(k, copy.deepcopy(v))
    errs = validate_manifest(m)
    if errs:
        raise ProjectError(errs)
    referenced = {r["code"]["entry"] for r in runs if r.get("code")} | ({editor["entry"]} if editor else set())
    missing = sorted(referenced - set(code))
    if missing:
        raise ProjectError(f"code entries without their text: {missing}")
    entries = [(MANIFEST, (L.json_text(m, indent=1) + "\n").encode())] + entries
    entries += [(k, code[k].encode()) for k in sorted(referenced)]
    return m, entries


def _zip(entries: list[tuple[str, bytes]], created: str) -> bytes:
    try:
        t = _dt.datetime.fromisoformat(created)
        t = t.astimezone(_dt.UTC) if t.tzinfo else t
        dt = (min(2107, max(1980, t.year)), t.month, t.day, t.hour, t.minute, t.second)
    except ValueError:
        dt = (1980, 1, 1, 0, 0, 0)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as zf:
        for name, data in entries:
            if not safe_entry_name(name):
                raise ProjectError(f"invalid entry name {name!r}")
            zi = zipfile.ZipInfo(name, dt)
            zi.external_attr = 0o100644 << 16
            zf.writestr(zi, data)
    return buf.getvalue()


def write(path: str | os.PathLike | None = None, **kw) -> bytes:
    """Write a project file (arguments: :func:`build`); returns the bytes, and writes them to ``path`` when given."""
    m, entries = build(**kw)
    data = _zip(entries, m["created"])
    if path is not None:
        with open(path, "wb") as f:
            f.write(data)
    return data


_KNOWN = frozenset({"schema", "schema_version", "created", "created_by", "app", "title", "view", "sources", "model_runs",
                    "labels", "editor_code", "review"})


def write_project(path: str | os.PathLike | None, p: Project, **changes) -> bytes:
    """Write a project read earlier, with ``changes`` (any :func:`build` argument, e.g. ``labels=`` or ``created_by=``).
    Keeps its view, runs, code, sources, author and the top-level keys of a newer minor version this reader does not know;
    ``created`` is the time of this save unless given (``created=p.created`` keeps the original)."""
    m = p.manifest
    kw = {"labels": dict(p.labels), "view": m["view"], "runs": m["model_runs"], "code": p.code, "sources": m["sources"],
          "created_by": m["created_by"], "created": None, "app": m.get("app"), "title": m.get("title"),
          "editor_code": p.code.get((m.get("editor_code") or {}).get("entry", "")), "review": m.get("review"),
          "extra": {k: v for k, v in m.items() if k not in _KNOWN}}
    kw.update(changes)
    return write(path, **kw)


def _migrate(d: dict) -> bytes:
    """A 0.x JSON project (allineate.labels.to_project) -> the bytes of an equivalent 1.0 ZIP."""
    ng = copy.deepcopy(d.get("neuroglancer_state") or {})
    if isinstance(ng.get("layers"), list):
        ng["layers"] = [lay if isinstance(lay, dict) and isinstance(lay.get("name"), str)
                        else {**(lay if isinstance(lay, dict) else {}), "name": f"layer {i + 1}"} for i, lay in enumerate(ng["layers"])]
    known = {"schema", "schema_version", "created", "created_by", "sources", "neuroglancer_state", "model_runs", "labels"}
    created = d.get("created") if isinstance(d.get("created"), str) and _DATE.match(d["created"]) else None
    old_sources = [s for s in d.get("sources") or [] if isinstance(s, dict) and any(isinstance(s.get(k), str) for k in ("zarr", "url", "asset"))]
    m, entries = build(labels={"labels": d["labels"]} if isinstance(d.get("labels"), dict) else None, neuroglancer=ng, ui={},
                       model_runs=[{"params": r} if isinstance(r, dict) else {"params": {"value": r}} for r in d.get("model_runs") or []],
                       sources=_view_sources(ng) + old_sources,
                       created_by=d.get("created_by") if isinstance(d.get("created_by"), str) else None, created=created,
                       app=None, extra={k: v for k, v in d.items() if k not in known})
    return _zip(entries, m["created"])


def _printable(text: str) -> str:
    """Half a character (a lone surrogate) from the file, printed as its escape."""
    return text.encode("utf-8", "backslashreplace").decode()


def main(argv: list[str] | None = None) -> int:
    """``python -m allineate.project info FILE``: what a project file holds (validated; nothing is run)."""
    argv = sys.argv[1:] if argv is None else argv
    if len(argv) != 2 or argv[0] != "info":
        print("usage: python -m allineate.project info FILE", file=sys.stderr)
        return 2
    try:
        p = read(argv[1])
    except ProjectError as e:
        print(_printable(f"invalid project file: {e}"), file=sys.stderr)
        return 1
    print(_printable("\n".join(p.summary())))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

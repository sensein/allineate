"""Annotation merge: per-author layers, semantic voxel vote, object matching, merged documents (issue #25, step M1).

Design: ``docs/design/ANNOTATION-MERGE.md`` (sections 2-4 and 8). Offline Python only; the browser preview (step M3)
must reproduce the same rules.

* :func:`common_grid` and :func:`resample_document` put every author's labels on one grid (3.1): the finest level among
  the inputs, coarser labels upsampled by nearest neighbor, over the union of the inputs' extents.
* :func:`vote` is the per-voxel rule of 3.2. Unlabeled (and erased) voxels abstain, ``ignore`` vetoes by default,
  fewer than ``min_votes`` authors is no quorum, a value wins with more than ``threshold`` of the votes, and a tie or a
  missing majority goes to the conflict mask. :func:`implied_tasks` and :func:`derive_labels` give the coarser tasks
  (3.3).
* :func:`coverage_mask` and :func:`author_coverage` say where an author looked (4.1). :func:`objects_from_document`
  turns instances and annotations into :class:`MergeObject` items; :func:`cluster_objects` matches them (4.2): optimal
  one-to-one assignment (:func:`match_two`, Hungarian) for two authors, clusters that never hold two objects of one
  author for more.
* :func:`merge_documents` builds the merged document (8.2) with the label sets ``<task>__<author>`` and
  ``<task>__candidate`` (whole names at most :data:`allineate.labels.SET_NAME_MAX` characters); :func:`accept` adds the
  accepted ``<task>`` set from a reviewer's decisions (7.2), atomically. Display names go to ``params.identity``
  (:data:`IDENTITY`), the one field a save without names removes.
* :func:`gold_problems` and :func:`gold_labels` are the gold gate (9.7, M6): manifest entry and content hash, an
  independent listed reviewer, a signed acceptance. Signature verification (M5) is not implemented, so the gate
  refuses every document until a verifier exists; local review uses the accepted set without it.
* :func:`crop_to_view` copies a document onto a snapshot-bank view's grid (9.1).
* The label-document conventions it reads and writes (coverage regions, ``<task>__<role>`` set names, ``params.status``
  and ``params.identity``) are those of label schema 1.3.0 (``docs/labels/SCHEMA.md``). Inputs are of label schema
  1.4.0 or later: :meth:`allineate.labels.LabelDocument.from_dict` refuses an older document.

Every default (``ignore`` veto, strict majority, two votes minimum, IoU 0.5, point radius) is a field of
:class:`MergeParams`, because the annotation lead has not confirmed them yet (design section 11). The values used are
recorded in the provenance ``params`` of every candidate.

Pseudo-labels and program outputs (weak sources) never vote, never count as coverage and never match: they stay in the
author sets and nothing else.

Choices where the design is silent, to confirm with the annotation lead together with the defaults:

* the ``ignore`` veto applies before the quorum, so one ``ignore`` alone makes the candidate ``ignore``;
* hierarchy derivation turns ``background`` and ``unknown`` into abstentions (they say nothing about the coarse class)
  and keeps ``ignore``. A coarse task with inputs of its own is voted on, not derived; otherwise it is derived from the
  nearest finer task with inputs;
* two-author matching maximizes the number of matched pairs first, then their total similarity;
* an object always lies in its own author's coverage. Two objects are compared only when each lies in the other
  author's coverage, and a cluster grows only while every member lies in the coverage of every author in it;
* a coverage region without a task counts for no task;
* the polyline distance uses the largest voxel size of the grid;
* at acceptance, conflicts without a decision stay unlabeled (``require_decided=True`` refuses them instead).

Grid convention: voxel ``i`` of a :class:`~allineate.labels.VolumeRef` covers ``[origin_um + i * voxel_size_um,
origin_um + (i + 1) * voxel_size_um)``, as in the evaluation harness. A point belongs to the voxel that contains it.
The page writes the center of the first voxel as ``origin_um``, so two of its files at different levels of one volume have
different origins although both begin at the same corner: :func:`_same_corner` finds that, and such grids are laid on each
other by that corner.
"""
from __future__ import annotations

import collections
import copy
import dataclasses
import datetime as _dt
import hashlib
import math
import re
import warnings
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from fractions import Fraction
from itertools import pairwise

import numpy as np
from scipy.optimize import linear_sum_assignment

from allineate.labels import (
    _TALK,
    ACCEPTED,
    ANONYMOUS,
    BACKGROUND,
    CLASS_BY_ID,
    CLASS_BY_NAME,
    COMMENT_LIMITS,
    IGNORE,
    MERGE_SET_SEP,
    SET_NAME_MAX,
    TASKS,
    UNKNOWN,
    Annotation,
    LabelDocument,
    LabelSet,
    SchemaError,
    SparseLabelArray,
    VolumeRef,
    _norm_region,
    ancestors,
    annotation_mask,
    canonical_json,
    class_id,
    evaluation_labels,
    is_accepted_consensus,
    is_outline_only,
    is_record,
    is_tilted,
    join_copies,
    join_numbers,
    join_records,
    join_same_shapes,
    on_tilted,
    polygon_points,
    polygon_rings,
    shape_id,
    shape_key,
    tilted_reach,
    validate,
    validate_deep,
)

SEP = MERGE_SET_SEP  # label set names: <task>__<author>, <task>__candidate; the accepted set is <task>
CANDIDATE = "candidate"
RULE = "majority"
SEMANTIC_TASKS = ("layers", "regions", "tissue")  # fine to coarse
OBJECT_KINDS = ("mask", "box", "point", "polyline")
DEFAULT_CHUNKS = (32, 128, 128)
REVIEW_TOOL = "allineate.review"
# Provenance params key that holds names (issue #129): {"display_name": the author's self-asserted display name,
# "annotator": the input record's own annotator when it differs from the author id}. Names live only here, so a save
# without names (the project file, docs/project/SCHEMA.md "Names") removes them by deleting this one key; the source
# record's notes and other params are copied as they are.
IDENTITY = "identity"
ACCEPT_PARAM = "accept"  # params.accept of an acceptance record: the hash of the signed review.accept op (design 7.2)
# Typical diameters for the default point radius (design 4.2: 0.5 x the diameter; nucleus 10 um, so 5 um). Classes not
# listed here need an explicit MergeParams.point_radius_um.
TYPICAL_DIAMETER_UM = {"nucleus_soma": 10.0}

# Per-voxel vote status (MergeResult.status arrays)
STATUS_NONE = 0  # nobody voted
STATUS_AGREED = 1  # quorum and majority: the candidate holds the winner
STATUS_CONFLICT = 2  # quorum without majority (tie or split): candidate 0, a person decides
STATUS_BELOW_QUORUM = 3  # fewer than min_votes authors: candidate 0, single-annotator coverage
STATUS_VETO = 4  # ignore veto: candidate ignore

# Cluster status
CANDIDATE_STATUS = "candidate"  # enters the candidate set
SINGLE = "single_coverage"  # fewer than two authors looked there: not a disagreement, never a miss
REVIEW_QUORUM = "review_below_quorum"  # inside shared coverage, too few authors: possible miss or false positive
REVIEW_CLASS = "review_class_tie"  # quorum met, members disagree on the class
REVIEW_GEOMETRY = "review_geometry"  # quorum met, no automatic geometry (polylines): the reviewer picks a member

_NAME_RE = re.compile(r"^[A-Za-z0-9_-]+$")
_TOL = 1e-9


class MergeError(ValueError):
    """Raised when inputs cannot be merged (different assets, invalid parameters, unknown authors or decisions)."""


def _today() -> str:
    return _dt.datetime.now(_dt.UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


# --------------------------------------------------------------------------------------------- parameters


@dataclass
class MergeParams:
    """Rules and thresholds of a merge. Every default is a proposal awaiting the annotation lead (design section 11).

    Semantic vote (3.2): ``min_votes`` (quorum, in authors), ``threshold`` (a value wins with *more than* this fraction
    of the non-abstaining votes; 0.5 is a strict majority; must be in [0.5, 1)), ``ignore_policy`` (``"veto"``: any
    ``ignore`` makes the voxel ``ignore``; ``"vote"``: ``ignore`` is a class like the others), ``weights`` (author ->
    vote weight; off by default, for experiments), ``derive_hierarchy`` (derive coarser tasks, 3.3).

    Objects (4.2): ``iou_threshold`` (masks and boxes), ``point_radius_um`` (points match within this distance; None:
    ``point_radius_factor`` x :data:`TYPICAL_DIAMETER_UM` of the class), ``polyline_threshold`` (symmetric coverage)
    with the distance ``max(polyline_distance_voxels x the largest voxel size, the annotated radii)``,
    ``object_min_votes`` (None: at least 2 and a strict majority of the authors whose coverage includes the cluster),
    ``coverage_min_fraction`` (an object is inside an author's coverage when at least this fraction of it is).
    """

    min_votes: int = 2
    threshold: float | Fraction = 0.5
    ignore_policy: str = "veto"
    weights: Mapping[str, float] | None = None
    derive_hierarchy: bool = True
    iou_threshold: float = 0.5
    point_radius_um: float | None = None
    point_radius_factor: float = 0.5
    polyline_threshold: float = 0.5
    polyline_distance_voxels: float = 2.0
    object_min_votes: int | None = None
    coverage_min_fraction: float = 0.5

    def __post_init__(self):
        _check_vote_params(self.min_votes, self.threshold, self.ignore_policy)
        if self.weights is not None:
            for a, w in self.weights.items():
                if not (isinstance(w, (int, float)) and math.isfinite(w) and w > 0):
                    raise MergeError(f"weights[{a!r}]: positive number required")
        if not 0.0 < self.iou_threshold <= 1.0:
            raise MergeError("iou_threshold: number in (0, 1] required")
        if not 0.0 < self.polyline_threshold <= 1.0:
            raise MergeError("polyline_threshold: number in (0, 1] required")
        if self.point_radius_um is not None and not self.point_radius_um > 0:
            raise MergeError("point_radius_um: positive number required")
        if not self.point_radius_factor > 0 or not self.polyline_distance_voxels > 0:
            raise MergeError("point_radius_factor and polyline_distance_voxels: positive numbers required")
        omv = self.object_min_votes
        if omv is not None and (not isinstance(omv, int) or isinstance(omv, bool) or omv < 1):
            raise MergeError("object_min_votes: positive integer or None required")
        if not 0.0 < self.coverage_min_fraction <= 1.0:
            raise MergeError("coverage_min_fraction: number in (0, 1] required")

    def vote_kwargs(self, authors: Sequence[str]) -> dict:
        w = None if self.weights is None else [float(self.weights.get(a, 1.0)) for a in authors]
        return {"min_votes": self.min_votes, "threshold": self.threshold, "ignore_policy": self.ignore_policy,
                "weights": w}

    def vote_record(self) -> dict:
        """The vote parameters as recorded in a candidate's provenance ``params``."""
        d = {"rule": RULE, "threshold": float(self.threshold), "min_votes": self.min_votes,
             "ignore_policy": self.ignore_policy}
        if self.weights is not None:
            d["weights"] = {k: float(v) for k, v in sorted(self.weights.items())}
        return d

    def to_dict(self) -> dict:
        d = self.vote_record()
        d.update(derive_hierarchy=self.derive_hierarchy, iou_threshold=self.iou_threshold,
                 point_radius_um=self.point_radius_um, point_radius_factor=self.point_radius_factor,
                 polyline_threshold=self.polyline_threshold, polyline_distance_voxels=self.polyline_distance_voxels,
                 object_min_votes=self.object_min_votes, coverage_min_fraction=self.coverage_min_fraction)
        return d


def _check_vote_params(min_votes, threshold, ignore_policy) -> Fraction:
    if not isinstance(min_votes, (int, np.integer)) or isinstance(min_votes, bool) or min_votes < 1:
        raise MergeError("min_votes: positive integer required")
    if ignore_policy not in ("veto", "vote"):
        raise MergeError("ignore_policy: 'veto' or 'vote' required")
    f = _fraction(threshold)
    if not Fraction(1, 2) <= f < 1:
        raise MergeError("threshold: number in [0.5, 1) required (a value must win more than this share of the votes)")
    return f


def _fraction(x) -> Fraction:
    if isinstance(x, Fraction):
        return x
    if not isinstance(x, (int, float, np.floating, np.integer)) or isinstance(x, bool) or not math.isfinite(x):
        raise MergeError("threshold: number required")
    return Fraction(float(x)).limit_denominator(1_000_000)


# --------------------------------------------------------------------------------------------- label set names


def author_set_name(task: str, author: str) -> str:
    """``<task>__<author>``. The whole name must fit :data:`allineate.labels.SET_NAME_MAX` (64 characters, the limit of the
    label schema and of both project readers, issue #130), so an author id of task ``t`` has at most
    ``64 - len(t) - 2`` characters (55 for ``regions``)."""
    name = f"{task}{SEP}{author}"
    if len(name) > SET_NAME_MAX:
        raise MergeError(f"an author id of {len(author)} characters makes the label set name {task}{SEP}<author> "
                         f"{len(name)} characters long; label set names have at most {SET_NAME_MAX} (label schema and "
                         f"project files), so author ids of task {task} have at most "
                         f"{SET_NAME_MAX - len(task) - len(SEP)} characters")
    return name


def candidate_set_name(task: str) -> str:
    return f"{task}{SEP}{CANDIDATE}"


def parse_set_name(name: str) -> tuple[str, str | None]:
    """``"regions__a1"`` -> ``("regions", "a1")``; ``"regions__candidate"`` -> ``("regions", "candidate")``;
    ``"regions"`` -> ``("regions", None)`` (the accepted set, or a plain set outside a merge)."""
    task, sep, rest = name.partition(SEP)
    return (task, rest) if sep else (name, None)


def check_author_id(author: str) -> str:
    """Author ids become part of label set names: letters, digits, ``_`` and ``-``; not ``candidate``."""
    if not isinstance(author, str) or not _NAME_RE.match(author):
        raise MergeError(f"author id {author!r}: letters, digits, '_' and '-' only")
    if author == CANDIDATE:
        raise MergeError(f"author id {CANDIDATE!r} is reserved for the candidate set")
    return author


# --------------------------------------------------------------------------------------------- common grid (3.1)


def _vol_arrays(v: VolumeRef) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    return (np.asarray(v.origin_um, float), np.asarray(v.voxel_size_um, float), np.asarray(v.shape, int))


def _check_same_asset(vols: Iterable[VolumeRef]) -> None:
    vols = list(vols)
    for attr in ("dandiset", "asset"):
        named = {getattr(v, attr) for v in vols if getattr(v, attr) is not None}
        if len(named) > 1:
            raise MergeError(f"labels on different {attr}s cannot be merged: {sorted(named)}")
    if len({frozenset(v.pixel_axes) for v in vols}) > 1:   # um on one side, pixels on the other
        raise MergeError("labels with and without a pixel size cannot be merged: open the image with its pixel size, load each "
                         "file there and export it again")
    if len({v.places or "stated" for v in vols}) > 1 or any(v.places == "mixed" for v in vols[1:]):
        raise MergeError("the strips of the slab lay at different places when these labels were made (volume.places): convert "
                         "one side first (allineate.places)")


def same_grid(a: VolumeRef, b: VolumeRef) -> bool:
    oa, va, sa = _vol_arrays(a)
    ob, vb, sb = _vol_arrays(b)
    return bool(np.array_equal(sa, sb) and np.allclose(va, vb, rtol=0, atol=_TOL)
                and np.allclose(oa, ob, rtol=0, atol=_TOL))


def _same_corner(a: VolumeRef, b: VolumeRef) -> bool:
    """Whether ``a`` and ``b`` are two levels of one volume, with the center of the first voxel as ``origin_um``, as the
    page writes it (packages/app/site/trace-ui.js, ``volumeDict``): their origins differ by half the difference of their voxel sizes."""
    oa, va, _ = _vol_arrays(a)
    ob, vb, _ = _vol_arrays(b)
    return bool(not np.allclose(va, vb, rtol=0, atol=_TOL) and np.allclose(oa - va / 2, ob - vb / 2, rtol=0, atol=1e-6))


def _orientation(vols: Sequence[VolumeRef], origin: np.ndarray, vs: np.ndarray, planes: int) -> tuple[int, ...]:
    """The orientation of each plane of the merged grid, from the inputs that state one; empty if none does."""
    out = [1] * planes
    for v in vols:
        for i, o in enumerate(v.orientation):
            z = int(round((v.origin_um[0] + i * v.voxel_size_um[0] - origin[0]) / vs[0]))
            if 0 <= z < planes:
                out[z] = o
    return tuple(out) if any(v.orientation for v in vols) else ()


def common_grid(volumes: Sequence[VolumeRef]) -> VolumeRef:
    """The grid a merge works on: the finest voxel size among the inputs (ties: the lowest level, then the first
    input), anchored on that input's origin, covering the union of the inputs' extents.

    A coarser level of the same volume often ends a little later, because sizes are rounded up to whole voxels. In a slab
    that happens twice: each strip is rounded up, and then the slab, as its strips do not begin at whole voxels of the
    coarser level (packages/app/site/zarr.js, ``Slab``). Each time it is less than one voxel. So an end that is less than two coarse
    voxels later does not make the grid larger, and the merged grid is a level that the page opens.

    All inputs must refer to the same asset (a ``None`` asset is accepted as "same"). Equal grids give that grid."""
    vols = list(volumes)
    if not vols:
        raise MergeError("common_grid: no volumes")
    _check_same_asset(vols)
    fine = min(vols, key=lambda v: (float(np.prod(v.voxel_size_um)), v.level))
    org, vs, shp = _vol_arrays(fine)
    begins, ends, end = [], [], org + vs * shp
    for v in vols:
        o, s, n = _vol_arrays(v)
        if _same_corner(v, fine):
            o = org
        e = o + s * n
        if np.allclose(o, org, rtol=0, atol=_TOL):               # another level of the same volume: rounded up, not larger
            e = np.where((e > end) & (e - end < 2 * s - 1e-6) & (s > vs + _TOL), end, e)
        begins.append(o)
        ends.append(e)
    lo, hi = np.min(begins, axis=0), np.max(ends, axis=0)
    start = np.floor((lo - org) / vs + _TOL).astype(int)
    stop = np.ceil((hi - org) / vs - _TOL).astype(int)
    origin = org + start * vs
    snaps = {v.snapshot_id for v in vols}
    held = {v.content for v in vols}
    named = [v for v in vols if v.asset is not None]
    ref = named[0] if named else fine
    return VolumeRef(shape=tuple(int(s) for s in stop - start), voxel_size_um=tuple(float(x) for x in vs),
                     origin_um=tuple(float(x) for x in origin), dandiset=ref.dandiset, asset=ref.asset,
                     level=fine.level, axes="zyx", snapshot_id=snaps.pop() if len(snaps) == 1 else None,
                     orientation=_orientation(vols, origin, vs, int((stop - start)[0])), pixel_axes=fine.pixel_axes,
                     places=fine.places, content=held.pop() if len(held) == 1 else None)


def _axis_index(src: VolumeRef, dst: VolumeRef, axis: int) -> np.ndarray:
    """For each voxel of ``dst`` along ``axis``: the index of the ``src`` voxel containing its center, or -1."""
    so, sv, ss = _vol_arrays(src)
    do, dv, ds = _vol_arrays(dst)
    if _same_corner(src, dst):
        so = do
    centers = do[axis] + (np.arange(ds[axis]) + 0.5) * dv[axis]
    idx = np.floor((centers - so[axis]) / sv[axis] + _TOL).astype(np.int64)  # boundaries: the upper voxel, always
    idx[(idx < 0) | (idx >= ss[axis])] = -1
    return idx


def resample_array(arr: SparseLabelArray, src: VolumeRef, dst: VolumeRef, chunks=None) -> SparseLabelArray:
    """Nearest-neighbor resampling of a sparse array from grid ``src`` to grid ``dst``: each ``dst`` voxel takes the
    ``src`` voxel that contains its center (0 outside ``src``). Only stored chunks are visited."""
    chunks = tuple(chunks or arr.chunks)
    if same_grid(src, dst) and chunks == arr.chunks:
        return arr.copy()
    out = SparseLabelArray(dst.shape, chunks, arr.dtype)
    maps = [_axis_index(src, dst, a) for a in range(3)]
    for key, ch in arr.data.items():
        cs = arr.chunk_slices(key)
        region, sel = [], []
        for a in range(3):
            hits = np.flatnonzero((maps[a] >= cs[a].start) & (maps[a] < cs[a].stop))
            if hits.size == 0:
                break
            region.append(slice(int(hits[0]), int(hits[-1]) + 1))
            sel.append(maps[a][hits] - cs[a].start)
        else:
            block = ch[np.ix_(*sel)]
            if block.any():
                out.set(tuple(region), block, mask=block != 0)
    return out


def resample_document(doc: LabelDocument, grid: VolumeRef, *, chunks=None, doc_id: str | None = None) -> LabelDocument:
    """A copy of ``doc`` on ``grid`` (label sets resampled by nearest neighbor; provenance, instance tables and
    annotations unchanged, since annotations are in micrometers)."""
    _check_same_asset([doc.volume, grid])
    out = LabelDocument(grid, doc_id=doc_id or doc.doc_id)
    out.provenance = {k: copy.deepcopy(v) for k, v in doc.provenance.items()}
    for name, ls in doc.label_sets.items():
        labels = resample_array(ls.labels, doc.volume, grid, chunks)
        prov = None if ls.prov is None else resample_array(ls.prov, doc.volume, grid, chunks)
        out.label_sets[name] = LabelSet(name, ls.task, ls.kind, labels, prov, copy.deepcopy(ls.instances))
    out.annotations = {k: copy.deepcopy(v) for k, v in doc.annotations.items()}
    out.records = copy.deepcopy(doc.records)
    out.numbers = dict(doc.numbers)
    out.extra = copy.deepcopy(doc.extra)
    return out


# --------------------------------------------------------------------------------------------- semantic vote (3.2)


@dataclass
class VoteResult:
    """Output of :func:`vote`: candidate classes (uint8), votes for the leading value (uint16, float32 with weights),
    non-abstaining authors per voxel (uint16), per-voxel status (``STATUS_*``) and counts."""

    candidate: np.ndarray
    winner_votes: np.ndarray
    total_votes: np.ndarray
    status: np.ndarray
    stats: dict

    @property
    def conflict(self) -> np.ndarray:
        return self.status == STATUS_CONFLICT

    @property
    def below_quorum(self) -> np.ndarray:
        return self.status == STATUS_BELOW_QUORUM

    @property
    def vetoed(self) -> np.ndarray:
        return self.status == STATUS_VETO


def _class_name(c: int) -> str:
    return CLASS_BY_ID[c].name if c else "unlabeled"


def _allowed_ids(task: str) -> set[int]:
    return {CLASS_BY_NAME[n].id for n in TASKS[task][1]}


def _foreground_ids(task: str) -> set[int]:
    return _allowed_ids(task) - {BACKGROUND, UNKNOWN, IGNORE}


def vote(votes: Sequence[np.ndarray], *, task: str | None = None, min_votes: int = 2, threshold=0.5,
         ignore_policy: str = "veto", weights: Sequence[float] | None = None) -> VoteResult:
    """Per-voxel consensus of N authors' class arrays (design 3.2). Each array holds 0 (no vote), a class of the task,
    ``unknown`` (254) or ``ignore`` (255).

    1. 0 abstains. An erase leaves 0, so erasing is never a vote for ``background``.
    2. ``ignore_policy="veto"``: any ``ignore`` makes the voxel ``ignore``, whatever the other votes and the quorum.
       ``"vote"``: ``ignore`` is counted like a class.
    3. Fewer than ``min_votes`` non-abstaining authors: candidate 0, status ``STATUS_BELOW_QUORUM``.
    4. A value (a class, ``unknown``, or ``ignore`` under ``"vote"``) with more than ``threshold`` of the votes wins.
    5. Otherwise (a tie, or no value above the threshold): candidate 0, status ``STATUS_CONFLICT``. No tie-break.

    ``weights`` (one per array) weight the majority; the quorum still counts authors."""
    arrs = [np.asarray(v) for v in votes]
    if not arrs:
        raise MergeError("vote: no inputs")
    shape = arrs[0].shape
    for a in arrs:
        if a.shape != shape:
            raise MergeError(f"vote: arrays of different shapes {shape} and {a.shape}")
        if a.dtype.kind not in "ui" or (a.size and (a.min() < 0 or a.max() > 255)):
            raise MergeError("vote: class id arrays (integers 0..255) required")
    f = _check_vote_params(min_votes, threshold, ignore_policy)
    stack = np.stack(arrs).astype(np.uint8)
    present = set(np.unique(stack).tolist()) - {0}
    if task is not None:
        bad = present - _allowed_ids(task)
        if bad:
            raise MergeError(f"vote: classes {sorted(_class_name(c) for c in bad)} not allowed in task {task}")
    w = None
    if weights is not None:
        w = np.asarray(weights, float)
        if w.shape != (len(arrs),) or not np.all(np.isfinite(w)) or np.any(w <= 0):
            raise MergeError("vote: one positive weight per input required")
    voting = stack != 0
    total = voting.sum(0)
    veto = ignore_policy == "veto"
    vetoed = (stack == IGNORE).any(0) if veto else np.zeros(shape, bool)
    best_val = np.zeros(shape, np.uint8)
    best_cnt = np.zeros(shape, float if w is not None else np.int64)
    per_class = {}
    for v in sorted(present):
        hit = stack == v
        per_class[_class_name(v)] = {"votes": int(hit.sum()), "won": 0}
        if veto and v == IGNORE:
            continue
        cnt = hit.sum(0) if w is None else np.tensordot(w, hit, axes=1)
        better = cnt > best_cnt  # values are visited in id order and only a strict improvement replaces
        best_val[better] = v
        best_cnt = np.where(better, cnt, best_cnt)
    if w is None:
        win = best_cnt * f.denominator > f.numerator * total
    else:
        wtot = np.tensordot(w, voting, axes=1)
        win = best_cnt - float(f) * wtot > _TOL * np.maximum(wtot, 1.0)
    quorum = total >= min_votes
    agreed = ~vetoed & quorum & win
    conflict = ~vetoed & quorum & ~win & (total > 0)
    below = ~vetoed & (total > 0) & ~quorum
    candidate = np.where(vetoed, IGNORE, np.where(agreed, best_val, 0)).astype(np.uint8)
    ign = (stack == IGNORE).sum(0) if w is None else np.tensordot(w, stack == IGNORE, axes=1)
    top = np.where(vetoed, ign, best_cnt)
    status = np.zeros(shape, np.uint8)
    status[agreed] = STATUS_AGREED
    status[conflict] = STATUS_CONFLICT
    status[below] = STATUS_BELOW_QUORUM
    status[vetoed] = STATUS_VETO
    for c, n in zip(*np.unique(candidate[candidate > 0], return_counts=True)):
        per_class[_class_name(int(c))]["won"] = int(n)
    stats = {"voxels_voted": int((total > 0).sum()), "agreed": int(agreed.sum()), "conflict": int(conflict.sum()),
             "below_quorum": int(below.sum()), "vetoed": int(vetoed.sum()), "per_class": per_class}
    return VoteResult(candidate=candidate, winner_votes=top.astype(np.float32 if w is not None else np.uint16),
                      total_votes=total.astype(np.uint16), status=status, stats=stats)


def _add_stats(acc: dict, s: dict) -> dict:
    for k, v in s.items():
        if isinstance(v, dict):
            _add_stats(acc.setdefault(k, {}), v)
        else:
            acc[k] = acc.get(k, 0) + v
    return acc


# --------------------------------------------------------------------------------------------- hierarchy (3.3)


def derivation_lut(from_task: str, to_task: str) -> np.ndarray:
    """Lookup table (256 entries) from the classes of ``from_task`` to those of a coarser ``to_task``.

    A foreground class maps to itself or its nearest ancestor in ``to_task`` (``layer_3`` -> ``cortex`` -> ``tissue``).
    ``ignore`` stays ``ignore`` (an unusable region is unusable for every task). ``background`` and ``unknown`` map to 0
    (abstain): "none of the layers here" or "could not decide the layer" does not say what the coarse class is.
    Raises :class:`MergeError` if some foreground class has no class in ``to_task``."""
    if TASKS[from_task][0] != "semantic" or TASKS[to_task][0] != "semantic":
        raise MergeError("hierarchy derivation is defined for semantic tasks only")
    to_fg = _foreground_ids(to_task)
    lut = np.zeros(256, np.uint8)
    for c in sorted(_allowed_ids(from_task)):
        if c == IGNORE:
            lut[c] = IGNORE
        elif c in (BACKGROUND, UNKNOWN):
            lut[c] = 0
        else:
            chain = [CLASS_BY_ID[c].name, *ancestors(c)]
            target = next((CLASS_BY_NAME[n].id for n in chain if CLASS_BY_NAME[n].id in to_fg), None)
            if target is None:
                raise MergeError(f"task {from_task} does not imply task {to_task}: "
                                 f"{CLASS_BY_ID[c].name} has no class there")
            lut[c] = target
    return lut


def implied_tasks(task: str) -> list[str]:
    """Coarser semantic tasks that ``task`` implies, fine to coarse (``layers`` -> ``["regions", "tissue"]``)."""
    if TASKS.get(task, ("instance",))[0] != "semantic":
        return []
    out = []
    for t in SEMANTIC_TASKS:
        if t == task:
            continue
        try:
            derivation_lut(task, t)
        except MergeError:
            continue
        out.append(t)
    return out


def derive_labels(labels: np.ndarray, from_task: str, to_task: str) -> np.ndarray:
    """One author's ``from_task`` classes as votes for ``to_task`` (see :func:`derivation_lut`)."""
    return derivation_lut(from_task, to_task)[np.asarray(labels, np.uint8)]


# --------------------------------------------------------------------------------------------- coverage (4.1)


def annotation_task(a: Annotation, doc: LabelDocument) -> str | None:
    """The task an annotation belongs to: its label set's task, else ``properties.task``, else None."""
    if a.label_set is not None and a.label_set in doc.label_sets:
        return doc.label_sets[a.label_set].task
    t = a.properties.get("task")
    return t if t in TASKS else None


def is_coverage_annotation(a: Annotation, doc: LabelDocument, task: str | None = None) -> bool:
    """True for the 1.3.0 coverage convention: a ``box`` or ``polygon`` of class ``background`` with
    ``properties.complete = true`` means "every object of this task inside is annotated". Its task comes from
    :func:`annotation_task`; a coverage box without a task counts for no task. ``task=None``: any task. An erase outline
    (``mode = "subtract"``) and a polygon that is not filled (``fill = false``) are never coverage regions."""
    if a.type not in ("box", "polygon") or a.cls != BACKGROUND or a.properties.get("complete") is not True:
        return False
    if a.properties.get("mode") == "subtract" or is_outline_only(a):
        return False                                              # an erase outline, or an outline alone, which has no inside
    t = annotation_task(a, doc)
    return t is not None and (task is None or t == task)


def _weak_ids(doc: LabelDocument) -> set[int]:
    return {pid for pid, p in doc.provenance.items() if p.is_weak}


def coverage_mask(doc: LabelDocument, task: str, *, set_names: Iterable[str] | None = None) -> np.ndarray:
    """Where an author looked, for ``task``, as a boolean voxel mask on the document grid: every labeled voxel of the
    task's label sets (``background``, ``unknown`` and ``ignore`` included; instance sets store those as instances),
    plus the inside of coverage annotations (:func:`is_coverage_annotation`). Weak-source labels do not count."""
    names = None if set_names is None else set(set_names)
    weak = _weak_ids(doc)
    out = np.zeros(doc.volume.shape, bool)
    for name, ls in doc.label_sets.items():
        if ls.task != task or (names is not None and name not in names):
            continue
        weak_inst = {iid for iid, r in ls.instances.items() if r["prov"] in weak}
        for key, ch in ls.labels.data.items():
            m = ch != 0
            if ls.kind == "semantic" and weak:
                pr = ls.prov.data.get(key)
                if pr is not None:
                    m &= ~np.isin(pr, list(weak))
            elif weak_inst:
                m &= ~np.isin(ch, list(weak_inst))
            out[ls.labels.chunk_slices(key)] |= m
    for a in doc.annotations.values():
        if a.prov not in weak and is_coverage_annotation(a, doc, task):
            m, region = annotation_mask(a, doc.volume)
            if m is not None:
                out[region] |= m
    return out


@dataclass(eq=False)
class Coverage:
    """Where one author looked for one task: the voxel ``mask`` of :func:`coverage_mask` and the coverage ``regions``
    (annotations) themselves. Points and polyline samples are also tested against the regions in micrometers, so a point
    on a coverage polygon's plane, or in a box thinner than a voxel, is inside whatever voxel convention it falls on."""

    mask: np.ndarray
    regions: list[Annotation] = field(default_factory=list)

    def any(self) -> bool:
        return bool(self.regions) or bool(self.mask.any())


def author_coverage(doc: LabelDocument, task: str, *, set_names: Iterable[str] | None = None) -> Coverage:
    """:class:`Coverage` of one author's document for ``task`` (weak-source labels and regions do not count)."""
    weak = _weak_ids(doc)
    regions = [a for _, a in sorted(doc.annotations.items())
               if a.prov not in weak and is_coverage_annotation(a, doc, task)]
    return Coverage(coverage_mask(doc, task, set_names=set_names), regions)


def _in_region_um(p: np.ndarray, a: Annotation, vol: VolumeRef) -> np.ndarray:
    """Which points (rows of ``p``, micrometers) lie in a coverage box (closed) or on a coverage polygon (within half a
    voxel of its plane, even-odd rule in the plane)."""
    g = a.geometry
    if a.type == "box":
        lo, hi = np.asarray(g["min_um"], float), np.asarray(g["max_um"], float)
        return np.all((p >= lo - _TOL) & (p <= hi + _TOL), axis=1)
    if is_tilted(g["plane"]):
        return on_tilted(p, g, tilted_reach(g["plane"], vol.voxel_size_um) + _TOL)
    ax = "zyx".index(g["plane"]["axis"])
    others = [i for i in range(3) if i != ax]
    near = np.abs(p[:, ax] - g["plane"]["position_um"]) <= vol.voxel_size_um[ax] / 2.0 + _TOL
    x, y = p[:, others[0]], p[:, others[1]]
    inside = np.zeros(len(p), bool)
    for v in polygon_rings(g):
        for (x0, y0), (x1, y1) in zip(v, np.roll(v, -1, axis=0)):
            if y0 == y1:
                continue
            crosses = (y >= min(y0, y1)) & (y < max(y0, y1))
            inside ^= crosses & (x < x0 + (y - y0) * (x1 - x0) / (y1 - y0))
    return near & inside


# --------------------------------------------------------------------------------------------- objects (4.2)


@dataclass(eq=False)
class MergeObject:
    """One object of one author, on the merge grid. ``kind``: ``mask`` (``voxels``: sorted flat voxel indices),
    ``box`` (``box_um``: [min, max] rows), ``point`` (``point_um``) or ``polyline`` (``points_um``, ``radius_um``)."""

    author: str
    id: str
    kind: str
    cls: int
    prov: int = 0
    voxels: np.ndarray | None = None
    box_um: np.ndarray | None = None
    point_um: np.ndarray | None = None
    points_um: np.ndarray | None = None
    radius_um: float | None = None

    @property
    def key(self) -> tuple[str, str]:
        return (self.author, self.id)


def _flat_voxels(mask: np.ndarray, region, shape) -> np.ndarray:
    idx = np.nonzero(mask)
    full = tuple(i + r.start for i, r in zip(idx, region))
    return np.sort(np.ravel_multi_index(full, shape).astype(np.int64))


def objects_from_document(doc: LabelDocument, task: str, author: str, *, set_names: Iterable[str] | None = None,
                          include_weak: bool = False) -> list[MergeObject]:
    """The objects of ``task`` in one author's document: foreground instances of the task's instance sets (masks) and
    annotations of a foreground class (polygons as masks, boxes, points, polylines). Erase outlines, coverage boxes,
    and polygons linked to an instance (the instance carries the mask) are skipped; so are weak-source objects unless
    ``include_weak``. Ids: ``<set>#<instance id>`` for instances, the annotation id otherwise."""
    fg = _foreground_ids(task)
    names = None if set_names is None else set(set_names)
    weak = set() if include_weak else _weak_ids(doc)
    shape = doc.volume.shape
    out: list[MergeObject] = []
    for name in sorted(doc.label_sets):
        ls = doc.label_sets[name]
        if ls.task != task or ls.kind != "instance" or (names is not None and name not in names):
            continue
        flat = ls.labels.get().ravel()
        nz = np.flatnonzero(flat)
        ids = flat[nz]
        order = np.argsort(ids, kind="stable")
        ids, nz = ids[order], nz[order]
        uniq, starts = np.unique(ids, return_index=True)
        groups = dict(zip(uniq.tolist(), np.split(nz, starts[1:])))
        for iid, rec in sorted(ls.instances.items()):
            if rec["class"] not in fg or rec["prov"] in weak or iid not in groups:
                continue
            out.append(MergeObject(author, f"{name}#{iid}", "mask", rec["class"], rec["prov"],
                                   voxels=groups[iid].astype(np.int64)))
    for aid in sorted(doc.annotations):
        a = doc.annotations[aid]
        if a.cls not in fg or a.prov in weak or a.properties.get("mode") == "subtract":
            continue
        t = annotation_task(a, doc)
        if t is not None and t != task:
            continue
        g = a.geometry
        if a.type == "polygon":
            if is_outline_only(a) or (a.label_set is not None and a.instance is not None):
                continue                                          # an outline that is not filled has no area
            m, region = annotation_mask(a, doc.volume)
            if m is None or not m.any():
                continue
            out.append(MergeObject(author, aid, "mask", a.cls, a.prov, voxels=_flat_voxels(m, region, shape)))
        elif a.type == "box":
            out.append(MergeObject(author, aid, "box", a.cls, a.prov,
                                   box_um=np.array([g["min_um"], g["max_um"]], float)))
        elif a.type == "point":
            out.append(MergeObject(author, aid, "point", a.cls, a.prov, point_um=np.asarray(g["position_um"], float)))
        elif a.type == "polyline":
            out.append(MergeObject(author, aid, "polyline", a.cls, a.prov, points_um=np.asarray(g["points_um"], float),
                                   radius_um=g.get("radius_um")))
    return out


def mask_iou(a: np.ndarray, b: np.ndarray) -> float:
    """IoU of two voxel sets given as sorted unique flat indices."""
    inter = np.intersect1d(a, b, assume_unique=True).size
    union = a.size + b.size - inter
    return inter / union if union else 0.0


def box_iou(a: np.ndarray, b: np.ndarray) -> float:
    """IoU of two axis-aligned boxes ``[[z, y, x] min, [z, y, x] max]`` in micrometers."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    inter = float(np.prod(np.clip(np.minimum(a[1], b[1]) - np.maximum(a[0], b[0]), 0, None)))
    union = float(np.prod(a[1] - a[0]) + np.prod(b[1] - b[0])) - inter
    return inter / union if union > 0 else 0.0


def _sample_polyline(pts: np.ndarray, step: float) -> np.ndarray:
    pts = np.asarray(pts, float)
    out = []
    for p, q in pairwise(pts):
        n = max(1, math.ceil(float(np.linalg.norm(q - p)) / step))
        t = np.arange(n)[:, None] / n
        out.append(p + t * (q - p))
    out.append(pts[-1:])
    return np.vstack(out)


def _distance_to_polyline(p: np.ndarray, pts: np.ndarray) -> np.ndarray:
    a, b = pts[:-1], pts[1:]
    ab = b - a
    ll = np.einsum("ij,ij->i", ab, ab)
    ap = p[:, None, :] - a[None, :, :]
    t = np.where(ll > 0, np.einsum("mkj,kj->mk", ap, ab) / np.where(ll > 0, ll, 1.0), 0.0)
    t = np.clip(t, 0.0, 1.0)
    d = np.linalg.norm(ap - t[..., None] * ab[None], axis=2)
    return d.min(axis=1)


def polyline_coverage(a: np.ndarray, b: np.ndarray, distance_um: float, step_um: float | None = None) -> float:
    """Symmetric coverage of two polylines: the fraction of each line (sampled every ``step_um``, default a quarter of
    the distance) within ``distance_um`` of the other, averaged over the two lines."""
    step = step_um or distance_um / 4.0
    sa, sb = _sample_polyline(a, step), _sample_polyline(b, step)
    fa = float(np.mean(_distance_to_polyline(sa, np.asarray(b, float)) <= distance_um + _TOL))
    fb = float(np.mean(_distance_to_polyline(sb, np.asarray(a, float)) <= distance_um + _TOL))
    return (fa + fb) / 2.0


PIXELS_NEED_RADIUS = "the size of a voxel is not known on every axis (volume.pixel_axes), so typical diameters in um do " \
                     "not apply: set MergeParams.point_radius_um, in the units of the file"


def point_radius(cls: int, params: MergeParams, vol: VolumeRef | None = None) -> float:
    if params.point_radius_um is not None:
        return float(params.point_radius_um)
    if vol is not None and vol.pixel_axes:
        raise MergeError(PIXELS_NEED_RADIUS)
    name = CLASS_BY_ID[cls].name
    if name not in TYPICAL_DIAMETER_UM:
        raise MergeError(f"no typical diameter for class {name}: set MergeParams.point_radius_um")
    return params.point_radius_factor * TYPICAL_DIAMETER_UM[name]


def polyline_distance(a: MergeObject, b: MergeObject, params: MergeParams, vol: VolumeRef) -> float:
    return max(params.polyline_distance_voxels * float(max(vol.voxel_size_um)), a.radius_um or 0.0, b.radius_um or 0.0)


def similarity(a: MergeObject, b: MergeObject, params: MergeParams, vol: VolumeRef) -> tuple[float, float, bool]:
    """(score, measure, admissible) of two objects of the same kind. ``measure`` is what is reported: IoU (masks,
    boxes), distance in micrometers (points) or symmetric coverage (polylines). ``score`` is in [0, 1], higher is
    better (``1 - distance / radius`` for points). Admissible: IoU or coverage at or above the threshold, distance at or
    below the radius."""
    if a.kind != b.kind:
        raise MergeError(f"similarity: {a.kind} and {b.kind} are not compared")
    if a.kind == "mask":
        s = mask_iou(a.voxels, b.voxels)
        return s, s, s >= params.iou_threshold - _TOL
    if a.kind == "box":
        s = box_iou(a.box_um, b.box_um)
        return s, s, s >= params.iou_threshold - _TOL
    if a.kind == "point":
        r = max(point_radius(a.cls, params, vol), point_radius(b.cls, params, vol))
        d = float(np.linalg.norm(a.point_um - b.point_um))
        return max(0.0, 1.0 - d / r), d, d <= r + _TOL * max(1.0, r)
    if a.kind == "polyline":
        s = polyline_coverage(a.points_um, b.points_um, polyline_distance(a, b, params, vol))
        return s, s, s >= params.polyline_threshold - _TOL
    raise MergeError(f"unknown object kind {a.kind!r}")


def match_two(score: np.ndarray, admissible: np.ndarray) -> list[tuple[int, int]]:
    """Optimal one-to-one matching of two authors' objects: the most matched pairs among the admissible ones, and among
    those the largest total score (Hungarian algorithm, ``scipy.optimize.linear_sum_assignment``). Returns (row, col)
    pairs, sorted by row."""
    score, admissible = np.asarray(score, float), np.asarray(admissible, bool)
    if score.size == 0 or not admissible.any():
        return []
    big = min(score.shape) + 1.0  # one more match always outweighs any gain in score (scores are in [0, 1])
    w = np.where(admissible, big + np.clip(score, 0.0, 1.0), 0.0)
    rows, cols = linear_sum_assignment(w, maximize=True)
    return sorted((int(r), int(c)) for r, c in zip(rows, cols) if admissible[r, c])


def match_greedy(score: np.ndarray, admissible: np.ndarray) -> list[tuple[int, int]]:
    """Greedy matching, best score first (as :func:`allineate.labels.instance_agreement`); for comparison with earlier
    agreement reports. Consensus uses :func:`match_two`."""
    score, admissible = np.asarray(score, float), np.asarray(admissible, bool)
    pairs = sorted(((-score[i, j], i, j) for i, j in zip(*np.nonzero(admissible))))
    used_r, used_c, out = set(), set(), []
    for _, i, j in pairs:
        if i in used_r or j in used_c:
            continue
        used_r.add(i)
        used_c.add(j)
        out.append((int(i), int(j)))
    return sorted(out)


@dataclass
class Cluster:
    """Objects of different authors taken to be the same object. ``members`` are sorted by author; ``similarities``:
    ``(i, j, measure)`` for the admissible pairs among them (indices into ``members``); ``covering``: authors whose
    coverage includes every member; ``quorum``: the authors needed to enter the candidate; ``geometry``: the consensus
    geometry of a candidate (``voxels``, ``position_um`` or ``min_um``/``max_um``)."""

    id: str
    kind: str
    members: list[MergeObject]
    similarities: list[tuple[int, int, float]]
    covering: list[str]
    quorum: int
    status: str
    cls: int | None
    geometry: dict | None = None

    @property
    def authors(self) -> list[str]:
        return [m.author for m in self.members]

    def summary(self) -> dict:
        return {"id": self.id, "kind": self.kind, "status": self.status,
                "class": _class_name(self.cls) if self.cls else None, "quorum": self.quorum,
                "covering": list(self.covering),
                "members": [{"author": m.author, "object": m.id, "prov": int(m.prov)} for m in self.members],
                "similarities": [[int(i), int(j), float(s)] for i, j, s in self.similarities]}


def _point_voxel(p_um: np.ndarray, vol: VolumeRef) -> np.ndarray:
    org, vs, _ = _vol_arrays(vol)
    return np.floor((np.atleast_2d(p_um) - org) / vs).astype(np.int64)


def _covered_fraction_points(p_um: np.ndarray, cov: np.ndarray, regions: list[Annotation], vol: VolumeRef) -> float:
    p_um = np.atleast_2d(np.asarray(p_um, float))
    idx = _point_voxel(p_um, vol)
    inside = np.all((idx >= 0) & (idx < np.asarray(cov.shape)), axis=1)
    hit = np.zeros(len(idx), bool)
    hit[inside] = cov[tuple(idx[inside].T)]
    for a in regions:
        hit |= _in_region_um(p_um, a, vol)
    return float(hit.mean()) if len(idx) else 0.0


def object_coverage(obj: MergeObject, cov: np.ndarray | Coverage, vol: VolumeRef) -> float:
    """The fraction of an object inside a coverage (a voxel mask, or a :class:`Coverage`): of its voxels (masks, boxes),
    of its samples (polylines), or 0 or 1 for a point. Points and samples also count when they lie in a coverage
    region of a :class:`Coverage`, tested in micrometers."""
    regions = []
    if isinstance(cov, Coverage):
        cov, regions = cov.mask, cov.regions
    if obj.kind == "mask":
        return float(cov.ravel()[obj.voxels].mean()) if obj.voxels.size else 0.0
    if obj.kind == "box":
        a = Annotation("_", "box", BACKGROUND, 0, {"min_um": obj.box_um[0].tolist(), "max_um": obj.box_um[1].tolist()})
        m, region = annotation_mask(a, vol)
        return float(cov[region][m].mean()) if m is not None and m.any() else 0.0
    if obj.kind == "point":
        return _covered_fraction_points(obj.point_um, cov, regions, vol)
    if obj.kind == "polyline":
        step = float(min(vol.voxel_size_um)) / 2.0
        return _covered_fraction_points(_sample_polyline(obj.points_um, step), cov, regions, vol)
    raise MergeError(f"unknown object kind {obj.kind!r}")


def _extent_um(o: MergeObject, vol: VolumeRef, margin: float) -> tuple[np.ndarray, np.ndarray]:
    if o.kind == "mask":
        org, vs, _ = _vol_arrays(vol)
        zyx = np.array(np.unravel_index(o.voxels, vol.shape))
        lo, hi = org + zyx.min(1) * vs, org + (zyx.max(1) + 1) * vs
    elif o.kind == "box":
        lo, hi = o.box_um[0], o.box_um[1]
    elif o.kind == "point":
        lo = hi = o.point_um
    else:
        lo, hi = o.points_um.min(0), o.points_um.max(0)
    return lo - margin, hi + margin


def _merge_geometry(kind: str, members: list[MergeObject]) -> dict | None:
    if kind == "mask":
        v, n = np.unique(np.concatenate([m.voxels for m in members]), return_counts=True)
        keep = v[2 * n > len(members)]
        return {"voxels": keep} if keep.size else None
    if kind == "point":
        return {"position_um": np.mean([m.point_um for m in members], axis=0).tolist()}
    if kind == "box":
        lo = np.median([m.box_um[0] for m in members], axis=0)
        hi = np.median([m.box_um[1] for m in members], axis=0)
        return {"min_um": lo.tolist(), "max_um": hi.tolist()} if np.all(lo < hi) else None
    return None  # polylines: the reviewer picks one member


def cluster_objects(objects: Sequence[MergeObject], authors: Iterable[str], *, volume: VolumeRef,
                    params: MergeParams | None = None,
                    coverage: Mapping[str, np.ndarray | Coverage | None] | None = None,
                    method: str = "auto") -> tuple[list[Cluster], dict]:
    """Group the objects (all of one kind) of the participating ``authors`` into clusters (design 4.2).

    A pair of objects of two authors is admissible when its similarity passes the threshold and each object lies inside
    the other author's coverage (``coverage``: author -> boolean mask on ``volume``'s grid or :class:`Coverage`, None
    for "looked everywhere"; ``coverage=None`` for all authors). An object always lies inside its own author's coverage.

    * Two authors (``method="auto"`` or ``"hungarian"``): optimal one-to-one matching, :func:`match_two`.
    * More (``"auto"`` or ``"clusters"``): admissible pairs, best first (ties in a fixed order of author and object
      ids), join two clusters unless that would put two objects of one author together, or a member outside the
      coverage of an author of the cluster.

    A cluster whose members lie inside the coverage of fewer than two authors is ``single_coverage``: not a
    disagreement, never a miss. Otherwise it needs ``quorum`` members (``object_min_votes``, default at least 2 and a
    strict majority of the covering authors) and a majority class to become a candidate; else it goes to review.
    Returns (clusters, stats); the result does not depend on the order of ``objects`` or ``authors``."""
    p = params or MergeParams()
    objs = sorted(objects, key=lambda o: o.key)
    kinds = {o.kind for o in objs}
    if len(kinds) > 1:
        raise MergeError(f"cluster_objects: one kind at a time, got {sorted(kinds)}")
    kind = next(iter(kinds)) if kinds else None
    if len({o.key for o in objs}) != len(objs):
        raise MergeError("cluster_objects: duplicate (author, id) keys")
    auths = sorted(set(authors) | {o.author for o in objs})
    aidx = {a: k for k, a in enumerate(auths)}
    n = len(objs)
    in_cov = np.ones((n, len(auths)), bool)
    if coverage is not None:
        missing = set(auths) - set(coverage)
        if missing:
            raise MergeError(f"cluster_objects: no coverage for authors {sorted(missing)} (None means everywhere)")
        for k, a in enumerate(auths):
            cov = coverage[a]
            if cov is None:
                continue
            for i, o in enumerate(objs):
                in_cov[i, k] = o.author == a or object_coverage(o, cov, volume) >= p.coverage_min_fraction - _TOL
    score = np.zeros((n, n))
    measure = np.zeros((n, n))
    adm = np.zeros((n, n), bool)
    if n > 1:
        margin = 0.0
        if kind == "point":
            margin = max(point_radius(o.cls, p, volume) for o in objs)
        elif kind == "polyline":
            margin = max(polyline_distance(o, o, p, volume) for o in objs)
        ext = [_extent_um(o, volume, margin) for o in objs]
        lo, hi = np.array([e[0] for e in ext]), np.array([e[1] for e in ext])
        near = np.all((lo[:, None, :] <= hi[None, :, :] + _TOL) & (lo[None, :, :] <= hi[:, None, :] + _TOL), axis=2)
        author_of = np.array([aidx[o.author] for o in objs])
        for i, j in zip(*np.nonzero(np.triu(near, 1))):
            if author_of[i] == author_of[j]:
                continue
            s, m, ok = similarity(objs[i], objs[j], p, volume)
            ok = ok and in_cov[i, author_of[j]] and in_cov[j, author_of[i]]
            score[i, j] = score[j, i] = s
            measure[i, j] = measure[j, i] = m
            adm[i, j] = adm[j, i] = ok
    if method == "auto":
        method = "hungarian" if len(auths) == 2 else "clusters"
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    stats = {"objects": n, "admissible_pairs": int(np.triu(adm, 1).sum()), "method": method,
             "joins_refused_same_author": 0, "joins_refused_coverage": 0}
    if method == "hungarian":
        if len(auths) != 2:
            raise MergeError("cluster_objects: method 'hungarian' needs exactly two authors")
        ra = [i for i, o in enumerate(objs) if o.author == auths[0]]
        rb = [i for i, o in enumerate(objs) if o.author == auths[1]]
        for r, c in match_two(score[np.ix_(ra, rb)], adm[np.ix_(ra, rb)]):
            parent[find(rb[c])] = find(ra[r])
    elif method == "clusters":
        members = {i: [i] for i in range(n)}
        cauth = {i: {objs[i].author} for i in range(n)}
        pairs = sorted((-score[i, j], i, j) for i, j in zip(*np.nonzero(np.triu(adm, 1))))
        for _, i, j in pairs:
            ri, rj = find(i), find(j)
            if ri == rj:
                continue
            if cauth[ri] & cauth[rj]:
                stats["joins_refused_same_author"] += 1
                continue
            mem, au = members[ri] + members[rj], cauth[ri] | cauth[rj]
            if not all(in_cov[m, aidx[a]] for m in mem for a in au):
                stats["joins_refused_coverage"] += 1
                continue
            parent[rj] = ri
            members[ri], cauth[ri] = mem, au
            del members[rj], cauth[rj]
    else:
        raise MergeError(f"cluster_objects: unknown method {method!r}")
    groups: dict[int, list[int]] = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(i)
    clusters = []
    for k, idx in enumerate(sorted(groups.values(), key=min)):
        idx = sorted(idx, key=lambda i: objs[i].key)
        mem = [objs[i] for i in idx]
        sims = [(x, y, float(measure[i, j]))
                for x, i in enumerate(idx) for y, j in enumerate(idx) if x < y and adm[i, j]]
        covering = [a for a in auths if all(in_cov[i, aidx[a]] for i in idx)]
        q = p.object_min_votes if p.object_min_votes is not None else max(2, len(covering) // 2 + 1)
        classes, counts = np.unique([m.cls for m in mem], return_counts=True)
        top = int(classes[np.argmax(counts)]) if 2 * counts.max() > len(mem) else None
        geom = None
        if len(covering) < 2:
            status = SINGLE
        elif len(mem) < q:
            status = REVIEW_QUORUM
        elif top is None:
            status = REVIEW_CLASS
        else:
            geom = _merge_geometry(kind, mem)
            status = CANDIDATE_STATUS if geom is not None else REVIEW_GEOMETRY
        clusters.append(Cluster(f"{kind}-{k + 1:04d}", kind, mem, sims, covering, q, status, top, geom))
    stats["clusters"] = len(clusters)
    for c in clusters:
        stats[c.status] = stats.get(c.status, 0) + 1
    return clusters, stats


# --------------------------------------------------------------------------------------------- strokes


@dataclass(eq=False)
class Stroke:
    """One painted stroke of one author: ``mask`` (bool, 3-D) at voxel ``offset`` on the grid. ``mode="subtract"``
    erases (the voxels become 0). ``cls`` is the selected class (for an erase, not a label)."""

    author: str
    seq: int
    task: str
    cls: int | str
    offset: tuple[int, int, int]
    mask: np.ndarray
    mode: str = "add"
    log: str = ""
    clock: int = 0


def replay_strokes(strokes: Iterable[Stroke], volume: VolumeRef, *, date: str | None = None,
                   chunks=DEFAULT_CHUNKS, tool: str = "allineate.trace") -> dict[str, LabelDocument]:
    """Author layers from strokes, whatever order they arrived in: each author's strokes are replayed in their own
    order, ``(clock, log, seq)``, into one document per author (provenance ``source=human``, ``annotator=<author>``)."""
    by_author: dict[str, list[Stroke]] = {}
    for s in strokes:
        by_author.setdefault(check_author_id(s.author), []).append(s)
    out = {}
    for author in sorted(by_author):
        doc = LabelDocument(volume, doc_id=f"layer-{author}")
        pid = doc.add_provenance("human", annotator=author, tool=tool, date=date or _today())
        for s in sorted(by_author[author], key=lambda s: (s.clock, s.log, s.seq)):
            m = np.asarray(s.mask, bool)
            lo = [max(0, -o) for o in s.offset]  # clip the stroke to the volume
            hi = [min(n, v - o) for o, n, v in zip(s.offset, m.shape, volume.shape)]
            if any(h <= l for l, h in zip(lo, hi)):
                continue
            m = m[tuple(slice(l, h) for l, h in zip(lo, hi))]
            region = tuple(slice(o + l, o + h) for o, l, h in zip(s.offset, lo, hi))
            if s.task not in doc.label_sets:
                doc.add_label_set(s.task, s.task, chunks)
            if s.mode == "subtract":
                doc.erase(s.task, region, m)
            elif s.mode == "add":
                doc.paint(s.task, region, s.cls, pid, m)
            else:
                raise MergeError(f"stroke mode {s.mode!r}: 'add' or 'subtract' required")
        out[author] = doc
    return out


# --------------------------------------------------------------------------------------------- merged document (8.2)


@dataclass
class AuthorInput:
    """One author layer: ``author`` (pseudonymous user id; part of label set names), the author's ``doc``, an optional
    self-asserted display ``name`` (provenance ``params.identity.display_name``, see :data:`IDENTITY`), ``params`` copied
    into the author's provenance records (for example ``log``, ``head``, ``key``, ``sig``), and ``sets`` (task -> set
    name, or None for no set of that task) when the document has several label sets of one task. A set ``<task>__candidate``
    is taken only when it is named here."""

    author: str
    doc: LabelDocument
    name: str | None = None
    params: dict = field(default_factory=dict)
    sets: Mapping[str, str] | None = None


@dataclass
class MergeResult:
    """The merged document and what the review needs: per semantic task the vote status (``STATUS_*``) and vote counts
    (votes for the leading value, non-abstaining authors) as sparse arrays on the grid; per object task the clusters."""

    doc: LabelDocument
    report: dict
    params: MergeParams
    authors: list[str]
    author_sets: dict[str, dict[str, str]]  # task -> author -> set name in doc
    status: dict[str, SparseLabelArray] = field(default_factory=dict)
    votes: dict[str, tuple[SparseLabelArray, SparseLabelArray]] = field(default_factory=dict)
    clusters: dict[str, list[Cluster]] = field(default_factory=dict)
    candidate_prov: dict[str, int] = field(default_factory=dict)  # semantic task -> candidate provenance id
    cluster_prov: dict[str, dict[str, int]] = field(default_factory=dict)  # object task -> cluster id -> provenance id


def _normalize_authors(authors) -> list[AuthorInput]:
    if isinstance(authors, Mapping):
        items = [AuthorInput(a, d) for a, d in authors.items()]
    else:
        items = list(authors)
    if not items:
        raise MergeError("merge: no author layers")
    seen = set()
    for a in items:
        if not isinstance(a, AuthorInput):
            raise MergeError("merge: AuthorInput items or a mapping author -> LabelDocument required")
        check_author_id(a.author)
        if a.author in seen:
            raise MergeError(f"merge: author {a.author!r} given twice")
        seen.add(a.author)
    return sorted(items, key=lambda a: a.author)


def _task_sets(a: AuthorInput, doc: LabelDocument, tasks: set[str] | None) -> dict[str, str]:
    """task -> the author's label set name for that task."""
    out: dict[str, str] = {}
    for name in sorted(doc.label_sets):
        t = doc.label_sets[name].task
        if tasks is not None and t not in tasks:
            continue
        if a.sets is not None and t in a.sets:
            if a.sets[t] == name:
                out[t] = name
            continue
        if parse_set_name(name)[1] == CANDIDATE:   # what a merge computed is nobody's labels: taken only when named (#562)
            continue
        if t in out:
            merged = SEP in out[t] and SEP in name   # a merged file: one input per person (#562)
            raise MergeError(f"author {a.author!r} has several label sets for task {t} ({out[t]!r}, {name!r}): "
                             "choose one with AuthorInput.sets" + (", or give each person of a merged file as an input "
                                                                   "(allineate.merge.inputs_of)" if merged else ""))
        out[t] = name
    if a.sets is not None:
        for t, name in a.sets.items():
            if name is not None and (name not in doc.label_sets or doc.label_sets[name].task != t):
                raise MergeError(f"author {a.author!r}: no label set {name!r} of task {t}")
    chosen = {n for t, n in out.items() if a.sets is not None and t in a.sets}
    if len({parse_set_name(n)[1] for n in set(out.values()) - chosen} - {None}) > 1:   # of a merged file (#562)
        raise MergeError(f"author {a.author!r} would take the label sets of several people ({', '.join(sorted(out.values()))}):"
                         " give each person of a merged file as an input (allineate.merge.inputs_of), or choose with "
                         "AuthorInput.sets")
    return out


def inputs_of(doc: LabelDocument) -> list[AuthorInput]:
    """A merged file as one input per person, so that it can be merged again (#562): each person of the file
    (:func:`_people`) with their label sets (``<task>__<person>``), and none of the tasks they have no set of. The candidate
    and accepted sets are nobody's: a merge computes its own."""
    people: dict[str, dict[str, str | None]] = {p: {} for p in sorted(_people(doc))}
    if not people:
        raise MergeError("not a merged file: no label set is named <task>__<person>")
    for name in sorted(doc.label_sets):
        if (p := parse_set_name(name)[1]) in people:
            people[p][doc.label_sets[name].task] = name
    tasks = sorted({ls.task for ls in doc.label_sets.values()})
    return [AuthorInput(p, doc, sets={t: sets.get(t) for t in tasks}) for p, sets in people.items()]


def _a_person(name) -> bool:
    return isinstance(name, str) and bool(_NAME_RE.match(name)) and name not in (CANDIDATE, ANONYMOUS)


def _names(doc: LabelDocument, ids: set[str]) -> dict[str, str]:
    """The names of the people of a merged file, as a merge writes them (#129): the person's id is the annotator of their
    records, and the names these had are in ``params.identity`` (``annotator``, ``display_name``). Gives name -> person id,
    for each name that names one person."""
    seen: dict[str, set[str]] = {}
    for r in doc.provenance.values():
        if r.source == "human" and r.annotator in ids:
            ident = r.params.get(IDENTITY) or {}
            for k in ("annotator", "display_name"):
                if isinstance(v := ident.get(k), str) and v:
                    seen.setdefault(v, set()).add(r.annotator)
    return {v: next(iter(s)) for v, s in seen.items() if len(s) == 1}


def _owners(doc: LabelDocument) -> dict[str, str | None]:
    """Whose each shape in no label set of a merged file is (#562): the person in its id (``<person>/<id>``, as a merge names
    the shapes it copies), else its author (one drawn in the merged file): a person of the file by their id or a name of
    theirs (:func:`_names`), else the author as written, who is a new person when it is an id (:func:`check_author_id`).
    None for a shape of nobody: no author, or "anonymous". Empty for a file that is no merge."""
    ids = {p for n in doc.label_sets if (p := parse_set_name(n)[1]) not in (None, CANDIDATE)}
    names = _names(doc, ids) if ids else {}
    out: dict[str, str | None] = {}
    for aid, a in doc.annotations.items() if ids else ():
        if a.label_set in doc.label_sets:
            continue
        p, cut, _ = aid.partition("/")
        if cut and _a_person(p):
            out[aid] = p
        elif not isinstance(a.author, str) or a.author in ("", ANONYMOUS):
            out[aid] = None
        else:
            out[aid] = a.author if a.author in ids else names.get(a.author, a.author)
    return out


def _people(doc: LabelDocument) -> set[str]:
    """The people of a merged file: those its label sets are named after (``<task>__<person>``), and those whose shapes in no
    set are (:func:`_owners`), such as someone with points but no set; none for other files. An author whose name is no id
    and names no person of the file is none: their shapes are not taken, and the report names them."""
    out = {p for n in doc.label_sets if (p := parse_set_name(n)[1]) not in (None, CANDIDATE)}
    return out | {p for p in _owners(doc).values() if p is not None and _a_person(p)} if out else out


def _records_pointed(src: LabelDocument, sets: Mapping[str, str]) -> set[int]:
    """The provenance records that what an input takes points to (#562): the voxels and instances of its label sets, its
    shapes (``src.annotations``), and the records these derive from."""
    out: set[int] = set()
    for name in sets.values():
        ls = src.label_sets[name]
        if ls.prov is not None:
            for ch in ls.prov.data.values():
                out.update(np.unique(ch).tolist())
        out.update(int(r["prov"]) for r in ls.instances.values())
    out.update(a.prov for a in src.annotations.values())
    todo = list(out)
    while todo:
        r = src.provenance.get(todo.pop())
        for d in r.derived_from if r is not None else ():
            if d not in out:
                out.add(d)
                todo.append(d)
    return out & set(src.provenance)


def _person_of(a: Annotation) -> str | None:
    """Whose copy a shape of the merged document is: the person of its set, else the one in its id."""
    return parse_set_name(a.label_set)[1] if a.label_set else a.id.partition("/")[0]


# edits of a shape, and what the report calls them: what they say is true of the copy they are on
# (packages/annotate/src/history.ts); a deletion is of a copy in another file
_EDITS = {"shape.outline": "outline", "shape.class": "label", "shape.name": "name", "shape.color": "color",
          "shape.join": "join", "shape.split": "split"}


def _put(c: Annotation, recs: list[dict]) -> bool:
    """Records that are no comments, joined into those of a copy, each once; False when the copy could not hold them."""
    if not recs:
        return True
    own = c.properties.get("records") or []
    joined = join_records([r for r in own if is_record(r)], recs) + [r for r in own if not is_record(r)]
    if sum(r.get("kind") not in _TALK for r in joined) > COMMENT_LIMITS["others"]:
        return False
    c.properties = {**c.properties, "records": joined}
    return True


def _join_not_taken(doc: LabelDocument, had: Mapping[str, str], came: Mapping[str, str],
                    ghosts: list[tuple[str, str, str, Annotation]], files: Mapping[str, set[str]]) -> tuple[dict, dict]:
    """The records of shapes that a merge does not take, when it takes the same shape from another file: someone's own file
    in place of their labels in a merged file (#562). Their comments go to every copy, as copies share them (#469), or, when
    together they would be more than a shape can have, to the copies of the same person. Records of other kinds, such as a
    deletion in another file that an earlier merge put there, go to the copies of the same person; when there are none (the
    person's own file under another name), a deletion in another file goes to each copy from another file, as a merge puts
    it (#451). Edits (outline, label, name, color) stay out: they are of an outline that is only in the merged file, and the
    person's own file decides about their shape. ``ghosts``: (first input of the file, set name, person, shape); ``files``:
    first input -> the inputs of its file. Gives, by first input and set name, how many records went nowhere (the shape is
    not in the merge, or its copies could not hold them), and the edits that stay in the merged file: the shape's id there,
    who, what and the record."""
    by: dict[tuple, list[Annotation]] = {}
    for new_id in had:
        a = doc.annotations[new_id]
        if (key := shape_key(a, had)) is not None:
            by.setdefault(key, []).append(a)
    lost: dict[str, dict[str, int]] = {}
    only: dict[str, dict[str, list]] = {}
    for first, name, person, g in ghosts:
        raw = g.properties.get("records") or []
        recs = [r for r in raw if is_record(r)]
        copies = by.get(shape_key(g), [])
        mine = [c for c in copies if _person_of(c) == person]
        talk = [r for r in recs if r["kind"] in _TALK]
        for group in (copies, mine) if talk else ():
            got = join_copies([*(c.properties.get("records") for c in group), talk]) if group else None
            if got:
                for c, lst in zip(group, got[0]):
                    c.properties = {k: v for k, v in c.properties.items() if k != "records"} | ({"records": lst} if lst else {})
                talk = []                                                   # joined: what one replaced is not lost
                break
        rest = [r for r in recs if r["kind"] not in _TALK and r["kind"] not in _EDITS]
        for c in mine:
            _put(c, rest)
        if not mine:
            dels = [r for r in rest if r["kind"] == "shape.delete" and "/" not in str(r.get("of"))]
            for c in copies if dels else ():
                if came.get(c.id) not in files[first]:
                    _put(c, dels)
        there = {(r.get("kind"), r.get("id")) for c in copies for r in c.properties.get("records") or []}
        if (n := len(raw) - len(recs) + sum((r["kind"], r["id"]) not in there for r in talk + rest)):
            lost.setdefault(first, {})
            lost[first][name] = lost[first].get(name, 0) + n
        ours = {(r.get("kind"), r.get("id")) for c in mine for r in c.properties.get("records") or []}
        if edits := [{"shape": g.id, "by": r["by"], "what": _EDITS[r["kind"]], "record": r["id"]}
                     for r in recs if r["kind"] in _EDITS and (r["kind"], r["id"]) not in ours]:
            only.setdefault(first, {}).setdefault(name, []).extend(edits)
    return lost, only


def _shapes_taken(src: LabelDocument, sets: Mapping[str, str], tasks: set[str] | None, first: bool,
                  author: str) -> tuple[list[str], dict[str, tuple[str, str]]]:
    """The shapes of one input (``author``) that the merge takes (#562): those in the label sets it takes, and those in no
    set that are no other person's. A shape in no set of a merged file is its person's (:func:`_owners`: the person in its
    id, else its author): it goes with that person's set of its task (with the person when they have none), one of a name
    that is no person with no input, and one of nobody with the first input of the file (``first``). In a file that is no merge, every input takes the shapes in no set,
    as before. Gives the ids taken, and for each other one what it is in: ``("sets", name)``, ``("tasks", task)`` (not
    merged) or ``("people", person)``."""
    took = set(sets.values())
    people, owners = _people(src), _owners(src)
    mine = {parse_set_name(n)[1] for n in took} | ({author} & people)
    ids: list[str] = []
    why: dict[str, tuple[str, str]] = {}
    for aid in sorted(src.annotations):
        an = src.annotations[aid]
        t = annotation_task(an, src) or _object_task_of_class(an.cls)
        p = owners.get(aid)
        own = f"{t}{SEP}{p}" if t is not None and f"{t}{SEP}{p}" in src.label_sets else None
        if tasks is not None and t is not None and t not in tasks:
            why[aid] = ("tasks", t)
        elif an.label_set in src.label_sets:
            if an.label_set in took:
                ids.append(aid)
            else:
                why[aid] = ("sets", an.label_set)
        elif p is not None:
            if (own in took) if own else (p in mine):
                ids.append(aid)
            else:
                why[aid] = ("sets", own) if own else ("people", p)
        elif first or not people:
            ids.append(aid)
    return ids, why


def _object_tasks(doc: LabelDocument) -> set[str]:
    out = {ls.task for ls in doc.label_sets.values() if ls.kind == "instance"}
    for a in doc.annotations.values():
        t = annotation_task(a, doc)
        if t is not None and TASKS[t][0] == "instance":
            out.add(t)
        if _object_task_of_class(a.cls) is not None:
            out.add(_object_task_of_class(a.cls))
    return out


def _object_task_of_class(cls: int) -> str | None:
    """The instance task whose foreground holds ``cls`` (nucleus_soma -> cells), or None."""
    tasks = [t for t, (kind, _) in TASKS.items() if kind == "instance" and cls in _foreground_ids(t)]
    return tasks[0] if len(tasks) == 1 else None


MAX_PROV_ID = 65535  # provenance arrays are uint16: a merged document holds at most this many records


def _add_prov(doc: LabelDocument, source: str, **kw) -> int:
    """``doc.add_provenance`` with a clear error when the uint16 provenance arrays could not hold the new id."""
    if max(doc.provenance, default=0) >= MAX_PROV_ID:
        raise MergeError(f"the merged document would need more than {MAX_PROV_ID:,} provenance records (label sets store "
                         "provenance ids as uint16): merge fewer or smaller author documents, or crop them first")
    return doc.add_provenance(source, **kw)


def _remap(arr: SparseLabelArray, lut: np.ndarray) -> SparseLabelArray:
    out = SparseLabelArray(arr.shape, arr.chunks, arr.dtype)
    for key, ch in arr.data.items():
        m = lut[ch]
        if m.any():
            out.data[key] = m.astype(arr.dtype)
    return out


def _voxels_region(vox: np.ndarray, shape) -> tuple[tuple[slice, ...], np.ndarray]:
    zyx = np.unravel_index(vox, shape)
    lo = [int(c.min()) for c in zyx]
    hi = [int(c.max()) + 1 for c in zyx]
    m = np.zeros([h - lo_ for lo_, h in zip(lo, hi)], bool)
    m[tuple(c - lo_ for c, lo_ in zip(zyx, lo))] = True
    return tuple(slice(lo_, h) for lo_, h in zip(lo, hi)), m


def merge_documents(authors: Sequence[AuthorInput] | Mapping[str, LabelDocument], *, merged_by: str,
                    params: MergeParams | None = None, tasks: Iterable[str] | None = None,
                    grid: VolumeRef | None = None, doc_id: str | None = None, date: str | None = None,
                    chunks=DEFAULT_CHUNKS) -> MergeResult:
    """Merge author layers into one label document (design 8.2).

    * ``<task>__<author>``: each author's label sets, on the common grid (:func:`common_grid`, or ``grid``), with their
      provenance records copied (human records get ``annotator=<author>`` and ``params.identity`` with the display
      name and the record's own annotator when it differs, :data:`IDENTITY`; every record gets ``params`` from
      :class:`AuthorInput` plus the input's ``level`` and ``doc_id``; ``notes`` stay the record's own). The shapes of
      the sets it takes, and those in no set that are no other person's (:func:`_shapes_taken`, #562), are copied with
      the id ``<author>/<id>`` (an id that starts with ``<author>/`` stays), their own provenance and label set links, and
      the id they had where they were drawn, ``properties.shape`` (#469). The report names the others of each file
      (``not_taken``, also in the inputs of the candidate records), and the labeled voxels of the sets that no input of the
      file takes (``not_taken.voxels``; of a candidate set the merge makes again, those a person painted). When some of this
      is a person's work that is not in the result, a :class:`UserWarning` says so, with counts and names (a candidate is
      made again; a shape that another input brings is there). A merged file is merged again as one input per person
      (:func:`inputs_of`): each input copies the provenance records that what it takes points to, and the others come once,
      with the first input of the file, with the person they had. When a shape comes from someone's own file in place of
      their labels in a merged file, their comments and deletions there stay (:func:`_join_not_taken`), but its edits, which
      are of an outline that is only in the merged file, do not; the report names them (``not_taken.edits``: shape, who,
      what, record) and counts what goes nowhere (``not_taken.records``). A shape that several inputs have (the same id,
      author and time it was drawn) gets the comments of all copies in each; each keeps its own outline and history
      (:func:`allineate.labels.join_same_shapes`). The report says how many (``same_shapes``): ``joined``, ``apart`` (copies
      that together would have more records than a shape can have, and keep their own) and ``left_out`` (records).
    * ``<task>__candidate`` for semantic tasks: :func:`vote` over the authors' sets (weak-source voxels abstain), with a
      ``consensus`` record (``annotator=merged_by``, ``derived_from`` = the authors' records, ``params`` = status,
      rule, threshold, min_votes, ignore_policy, inputs). Coarser tasks that no author labeled are derived (3.3) and
      carry ``params.derived_task_from``.
    * ``<task>__candidate`` for object tasks: one instance (masks) or annotation (points, boxes) per candidate cluster,
      each with its own ``consensus`` record (``derived_from`` = the members' records; ``params`` = members and
      similarities).

    The result does not depend on the order of ``authors``. ``date`` fixes the provenance dates; with it, and without
    ``doc_id`` (default: a hash of the inputs, the parameters and the grid), a rerun gives the same content hash.
    Point annotations of a class without a typical diameter are not matched unless ``point_radius_um`` is set; the
    report says so (``stats["point"]["skipped"]``) and the rest of the merge goes on.
    """
    p = params or MergeParams()
    inputs = _normalize_authors(authors)
    names = [a.author for a in inputs]
    if p.weights is not None and set(p.weights) - set(names):
        raise MergeError(f"weights for unknown authors {sorted(set(p.weights) - set(names))}")
    if not merged_by:
        raise MergeError("merge: merged_by (the person running the merge) required")
    task_filter = None if tasks is None else set(tasks)
    if task_filter is not None and task_filter - set(TASKS):
        raise MergeError(f"unknown tasks {sorted(task_filter - set(TASKS))}")
    for a in inputs:  # every <task>__<author> name fits the set-name limit, checked before anything is built (#130)
        for task in _task_sets(a, a.doc, task_filter):
            author_set_name(task, a.author)
    date = date or _today()
    vols = [a.doc.volume for a in inputs]
    grid = grid or common_grid(vols)
    _check_same_asset([*vols, grid])
    hashes = {a.author: a.doc.content_hash() for a in inputs}
    if doc_id is None:  # derived from the inputs, so a rerun gives the same document
        key = canonical_json({"inputs": hashes, "merged_by": merged_by, "params": p.to_dict(), "grid": grid.to_dict(),
                              "tasks": sorted(task_filter) if task_filter is not None else None})
        doc_id = "merge-" + hashlib.sha256(key.encode()).hexdigest()[:16]
    doc = LabelDocument(grid, doc_id=doc_id)
    weak_new: set[int] = set()
    author_sets: dict[str, dict[str, str]] = {}
    author_docs: dict[str, LabelDocument] = {}
    pid_maps: dict[str, dict[int, int]] = {}
    report_authors = []
    had: dict[str, str] = {}  # merged annotation id -> the id it had in its input
    came: dict[str, str] = {}  # merged annotation id -> the author of its input
    id_maps: dict[str, dict[str, str]] = {}  # author -> the id a shape had in the input -> its id here
    files: dict[str, list[str]] = {}  # the inputs of each file (the same content), the first by author (#562)
    for a in inputs:
        files.setdefault(hashes[a.author], []).append(a.author)
    whys: dict[str, dict[str, tuple[str, str]]] = {}
    whole: dict[str, dict[str, Annotation]] = {}  # every shape of each input, those it does not take too
    taken: dict[str, set[str]] = {h: set() for h in files}

    # 1. author layers: first what each input takes (#562): the shapes of its sets, and the records these point to
    pre: dict[str, tuple] = {}
    for a in inputs:
        src = resample_document(a.doc, grid, chunks=chunks)
        author_docs[a.author] = src
        sets = _task_sets(a, src, task_filter)
        # only the shapes of what it takes: those of another person of a merged file stay theirs, and the objects and
        # coverage of this input are its own
        ids, whys[a.author] = _shapes_taken(src, sets, task_filter, files[hashes[a.author]][0] == a.author, a.author)
        taken[hashes[a.author]].update(ids)
        whole[a.author] = src.annotations
        src.annotations = {aid: src.annotations[aid] for aid in ids}
        people = _people(src)
        pre[a.author] = (sets, ids, people, _records_pointed(src, sets) if people else None)
    spare: dict[str, set[int]] = {}  # the records of a merged file that no input of it points to: once, with its first input
    for who in files.values():
        if pre[who[0]][3] is not None:
            spare[who[0]] = set(author_docs[who[0]].provenance) - set().union(*(pre[w][3] for w in who))
    for a in inputs:
        src = author_docs[a.author]
        sets, ids, _, pointed = pre[a.author]
        pmap: dict[int, int] = {}
        for old in sorted(src.provenance):
            mine = pointed is None or old in pointed                     # a record of what this input takes is its person's
            if not (mine or old in spare.get(a.author, ())):
                continue
            r = src.provenance[old]
            prm = copy.deepcopy(r.params)
            if mine:
                prm.update(copy.deepcopy(a.params))
            prm.update(level=a.doc.volume.level, doc_id=a.doc.doc_id)
            ann = r.annotator
            if r.source == "human" and mine:                            # one that nobody points to keeps its person
                ident = dict(prm.get(IDENTITY) or {})  # an input that is itself a merge keeps what it recorded
                if ann not in (None, "", "anonymous", a.author):
                    ident.setdefault("annotator", ann)  # the first name recorded for this record wins
                if a.name:
                    ident["display_name"] = a.name
                if ident:
                    prm[IDENTITY] = ident
                ann = a.author
            pmap[old] = _add_prov(doc, r.source, date=r.date, tool=r.tool, tool_version=r.tool_version,
                                  annotator=ann, confidence=r.confidence, params=prm, notes=r.notes)
            if r.is_weak:
                weak_new.add(pmap[old])
        pid_maps[a.author] = pmap
        lut = np.zeros(65536, np.uint32)
        for old, new in pmap.items():
            lut[old] = new
        renamed = {}
        for task, sname in sets.items():
            ls = src.label_sets[sname]
            new_name = author_set_name(task, a.author)
            renamed[sname] = new_name
            prov = None if ls.prov is None else _remap(ls.prov, lut)
            inst = {iid: {"class": r["class"], "prov": pmap[r["prov"]]} for iid, r in ls.instances.items()}
            doc.label_sets[new_name] = LabelSet(new_name, task, ls.kind, ls.labels.copy(), prov, inst)
            author_sets.setdefault(task, {})[a.author] = new_name
        mine = f"{a.author}/"
        new_ids = id_maps[a.author] = {aid: aid for aid in ids if aid.startswith(mine)}  # merged again, an id stays
        used = set(new_ids)
        for aid in ids:
            if aid not in new_ids:
                n = mine + aid
                while n in used:
                    n = mine + n
                new_ids[aid] = n
                used.add(n)
        for aid in ids:
            an = copy.deepcopy(src.annotations[aid])
            sid = shape_id(an)
            if an.properties.get("shape") in (None, sid):               # the id it had where it was drawn, on every copy (#469);
                an.properties = {**an.properties, "shape": sid}          # not over that of another program
            an.id = new_ids[aid]
            had[an.id] = sid
            came[an.id] = a.author
            an.prov = pmap[an.prov]
            if an.label_set is not None:
                if an.label_set in renamed:
                    an.label_set = renamed[an.label_set]
                else:
                    an.label_set, an.instance = None, None
            doc.annotations[an.id] = an
        report_authors.append({"author": a.author, "name": a.name, "level": a.doc.volume.level,
                               "doc_id": a.doc.doc_id, "doc_hash": hashes[a.author],
                               "sets": dict(sorted(sets.items())),
                               "params": {k: v for k, v in a.params.items() if k in ("log", "head")}})
    # what a record derives from, also when the input of the file that copied it is another one (#562)
    for a in inputs:
        maps = [pid_maps[a.author], *(pid_maps[w] for w in files[hashes[a.author]] if w != a.author)]
        for old, new in pid_maps[a.author].items():
            doc.provenance[new].derived_from = [next(m[d] for m in maps if d in m)
                                                for d in author_docs[a.author].provenance[old].derived_from
                                                if any(d in m for m in maps)]
    # the tasks that get a candidate: the semantic ones, the coarser ones they imply, and the object tasks
    present = [t for t in SEMANTIC_TASKS if t in author_sets]
    derived: list[tuple[str, str]] = []
    if p.derive_hierarchy:
        done = set(present)
        for fine in reversed(present):
            for coarse in implied_tasks(fine):
                if coarse in done or (task_filter is not None and coarse not in task_filter):
                    continue
                derived.append((coarse, fine))
                done.add(coarse)
    obj_tasks = set()
    for a in inputs:
        obj_tasks |= _object_tasks(author_docs[a.author])
    if task_filter is not None:
        obj_tasks &= task_filter
    made = {*present, *(c for c, _ in derived), *obj_tasks}

    # what no input of a file takes is named in the report and in the file, with the first input of the file (#562)
    ghosts = []
    work: collections.Counter = collections.Counter()   # what of a person is not in the result: a warning says it
    here = {_in_result(aid, a, had) for aid, a in doc.annotations.items()}   # the shapes in the result (#469)
    for who in files.values():
        people = pre[who[0]][2]
        for aid, (kind, name) in sorted(whys[who[0]].items()):
            if kind != "tasks" and aid not in taken[hashes[who[0]]]:
                g = copy.deepcopy(whole[who[0]][aid])
                if g.properties.get("shape") in (None, shape_id(g)):
                    g.properties = {**g.properties, "shape": shape_id(g)}
                person = name if kind == "people" else parse_set_name(name)[1]
                ghosts.append((who[0], name, person if person in people else who[0], g))
    for ra in report_authors:
        who = files[ra["doc_hash"]]
        if who[0] != ra["author"]:
            continue
        left: dict[str, dict[str, int]] = {}
        src = author_docs[who[0]]
        for aid, (kind, name) in sorted(whys[ra["author"]].items()):
            if aid not in taken[ra["doc_hash"]]:
                left.setdefault(kind, {})
                left[kind][name] = left[kind].get(name, 0) + 1
                g = whole[who[0]][aid]   # a person's work: not what a merge makes again, nor what another input brings
                if kind != "tasks" and parse_set_name(name)[1] != CANDIDATE and _in_result(aid, g) not in here:
                    work[(kind, name, g.type)] += 1
        used = {n for w in who for n in pre[w][0].values()}     # and the voxels of the sets it does not take, that are not here
        for name, ls in sorted(src.label_sets.items()):
            if name in used:
                continue
            if parse_set_name(name)[1] == CANDIDATE:            # what a merge made, it makes again: what a person painted on it
                own = _voxels_painted(ls, src)
                n = own if ls.task in made else _voxels_missing(ls, doc.label_sets.get(name))
            else:
                own = n = _voxels_missing(ls, doc.label_sets.get(name))
            if n:
                left.setdefault("voxels", {})[name] = n
            if own and (task_filter is None or ls.task in task_filter):   # not what the merge was asked to leave out
                work[("voxels", name, "")] += own
        if left:
            ra["not_taken"] = left

    # a shape that several inputs have (the same id, author and time it was drawn, #469) stays one shape: each copy keeps its
    # outline and its history, and all get the comments of all copies
    same = join_same_shapes(doc.annotations.values(), had)
    # what someone wrote on a shape of a merged file stays when their own file comes in place of their labels there (#562)
    for kind, by_input in zip(("records", "edits"), _join_not_taken(doc, had, came, ghosts,
                                                                  {w[0]: set(w) for w in files.values()})):
        for first, left in by_input.items():
            next(x for x in report_authors if x["author"] == first).setdefault("not_taken", {})[kind] = left
            for name, x in left.items():
                if kind == "records":
                    work[("records", name, "")] += x
                for e in x if kind == "edits" else ():
                    work[("edits", e["by"], e["shape"])] += 1
    # the records of shapes that are no longer in an input (#451): those of every input, each once. The shapes themselves
    # keep theirs in their properties, with the id they had (`shape`), under their new id
    held = {a.author: ({r.get("id") for r in author_docs[a.author].records}, pre[a.author][2]) for a in inputs}
    doc.records = _keep_deleted_and_kept(doc, had, join_records(*(author_docs[a.author].records for a in inputs)), came, held)
    doc.numbers = join_numbers(*(author_docs[a.author].numbers for a in inputs))   # no number is given again after the merge
    report: dict = {"grid": grid.to_dict(), "merged_by": merged_by, "params": p.to_dict(), "authors": report_authors,
                    "tasks": {}, "same_shapes": {"joined": same["joined"], "apart": same["apart"],
                                                 "left_out": sum(same["left_out"].values())},
                    "not_taken": sum(n for ra in report_authors for k, d in ra.get("not_taken", {}).items()
                                     if k in ("sets", "tasks", "people") for n in d.values())}
    result = MergeResult(doc, report, p, names, author_sets)
    inputs_rec = {a["author"]: {k: a[k] for k in ("author", "level", "doc_id", "doc_hash")} | a["params"]
                  | ({"not_taken": a["not_taken"]} if "not_taken" in a else {}) for a in report_authors}

    # 2. semantic tasks, then the coarser tasks they imply
    for task in present:
        _vote_task(result, task, task, inputs_rec, merged_by, date, chunks, weak_new)
    for coarse, fine in derived:
        _vote_task(result, coarse, fine, inputs_rec, merged_by, date, chunks, weak_new)

    # 3. object tasks
    for task in sorted(obj_tasks):
        _merge_objects(result, task, inputs, author_docs, pid_maps, id_maps, merged_by, date, chunks)

    errs = validate(doc.to_dict()) + validate_deep(doc)
    if errs:  # a bug here, not bad input: the inputs were valid documents
        raise SchemaError(errs)
    if work:  # nothing shows not_taken yet: work of a person that is not in the result is said (#562)
        warnings.warn(_left_out_text(work), stacklevel=2)
    return result


_SHAPE_WORDS = {"point": ("point", "points"), "polyline": ("line", "lines"), "polygon": ("outline", "outlines"),
                "box": ("box", "boxes")}


def _left_out_text(work: Mapping[tuple[str, str, str], int]) -> str:
    """What of a person a merge left out, in plain words (#562): "Not in the result: 1 point by Ben Smith, 1 outline in the
    set regions. See not_taken in the report." ``work``: (kind, name, shape type, or the shape of an edit) -> how many."""
    def n_of(n: int, one: str, many: str) -> str:
        return f"{n} {one if n == 1 else many}"
    out, names = [], []
    order = ("people", "sets", "voxels", "records", "edits")
    for (kind, name, what), n in sorted(work.items(), key=lambda x: (order.index(x[0][0]), x[0])):
        if kind in ("sets", "people"):
            out.append(f"{n_of(n, *_SHAPE_WORDS.get(what, ('shape', 'shapes')))} {'by' if kind == 'people' else 'in the set'} {name}")
            names += [name] if kind == "people" else []
        elif kind == "voxels":
            out.append(f"{n_of(n, 'voxel', 'voxels')} in the set {name}")
        elif kind == "records":
            out.append(f"{n_of(n, 'comment or record', 'comments or records')} on shapes in the set {name}")
        else:
            out.append(f"{n_of(n, 'edit', 'edits')} by {name} of {what}, which {'stays' if n == 1 else 'stay'} in the merged file")
    text = "Not in the result: " + ", ".join(out) + ". See not_taken in the report."
    if names:   # a name that is no id (#562): what to do
        made = re.sub(r"[^a-z0-9]", "", names[0].lower())
        text += " Shapes by a name come in when their author is an id" + (f", such as {made} for {names[0]}." if made else ".")
    return text


def _in_result(aid: str, a: Annotation, had: dict | None = None) -> tuple:
    """What a shape is the same as in the result of a merge (#562): its copies (:func:`allineate.labels.shape_key`), or, for a
    shape without an author or a time (a box of what was seen), a shape with its id, type and geometry."""
    return shape_key(a, had) or (aid, a.type, canonical_json(a.geometry))


def _voxels_painted(ls: LabelSet, src: LabelDocument) -> int:
    """How many labeled voxels of a candidate set a person painted on it: those whose record is not a merge's (#562). All of
    them when the set says nothing of its records."""
    made = np.array(sorted(pid for pid, r in src.provenance.items() if r.source == "consensus"), np.int64)
    n = 0
    for key, ch in ls.labels.data.items():
        region = ls.labels.chunk_slices(key)
        lab = ch[tuple(slice(0, r.stop - r.start) for r in region)] != 0
        n += int(np.count_nonzero(lab if ls.prov is None else lab & ~np.isin(ls.prov.get(region), made)))
    return n


def _voxels_missing(ls: LabelSet, now: LabelSet | None) -> int:
    """How many labeled voxels of a set that a merge does not take are not in its result (#562): all of them when the
    result has no set of that name, else those where that set holds another label."""
    n = 0
    for key, ch in ls.labels.data.items():
        region = ls.labels.chunk_slices(key)
        mine = ch[tuple(slice(0, r.stop - r.start) for r in region)]
        n += int(np.count_nonzero((mine != 0) & (mine != (now.labels.get(region) if now is not None else 0))))
    return n


def _keep_deleted_and_kept(doc: LabelDocument, had: Mapping[str, str], gone: list[dict], came: Mapping[str, str] | None = None,
                           inputs: Mapping[str, tuple[set, set]] | None = None) -> list[dict]:
    """A shape that one input deleted and another still has (#451): the merge keeps it, with the deletion, and a person
    decides. The deleted copy is the same shape when its ``shape.delete`` names the same shape, author and time it was drawn
    (``of``, ``author``, ``created``), by the rule of copies (#469, :func:`allineate.labels.shape_key`): ``of`` is the id the
    shape had in its file or ends with "/" and it, and no author is "". An author "anonymous" (a copy saved without names)
    matches any. The records of the deleted copy then go to each copy that is kept in another file, but for its edits
    (outline, label, name, color), which are of the deleted copy and stay in the list. ``came``: merged id -> its input;
    ``inputs``: input -> (the ids of its records, the people of its file). A copy in the file that holds the deletion is one
    that the person kept; a deletion in a merged file of one person's copy (``of`` = ``<person>/<id>``) is of that copy, and
    goes only to that person's copies (#562). Gives back the rest of ``gone``."""
    kept: dict[tuple, list[Annotation]] = {}
    for new_id in had:
        a = doc.annotations[new_id]
        if (key := shape_key(a, had)) is not None:
            kept.setdefault((key[0], key[2]), []).append(a)
    came, inputs = came or {}, inputs or {}
    moved: dict[str, dict[str, Annotation]] = {}
    for r in gone:
        of, by = r.get("of"), r.get("author") or ""
        if r["kind"] != "shape.delete" or not isinstance(of, str):
            continue
        holders = {w for w, (ids, _) in inputs.items() if r.get("id") in ids}
        p, cut, _ = of.partition("/")
        whose = p if cut and any(p in inputs[w][1] for w in holders) else None
        for sid in {of, *(of.split("/", i)[-1] for i in range(1, of.count("/") + 1))}:   # of, and each end after a "/"
            for a in kept.get((sid, r.get("created")), ()):
                if came.get(a.id) in holders or whose not in (None, came.get(a.id)):
                    continue                                       # a copy the person kept, or another person's copy
                if (a.author or "") == by or ANONYMOUS in (a.author, by):
                    moved.setdefault(r["shape"], {})[a.id] = a
    for sid, copies in moved.items():
        took = [r for r in gone if r["shape"] == sid and r.get("kind") not in _EDITS]
        for a in copies.values():
            a.properties = {**a.properties, "records": join_records(a.properties.get("records"), took)}
    return [r for r in gone if r["shape"] not in moved or r.get("kind") in _EDITS]


def _vote_task(result: MergeResult, task: str, from_task: str, inputs_rec: dict, merged_by: str, date: str, chunks,
               weak: set[int]) -> None:
    doc, p = result.doc, result.params
    members = result.author_sets[from_task]
    authors = sorted(members)
    sets = [doc.label_sets[members[a]] for a in authors]
    lut = derivation_lut(from_task, task) if from_task != task else None
    weak_list = sorted(weak)
    used: set[int] = set()
    cand_name = candidate_set_name(task)
    cand = doc.add_label_set(cand_name, task, chunks)
    status = SparseLabelArray(doc.volume.shape, chunks, "uint8")
    win = SparseLabelArray(doc.volume.shape, chunks, "uint16")
    tot = SparseLabelArray(doc.volume.shape, chunks, "uint16")
    stats: dict = {}
    keys = sorted(set().union(*(ls.labels.data.keys() for ls in sets)))
    kw = p.vote_kwargs(authors)
    prm = {"status": "candidate", **p.vote_record(), "inputs": [inputs_rec[a] | {"set": members[a]} for a in authors]}
    if from_task != task:
        prm["derived_task_from"] = from_task
    pid = _add_prov(doc, "consensus", annotator=merged_by, date=date, params=prm)
    for key in keys:
        region = cand.labels.chunk_slices(key)
        arrs = []
        for ls in sets:
            lab, pr = ls.labels.get(region), ls.prov.get(region)
            if weak_list:
                lab = np.where(np.isin(pr, weak_list), 0, lab).astype(np.uint8)
            if lut is not None:
                lab = lut[lab]
            used.update(np.unique(pr[lab > 0]).tolist())  # the records whose voxels voted
            arrs.append(lab)
        r = vote(arrs, task=task, **kw)
        _add_stats(stats, r.stats)
        if r.candidate.any():
            cand.labels.set(region, r.candidate)
            cand.prov.set(region, np.where(r.candidate > 0, pid, 0).astype(np.uint16))
        status.set(region, r.status)
        win.set(region, np.minimum(np.round(r.winner_votes), 65535).astype(np.uint16))
        tot.set(region, r.total_votes)
    doc.provenance[pid].derived_from = sorted(used - {0})
    result.status[task], result.votes[task] = status, (win, tot)
    result.candidate_prov[task] = pid
    stats.setdefault("per_class", {})
    result.report["tasks"][task] = {"kind": "semantic", "candidate_set": cand_name, "authors": authors,
                                    "derived_task_from": from_task if from_task != task else None, "stats": stats}


def _merge_objects(result: MergeResult, task: str, inputs: list[AuthorInput], author_docs: dict[str, LabelDocument],
                   pid_maps: dict[str, dict[int, int]], id_maps: dict[str, dict[str, str]], merged_by: str, date: str,
                   chunks) -> None:
    doc, p = result.doc, result.params
    participants, objects, coverage = [], [], {}
    for a in inputs:
        src = author_docs[a.author]
        sets = [n for n, ls in src.label_sets.items() if ls.task == task]
        if a.sets is not None and task in a.sets:
            sets = [a.sets[task]]
        objs = objects_from_document(src, task, a.author, set_names=sets)
        cov = author_coverage(src, task, set_names=sets)
        if not (objs or cov.any()):  # nothing human for this task: weak-only material does not take part
            continue
        participants.append(a.author)
        coverage[a.author] = cov
        for o in objs:
            if o.id in src.annotations:
                o.id = id_maps[a.author][o.id]
            else:
                o.id = f"{author_set_name(task, a.author)}#{o.id.split('#', 1)[1]}"
            o.prov = pid_maps[a.author][o.prov]
            objects.append(o)
        if a.author not in result.author_sets.get(task, {}):
            name = author_set_name(task, a.author)
            if name not in doc.label_sets:  # an author with objects but no instance set: an empty set marks taking part
                doc.add_label_set(name, task, chunks)
            result.author_sets.setdefault(task, {})[a.author] = name
    if not participants:
        return
    cand_name = candidate_set_name(task)
    cand = doc.add_label_set(cand_name, task, chunks)
    all_clusters, stats, cprov = [], {}, {}
    overlap = 0
    for kind in OBJECT_KINDS:
        objs = [o for o in objects if o.kind == kind]
        if not objs:
            continue
        if kind == "point" and p.point_radius_um is None:
            if doc.volume.pixel_axes:
                stats[kind] = {"objects": len(objs), "skipped": PIXELS_NEED_RADIUS}
                continue
            unknown = sorted({CLASS_BY_ID[o.cls].name for o in objs} - set(TYPICAL_DIAMETER_UM))
            if unknown:  # not matchable without a radius: reported, and the rest of the merge goes on
                stats[kind] = {"objects": len(objs), "skipped": f"no typical diameter for {unknown}: "
                                                                "set MergeParams.point_radius_um"}
                continue
        clusters, st = cluster_objects(objs, participants, volume=doc.volume, params=p, coverage=coverage)
        stats[kind] = st
        for c in clusters:
            if c.status != CANDIDATE_STATUS:
                continue
            prm = {"status": "candidate", "rule": "match", "kind": kind, "cluster": c.id,
                   "members": [{"author": m.author, "object": m.id} | _log_of(inputs, m.author) for m in c.members],
                   "similarities": [[x, y, s] for x, y, s in c.similarities], **_object_record(kind, p)}
            pid = _add_prov(doc, "consensus", annotator=merged_by, date=date,
                            derived_from=sorted({int(m.prov) for m in c.members}), params=prm)
            cprov[c.id] = pid
            if kind == "mask":
                region, m = _voxels_region(c.geometry["voxels"], doc.volume.shape)
                free = m & (cand.labels.get(region) == 0)
                overlap += int(m.sum() - free.sum())
                if free.any():
                    doc.add_instance(cand_name, region, c.cls, pid, free)
            elif kind == "point":
                doc.add_annotation("point", c.cls, pid, {"position_um": c.geometry["position_um"]},
                                   ann_id=f"{CANDIDATE}/{task}/{c.id}", label_set=cand_name)
            elif kind == "box":
                doc.add_annotation("box", c.cls, pid, {"min_um": c.geometry["min_um"], "max_um": c.geometry["max_um"]},
                                   ann_id=f"{CANDIDATE}/{task}/{c.id}", label_set=cand_name)
        all_clusters += clusters
    result.clusters[task] = all_clusters
    result.cluster_prov[task] = cprov
    result.report["tasks"][task] = {
        "kind": "objects", "candidate_set": cand_name, "authors": participants, "stats": stats,
        "candidate_overlap_voxels": overlap, "clusters": [c.summary() for c in all_clusters]}


def _log_of(inputs: list[AuthorInput], author: str) -> dict:
    for a in inputs:
        if a.author == author and "log" in a.params:
            return {"log": a.params["log"]}
    return {}


def _object_record(kind: str, p: MergeParams) -> dict:
    if kind in ("mask", "box"):
        return {"similarity": "iou", "threshold": p.iou_threshold}
    if kind == "point":
        return {"similarity": "distance_um", "point_radius_um": p.point_radius_um,
                "point_radius_factor": p.point_radius_factor}
    return {"similarity": "coverage", "threshold": p.polyline_threshold,
            "distance_voxels": p.polyline_distance_voxels}


# ----------------------------------------------------------------------------------------- review and accept (7, 8.2)


@dataclass(eq=False)
class Decision:
    """A reviewer's decision (a ``review.decide`` op, design 7.2).

    Semantic tasks: ``region`` (voxel slices on the grid; None = everywhere) and optional ``mask`` (bool, region shape)
    select voxels; ``choice`` is ``"candidate"`` (keep the rule's output, also where it is 0), ``"author"`` (take
    ``author``'s labels), ``"redraw"`` (``labels``: class ids or names, scalar or region-shaped; 0 erases),
    ``"unknown"`` or ``"ignore"``.

    Object tasks: ``cluster`` names the cluster; ``choice`` is ``"candidate"`` (the consensus geometry), ``"author"``
    (that author's member) or ``"reject"``."""

    choice: str
    region: tuple | None = None
    mask: np.ndarray | None = None
    author: str | None = None
    labels: np.ndarray | int | str | None = None
    cluster: str | None = None
    note: str = ""


def accept(result: MergeResult, task: str, *, reviewer: str, decisions: Sequence[Decision] = (),
           accept_hash: str | None = None, gold: bool = False, require_decided: bool = False,
           date: str | None = None) -> dict:
    """Add the accepted ``<task>`` set to ``result.doc``: the candidate plus the reviewer's decisions, applied in order.

    Records (all ``annotator=reviewer``, ``params.status = "accepted"``, ``params.accept = accept_hash`` when given,
    ``params.self_review``): ``consensus`` with ``params.method = "rule"`` (candidate kept, ``derived_from`` = the
    candidate record), ``"chose"`` (``derived_from`` = the chosen author's records) and ``"redrawn"`` (``derived_from``
    = the reviewer's own ``human`` record). ``gold=True`` refuses a reviewer with an author layer in the view (any
    task); otherwise self-review is allowed and recorded. Undecided conflicts stay unlabeled (counted in the summary)
    unless ``require_decided``, which refuses them. Returns a summary dict.

    Atomic (issue #127): the accepted set, its provenance records and its annotations are built on a staged copy of the
    document's tables and published to ``result.doc`` only after every decision and the validation (structure and deep)
    succeeded. A refused acceptance leaves the document as it was (same content hash, no ``<task>`` set), so a corrected
    retry works.

    A self-reviewed acceptance (``params.self_review``) is fine for local review and training targets, but never gold:
    :func:`gold_problems` refuses it, with the other checks of the design's gold gate (M6)."""
    doc = result.doc
    if not reviewer:
        raise MergeError("accept: reviewer required")
    if task in doc.label_sets:
        raise MergeError(f"accept: label set {task!r} exists")
    self_review = reviewer in result.authors  # any author layer of the view, not only of this task (design 7.1)
    if gold and self_review:
        raise MergeError(f"accept: reviewer {reviewer!r} has an author layer in this view; "
                         "gold views need a third person")
    date = date or _today()
    base = {"status": ACCEPTED, "self_review": self_review}
    if accept_hash is not None:
        base[ACCEPT_PARAM] = accept_hash
    if task in result.candidate_prov:
        run = _accept_semantic
    elif task in result.clusters:
        run = _accept_objects
    else:
        raise MergeError(f"accept: no candidate for task {task!r}")
    staged = _staged(doc)
    summary = run(dataclasses.replace(result, doc=staged), task, reviewer, list(decisions), base, require_decided, date)
    errs = validate(staged.to_dict()) + validate_deep(staged)
    if errs:
        raise SchemaError(errs)
    _publish(staged, doc)
    return summary


_TABLES = ("label_sets", "provenance", "annotations")


def _staged(doc: LabelDocument) -> LabelDocument:
    """A copy of ``doc`` with its own label set, provenance and annotation tables (the records and arrays in them are
    shared, and an acceptance only adds entries): what :func:`accept` builds on before it publishes."""
    out = copy.copy(doc)
    for t in _TABLES:
        setattr(out, t, dict(getattr(doc, t)))
    return out


def _publish(staged: LabelDocument, doc: LabelDocument) -> None:
    """Add the entries ``staged`` has and ``doc`` has not to ``doc``, in their order."""
    for t in _TABLES:
        old = getattr(doc, t)
        for k, v in getattr(staged, t).items():
            if k not in old:
                old[k] = v


class _Records:
    """Lazily created provenance records of one acceptance."""

    def __init__(self, result: MergeResult, task: str, reviewer: str, base: dict, date: str):
        self.result, self.task, self.reviewer, self.base, self.date = result, task, reviewer, base, date
        self.cache: dict = {}

    def get(self, method: str, derived_from: list[int], **extra) -> int:
        key = (method, tuple(derived_from), tuple(sorted(extra.items())))
        if key not in self.cache:
            self.cache[key] = _add_prov(
                self.result.doc, "consensus", annotator=self.reviewer, date=self.date, derived_from=list(derived_from),
                params={**self.base, "method": method, **extra})
        return self.cache[key]

    def reviewer_human(self) -> int:
        if "human" not in self.cache:
            self.cache["human"] = _add_prov(self.result.doc, "human", annotator=self.reviewer, date=self.date,
                                                                 tool=REVIEW_TOOL, params={"task": self.task})
        return self.cache["human"]

    def redrawn(self) -> int:
        return self.get("redrawn", [self.reviewer_human()])

    def chose(self, author: str, prov_ids: np.ndarray) -> int:
        """The record of voxels taken from ``author``'s set: ``derived_from`` lists the author's (non-weak) records
        behind the chosen voxels only, ``prov_ids``, not every record of the set."""
        ids = set(np.unique(np.asarray(prov_ids)).tolist())
        weak = _weak_ids(self.result.doc)
        return self.get("chose", sorted(int(i) for i in ids - {0} - weak), author=author)


def _author_set(result: MergeResult, task: str, author: str | None) -> str:
    sets = result.author_sets.get(task, {})
    if author not in sets:
        raise MergeError(f"decision: {author!r} is not an author of task {task} ({sorted(sets)})")
    return sets[author]


def _accept_semantic(result, task, reviewer, decisions, base, require_decided, date) -> dict:
    doc = result.doc
    cand = doc.label_sets[candidate_set_name(task)]
    recs = _Records(result, task, reviewer, base, date)
    rule = recs.get("rule", [result.candidate_prov[task]])
    acc = doc.add_label_set(task, task, cand.labels.chunks)
    for key, ch in cand.labels.data.items():
        acc.labels.data[key] = ch.copy()
        acc.prov.data[key] = np.where(ch > 0, rule, 0).astype(np.uint16)
    from_task = result.report["tasks"][task]["derived_task_from"] or task
    lut = derivation_lut(from_task, task) if from_task != task else None
    weak = sorted(_weak_ids(doc))
    decided = SparseLabelArray(doc.volume.shape, cand.labels.chunks, "uint8")
    for d in decisions:
        if d.cluster is not None:
            raise MergeError("decision: 'cluster' is for object tasks")
        region = _norm_region(d.region, doc.volume.shape)
        rshape = tuple(r.stop - r.start for r in region)
        m = np.ones(rshape, bool) if d.mask is None else np.broadcast_to(np.asarray(d.mask, bool), rshape)
        if d.choice == "candidate":
            vals, pid = cand.labels.get(region), rule
        elif d.choice == "author":
            sname = _author_set(result, from_task, d.author)
            ls = doc.label_sets[sname]
            vals, pr = ls.labels.get(region), ls.prov.get(region)
            vals = np.where(np.isin(pr, weak), 0, vals).astype(np.uint8)
            used = pr[m & (vals > 0)]  # the author's records behind the voxels this decision takes
            vals = lut[vals] if lut is not None else vals
            pid = recs.chose(d.author, used) if used.size else 0  # nothing of theirs here: no record
        elif d.choice in ("redraw", "unknown", "ignore"):
            if d.choice == "redraw":
                if d.labels is None:
                    raise MergeError("decision 'redraw': labels required")
                lab = d.labels
                vals = np.broadcast_to(np.asarray(class_id(lab) if isinstance(lab, str) else lab), rshape)
            else:
                vals = np.full(rshape, UNKNOWN if d.choice == "unknown" else IGNORE)
            vals = np.asarray(vals)
            bad = set(np.unique(vals[m]).tolist()) - _allowed_ids(task) - {0}
            if bad:
                raise MergeError(f"decision: classes {sorted(bad)} not allowed in task {task}")
            vals = vals.astype(np.uint8)
            pid = recs.redrawn()
        else:
            raise MergeError(f"decision: unknown choice {d.choice!r} for a semantic task")
        acc.labels.set(region, vals, mask=m)
        acc.prov.set(region, np.where(vals > 0, pid, 0).astype(np.uint16), mask=m)
        decided.set(region, 1, mask=m)
    undecided = 0
    for key, st in result.status[task].data.items():
        dch = decided.data.get(key)
        open_ = st == STATUS_CONFLICT
        if dch is not None:
            open_ &= dch == 0
        undecided += int(open_.sum())
    if require_decided and undecided:
        raise MergeError(f"accept: {undecided} conflict voxels of {task} are undecided")
    methods: dict[str, int] = {}
    for ch in acc.prov.data.values():
        for v, n in zip(*np.unique(ch[ch > 0], return_counts=True)):
            meth = doc.provenance[int(v)].params.get("method", "redrawn")
            methods[meth] = methods.get(meth, 0) + int(n)
    return {"task": task, "set": task, "reviewer": reviewer, "self_review": base["self_review"],
            "accept": base.get("accept"), "decisions": len(decisions), "undecided_conflict_voxels": undecided,
            "voxels_by_method": dict(sorted(methods.items()))}


def _accept_objects(result, task, reviewer, decisions, base, require_decided, date) -> dict:
    doc = result.doc
    clusters = {c.id: c for c in result.clusters[task]}
    chosen: dict[str, Decision] = {}
    for d in decisions:
        if d.cluster not in clusters:
            raise MergeError(f"decision: unknown cluster {d.cluster!r} in task {task}")
        if d.choice not in ("candidate", "author", "reject"):
            raise MergeError(f"decision: unknown choice {d.choice!r} for an object task")
        chosen[d.cluster] = d
    recs = _Records(result, task, reviewer, base, date)
    acc = doc.add_label_set(task, task, doc.label_sets[candidate_set_name(task)].labels.chunks)
    counts = {"rule": 0, "chose": 0, "rejected": 0}
    undecided = overlap = 0
    for cid, c in clusters.items():
        d = chosen.get(cid)
        if d is None:
            if c.status == CANDIDATE_STATUS:
                d = Decision("candidate", cluster=cid)
            else:
                undecided += int(c.status != SINGLE)
                continue
        if d.choice == "reject":
            counts["rejected"] += 1
            continue
        if d.choice == "candidate":
            if c.geometry is None:
                raise MergeError(f"decision: cluster {cid} has no consensus geometry; choose an author's member")
            pid = recs.get("rule", [result.cluster_prov[task][cid]], cluster=cid)
            kind, geom, cls = c.kind, c.geometry, c.cls
            counts["rule"] += 1
        else:
            mem = [m for m in c.members if m.author == d.author]
            if not mem:
                raise MergeError(f"decision: cluster {cid} has no member by {d.author!r}")
            m = mem[0]
            pid = recs.get("chose", [int(m.prov)], cluster=cid, author=m.author, object=m.id)
            kind, cls = m.kind, m.cls
            geom = {"voxels": m.voxels, "position_um": None if m.point_um is None else m.point_um.tolist(),
                    "min_um": None if m.box_um is None else m.box_um[0].tolist(),
                    "max_um": None if m.box_um is None else m.box_um[1].tolist(),
                    "points_um": None if m.points_um is None else m.points_um.tolist(), "radius_um": m.radius_um}
            counts["chose"] += 1
        aid = f"accepted/{task}/{cid}"
        if kind == "mask":
            region, mk = _voxels_region(geom["voxels"], doc.volume.shape)
            free = mk & (acc.labels.get(region) == 0)
            overlap += int(mk.sum() - free.sum())  # voxels already taken by an earlier accepted object
            if free.any():
                doc.add_instance(task, region, cls, pid, free)
        elif kind == "point":
            doc.add_annotation("point", cls, pid, {"position_um": geom["position_um"]}, ann_id=aid, label_set=task)
        elif kind == "box":
            doc.add_annotation("box", cls, pid, {"min_um": geom["min_um"], "max_um": geom["max_um"]}, ann_id=aid,
                               label_set=task)
        else:
            g = {"points_um": geom["points_um"]}
            if geom.get("radius_um"):
                g["radius_um"] = geom["radius_um"]
            doc.add_annotation("polyline", cls, pid, g, ann_id=aid, label_set=task)
    if require_decided and undecided:
        raise MergeError(f"accept: {undecided} clusters of {task} are undecided")
    return {"task": task, "set": task, "reviewer": reviewer, "self_review": base["self_review"],
            "accept": base.get("accept"), "decisions": len(decisions), "undecided_clusters": undecided,
            "objects_by_method": counts, "overlap_voxels": overlap}


# ----------------------------------------------------------------------------------------- gold eligibility (9, M6)


class GoldError(MergeError):
    """A document whose accepted set may not enter the gold set; ``problems`` lists every reason."""

    def __init__(self, problems: list[str]):
        self.problems = list(problems)
        super().__init__("not gold-eligible: " + "; ".join(self.problems))


def _accept_op_hash(op: Mapping) -> str:
    return hashlib.sha256(canonical_json(dict(op)).encode()).hexdigest()


def _set_prov_ids(doc: LabelDocument, task: str) -> set[int]:
    """Provenance ids behind the accepted set ``task``: its voxels (semantic) or instances, and its annotations."""
    ls = doc.label_sets[task]
    ids: set[int] = set()
    if ls.kind == "semantic":
        for ch in ls.prov.data.values():
            ids.update(np.unique(ch).tolist())
    else:
        ids.update(int(r["prov"]) for r in ls.instances.values())
    ids.update(a.prov for a in doc.annotations.values() if a.label_set == task)
    return ids - {0}


def gold_problems(doc: LabelDocument, task: str, *, manifest: Mapping, accept_op: Mapping | None = None,
                  verify_signature=None) -> list[str]:
    """Why the accepted ``task`` set of a merged ``doc`` may not enter the gold set; an empty list means it may.

    Local review and training use the accepted set as it is (:func:`allineate.labels.evaluation_labels`, also with a
    self-reviewed acceptance). The gold set needs more (design #25, sections 7.1, 8.3 check 5 and 9.7; step M6):

    1. **Manifest entry**: ``manifest["entries"]`` has an entry with this ``doc_id`` and ``task`` whose
       ``content_hash`` is the document's (:meth:`~allineate.labels.LabelDocument.content_hash`). A document changed after
       it was listed is refused.
    2. **Only accepted records**: the set ``task`` exists, and every voxel, instance and annotation in it comes from a
       consensus record a reviewer accepted (``params.status == "accepted"``); strict evaluation passes.
    3. **Independent, authorized reviewer**: the acceptance records name one reviewer, the entry's ``reviewer``, who is
       in ``manifest["reviewers"]`` (``[{"id", "key"}]``), whose acceptance is not ``self_review``, and who has no
       author layer (``<task>__<id>``) and no ``human`` record in the document other than their review records.
    4. **Signed decision**: every acceptance record cites the entry's ``accept`` hash (``params.accept``);
       ``accept_op`` is that ``review.accept`` op (SHA-256 of its canonical JSON equals the hash), names this ``task``
       and the reviewer's ``key`` from the manifest; and ``verify_signature(accept_op)`` returns True.

    Signature verification (ECDSA P-256 over the op, with the replay of the signed logs: design step M5) is not
    implemented yet. Without ``verify_signature`` check 4 always fails, so **no merged document is gold-eligible
    today**; the other checks run either way, so the reasons are complete. Who maintains the reviewers list is an open
    decision (design section 11).
    """
    out: list[str] = []
    entries = [e for e in (manifest.get("entries") or []) if e.get("doc_id") == doc.doc_id and e.get("task") == task]
    entry = entries[0] if len(entries) == 1 else None
    if entry is None:
        out.append(f"the manifest has {len(entries)} entries for document {doc.doc_id!r} and task {task!r} "
                   "(one required)")
    elif entry.get("content_hash") != doc.content_hash():
        out.append("the document's content hash differs from its manifest entry (changed after it was listed)")
    if task not in doc.label_sets or SEP in task:
        return out + [f"no accepted set {task!r} in the document"]
    try:
        evaluation_labels(doc, task, strict=True)
    except SchemaError as e:
        out.append(f"strict evaluation refuses the set: {e}")
    recs = [doc.provenance[i] for i in sorted(_set_prov_ids(doc, task)) if i in doc.provenance]
    acc = [r for r in recs if is_accepted_consensus(r)]
    if len(acc) != len(recs):
        out.append(f"{len(recs) - len(acc)} provenance records behind the set are not accepted consensus records")
    reviewers = {r.annotator for r in acc}
    if len(reviewers) != 1:
        return out + [f"the acceptance records name {len(reviewers)} reviewers (one required)"]
    reviewer = reviewers.pop()
    listed = {str(r.get("id")): r for r in (manifest.get("reviewers") or []) if isinstance(r, Mapping)}
    if entry is not None and entry.get("reviewer") != reviewer:
        out.append(f"the manifest entry names reviewer {entry.get('reviewer')!r}, the acceptance {reviewer!r}")
    if reviewer not in listed:
        out.append(f"reviewer {reviewer!r} is not in the manifest's reviewers list")
    if any(r.params.get("self_review", True) for r in acc):
        out.append(f"self-review: reviewer {reviewer!r} accepted a view with their own author layer (fine for local "
                   "review, never for gold)")
    authors = {parse_set_name(n)[1] for n in doc.label_sets if SEP in n} - {CANDIDATE}
    authors |= {p.annotator for p in doc.provenance.values() if p.source == "human" and p.tool != REVIEW_TOOL}
    if reviewer in authors:
        out.append(f"reviewer {reviewer!r} is also an author in this document (gold needs a third person)")
    cited = {r.params.get(ACCEPT_PARAM) for r in acc}
    want = entry.get("accept") if entry is not None else None
    if cited != {want} or not want:
        out.append("unsigned acceptance: the acceptance records do not all cite the manifest entry's review.accept "
                   "hash")
    elif accept_op is None or _accept_op_hash(accept_op) != want:
        out.append("unsigned acceptance: no review.accept op with the cited hash")
    elif accept_op.get("op") != "review.accept" or accept_op.get("task") != task or (
            reviewer in listed and accept_op.get("key") != listed[reviewer].get("key")):
        out.append("the review.accept op does not name this task and the reviewer's key from the manifest")
    elif verify_signature is None:
        out.append("unsigned acceptance: signature verification (design step M5) is not implemented yet, so no "
                   "acceptance can be verified as signed")
    elif not verify_signature(accept_op):
        out.append("the review.accept op's signature does not verify")
    return out


def gold_labels(doc: LabelDocument, task: str, region=None, *, manifest: Mapping, accept_op: Mapping | None = None,
                verify_signature=None) -> np.ndarray:
    """The accepted ``task`` set as gold truth: :func:`gold_problems` must return nothing (else :class:`GoldError`),
    then :func:`allineate.labels.evaluation_labels` with ``strict=True``."""
    problems = gold_problems(doc, task, manifest=manifest, accept_op=accept_op, verify_signature=verify_signature)
    if problems:
        raise GoldError(problems)
    return evaluation_labels(doc, task, region, strict=True)


# ----------------------------------------------------------------------------------------- crop to a bank view (9.1)


def crop_to_view(doc: LabelDocument, view: VolumeRef, *, doc_id: str | None = None) -> LabelDocument:
    """A new document on ``view``'s grid (for example a snapshot-bank view, with its ``snapshot_id``) holding the labels
    of ``doc`` inside it: label sets resampled by nearest neighbor (the same voxels when the grids align), the
    annotations that intersect the view, instance table entries still present or linked, and the provenance table.
    Version and history are not copied: the result is a new derived document (``doc_id`` default:
    ``<doc_id>-crop``)."""
    out = resample_document(doc, view, doc_id=doc_id or f"{doc.doc_id}-crop")
    out.version, out.history = None, []
    org, vs, shp = _vol_arrays(view)
    lo, hi = org, org + vs * shp
    keep = {}
    for aid, a in out.annotations.items():
        g = a.geometry
        if a.type == "point":
            pts = np.atleast_2d(g["position_um"])
        elif a.type == "polyline":
            pts = np.asarray(g["points_um"], float)
        elif a.type == "box":
            pts = np.array([g["min_um"], g["max_um"]], float)
        else:
            pts = polygon_points(g)
        a_lo, a_hi = pts.min(0), pts.max(0)
        if np.all(a_lo < hi) and np.all(a_hi >= lo):
            keep[aid] = a
    out.annotations = keep
    for name, ls in out.label_sets.items():
        if ls.kind != "instance":
            continue
        present = set()
        for ch in ls.labels.data.values():
            present.update(np.unique(ch).tolist())
        linked = {a.instance for a in keep.values() if a.label_set == name and a.instance is not None}
        ls.instances = {k: v for k, v in ls.instances.items() if k in present or k in linked}
    errs = validate(out.to_dict()) + validate_deep(out)
    if errs:
        raise SchemaError(errs)
    return out

# Label schema (v1.0.0)

Status: proposed in PR for issue #10, 2026-12-15. Library: `src/hwseg/labels.py`; tests: `tests/test_labels.py`.
QA protocol: [QA.md](QA.md). Pseudo-label decision: [DECISION-pseudo-labels.md](DECISION-pseudo-labels.md).

## Why the schema looks like this

There is no dense ground truth for DANDI 000108. Labels come from two kinds of source:

- **Human labels**: points, polygons, boxes and painted voxels made in the viewer (issues on MicroDraw, drawing and
  voxel painting), and consensus labels adjudicated from them.
- **Weak labels**: pseudo-labels from reference models (Cellpose, StarDist, cellfinder, VesselBoost, our own trained
  models) and hand-written programs (the pilot transformer programs, thresholds).

Agreement between pipelines (e.g. Cellpose vs StarDist, a model vs the pilot programs, a model vs pseudo-labels) is
**consistency, not validation**. It shows that two methods behave alike, not that either one is right. Accuracy claims
are made only against human labels in the gold set ([QA.md](QA.md)). So the schema carries provenance on every label,
and the library separates training targets from evaluation truth.

Human labels are sparse: most voxels are never looked at. So "not annotated" (0) is different from "background"
(an annotator confirmed there is nothing of interest).

## Classes

Class ids are stable across schema versions with the same major version. Id 0 is not a class.

| id | name | kind | parent | meaning |
|---:|---|---|---|---|
| 0 | (unlabeled) | none | | Not annotated. Default value of every array. Never trained on, never evaluated. |
| 1 | background | special | | Confirmed: none of the foreground classes of this label set is here. |
| 2 | nucleus_soma | instance | tissue | A cell nucleus or soma; one instance per cell. |
| 3 | vessel_segment | instance | tissue | A blood-vessel segment between branch points (centreline polylines, optional radius). |
| 4 | tissue | semantic | | Any tissue, vs. mounting medium or empty slide. |
| 5 | cortex | semantic | tissue | Cerebral cortex (grey matter), layer not specified. |
| 6 | white_matter | semantic | tissue | White matter. |
| 7-12 | layer_1 ... layer_6 | semantic | cortex | Cortical layers I-VI. |
| 254 | unknown | special | | Looked at, could not decide. Excluded from loss and from metrics, but counted in QA. |
| 255 | ignore | special | | Excluded region: artefact, strip seam, fold, bubble, out-of-focus. Excluded from loss and metrics. |

The hierarchy is explicit (`ancestors("layer_3") == ["cortex", "tissue"]`): a layer label implies cortex and tissue,
so a coarse task can be trained from fine labels, never the other way round.

## Tasks and label sets

A document holds any number of named *label sets*. Each has a *task*, which fixes its kind and allowed classes:

| task | kind | allowed classes |
|---|---|---|
| cells | instance | background, nucleus_soma, unknown, ignore |
| vessels | instance | background, vessel_segment, unknown, ignore |
| tissue | semantic | background, tissue, unknown, ignore |
| regions | semantic | background, cortex, white_matter, unknown, ignore |
| layers | semantic | background, layer_1..layer_6, white_matter, unknown, ignore |

Tasks overlap in space on purpose: a voxel can be a nucleus (cells), cortex (regions) and layer III (layers) at once.
One label set per task avoids a single exclusive label map that could not express that.

Label set names use letters, digits, `_` and `-`, 1 to 64 characters (`SET_NAME_MAX`). Project files use set names as
path segments with the same limit, so every valid document can be saved in one; `validate` and `add_label_set` refuse
longer names (issue #130).

- **Semantic** sets: `labels` is a uint8 array of class ids; `prov` is a uint16 array of provenance ids, voxel by voxel.
  Every labelled voxel has a provenance id, and unlabelled voxels have none (checked by `validate_deep`).
- **Instance** sets: `labels` is a uint32 array of instance ids; an *instance table* maps each id to
  `{"class": name, "prov": id}`. Background, unknown and ignore regions in instance sets are instances of those classes.

## Ignore regions

Two mechanisms, both excluded from losses (weight 0) and from evaluation:

1. Voxels of class `ignore` (255) or `unknown` (254) in any label set.
2. Vector `box` or `polygon` annotations of class `ignore`, which can be burned into a set with
   `rasterize_annotation`.

A human `ignore` also blocks weak labels at that voxel when documents are merged for training (`merge_for_training`).

## Vector annotations

Annotations are in physical micrometres (axes `zyx`, relative to the volume's `origin_um`), so they stay valid across
pyramid levels. Types:

| type | geometry |
|---|---|
| point | `position_um: [z, y, x]` (cell centres, seeds) |
| polyline | `points_um: [[z, y, x], ...]` (>= 2), optional `radius_um` (vessel centrelines) |
| polygon | `plane: {axis: z|y|x, position_um}`, `vertices_um: [[a, b], ...]` (>= 3, in the other two axes, in order). MicroDraw polygons map here. |
| box | `min_um`, `max_um` (`min < max` per axis) |

Each annotation has `id`, `type`, `class`, `prov`, optional `label_set` + `instance` (link to a voxel instance) and
free-form `properties`.

**Erase outlines.** `properties.mode` is `"add"` (default) or `"subtract"`. A `subtract` polygon or box records an
erase: the annotator removed labels inside it, and `class` names the class that was selected while erasing. It is
not a label of that class. `rasterize_annotation` erases with it (sets the voxels to 0) instead of painting its class.
Other consumers that burn annotations must do the same, or skip `subtract` annotations. Do not paint them. The
viewer's freehand tracing (issue #21) writes these outlines with `properties = {"mode", "tool": "trace", "level",
"params"}`. The painted voxels in the label set are the result after every add and subtract, so a consumer that only
reads the arrays needs no special handling.

## Provenance

Every label points to a provenance record:

| field | required | notes |
|---|---|---|
| id | yes | 1..65535 (stored in uint16 `prov` arrays) |
| source | yes | `human`, `consensus`, `pseudo` (model output) or `program` (hand-written program) |
| date | yes | ISO 8601 date or date-time |
| annotator | human, consensus | person or agent id (pseudonymous ids are fine); for consensus, the adjudicator |
| tool, tool_version | pseudo, program | e.g. `cellpose` / `3.0.10`, `hwseg.hier_programs.cells` / git sha |
| confidence | no | number in [0, 1]: the annotator's own rating, or a calibrated model score. Absent = not stated. |
| params | no | tool parameters (diameter, thresholds, model weights id) |
| derived_from | no | provenance ids a consensus label was adjudicated from |
| notes | no | free text |

`pseudo` and `program` are *weak* sources. See [DECISION-pseudo-labels.md](DECISION-pseudo-labels.md) for how they
may be used.

## Volume reference

`volume` names the grid that label arrays index: `shape` (z, y, x voxels), `voxel_size_um`, `origin_um`, `level`
(pyramid level), `dandiset`, `asset` (DANDI path or id), and optionally `snapshot_id` (a view id in the snapshot bank,
issue #8). Arrays in one document all share this shape.

## Files

### JSON form (in memory, and inside the project file)

```json
{
  "schema": "hwseg.labels", "schema_version": "1.0.0", "doc_id": "...",
  "volume": {"shape": [z, y, x], "voxel_size_um": [...], "origin_um": [...], "level": 3, "dandiset": "000108", "asset": "..."},
  "classes": {"1": "background", "2": "nucleus_soma", ...},
  "provenance": [{"id": 1, "source": "human", "annotator": "a1", "date": "2026-12-15", "confidence": 0.9}, ...],
  "label_sets": {
    "regions": {"task": "regions", "kind": "semantic", "labels": ARRAY, "prov": ARRAY},
    "cells":   {"task": "cells", "kind": "instance", "labels": ARRAY, "instances": {"1": {"class": "nucleus_soma", "prov": 1}}}
  },
  "annotations": [{"id": "a000001", "type": "point", "class": "nucleus_soma", "prov": 1, "geometry": {...}}],
  "version": {"number": 2, "content_hash": "sha256...", "parent": "sha256...", "author": "...", "date": "...", "message": "..."},
  "history": [ {version 1 record} ]
}
```

`ARRAY` is sparse: `{"shape", "chunks", "dtype", "encoding": "zlib+base64", "byteorder": "little", "fill_value": 0,
"data": {"i.j.k": {"data": base64(zlib(C-order bytes)), "sha256": hash of the raw bytes}}}`. Only non-empty chunks
are stored; chunk keys follow the zarr v2 convention, so each one maps to a zarr chunk file.

### Directory store (on ORCD, in git for small sets)

```
<name>.labels/
  labels.json         manifest: everything except annotations; per array the chunk list with sha256 per chunk
  annotations.json    the annotation list, canonical JSON (sorted keys, one field per line)
  arrays/<set>/labels zarr v2 array (DirectoryStore, "." separator, empty chunks not written)
  arrays/<set>/prov   zarr v2 array (semantic sets only)
```

Both JSON files are written canonically, so `git diff` shows which annotations, provenance records and chunks
changed. `read_store` refuses a store whose chunk files disagree with the manifest hashes.

### Project file (issue #22)

`to_project(doc, view_state=..., model_runs=...)` returns a JSON dict `{"schema": "hwseg.project",
"schema_version": "0.1.0", "created", "created_by", "sources", "neuroglancer_state", "model_runs", "labels": <JSON
form>}`; `from_project` is the inverse. The project-file issue owns the outer schema; this module only fixes the
`labels` part.

## Versions and diffs

- `commit(doc, author, message)` records a version: `content_hash` is the sha256 of the canonical JSON content
  (version and history excluded), `parent` is the previous version's hash, `number` increments. `verify_version`
  checks the content still matches and the chain is unbroken.
- `diff(a, b)` reports added, removed and changed provenance records, annotations and instances, and per label set the
  changed chunks, the number of changed voxels and the class transitions (`"cortex->white_matter": 50`).

## Compatibility

- Same major version: readable. A newer minor or patch version is accepted; unknown top-level keys are kept under
  `extra` and written back.
- Different major version: refused with a `SchemaError`. Class ids never change meaning within a major version; new
  classes take new ids.
- Validation is hand-written (`validate` for structure, `validate_deep` for decoded arrays); no jsonschema dependency.

## Conventions added in 1.1.0 (annotation merge, issue #25)

Status: proposed with the annotation-merge design ([ANNOTATION-MERGE.md](../design/ANNOTATION-MERGE.md), sections 4.1
and 8.2), not yet adopted by the annotation lead (the design's question 5 asks whether to keep the coverage convention
or prefer a dedicated annotation type later). These conventions add no field and change no validation (the set-name
length limit above applies to every document), so a 1.0.0 reader reads such documents unchanged. `hwseg.labels` still
writes `schema_version` 1.0.0.
`hwseg.merge` reads and writes the conventions.

### Coverage regions

A `box` or `polygon` annotation of class `background` with `properties.complete = true` means "every object of this
task inside this region is annotated". It records where an annotator looked, which points and polylines cannot show by
themselves. When two annotators are compared, an object that one drew and the other did not counts as a miss only
inside both annotators' coverage; elsewhere it is single-annotator, not a disagreement.

- The task is the task of the annotation's `label_set`, or else `properties.task` (a task name). A coverage region
  without a task counts for no task.
- `properties.mode = "subtract"` (an erase outline) is never a coverage region.
- The labeled voxels of a task's label sets are coverage too, `background`, `unknown` and `ignore` included (instance
  sets store those as instances). Labels from weak sources (`pseudo`, `program`) are not.

```json
{"id": "a000042", "type": "box", "class": "background", "prov": 3,
 "geometry": {"min_um": [0, 100, 100], "max_um": [40, 300, 300]},
 "properties": {"complete": true, "task": "cells"}}
```

### Label set names in merged documents

A merged document holds one view and names its label sets `<task>__<role>`, with a double underscore. Task names
contain no double underscore, so the first `__` splits the name. The set's `task` field equals the part before it.

| label set | content |
|---|---|
| `<task>__<author>` | one annotator's labels on the merge grid; `<author>` is their pseudonymous user id (letters, digits, `_`, `-`; at most `64 - len(task) - 2` characters, 55 for `regions`, so the whole name fits the set-name limit) |
| `<task>__candidate` | the consensus computed by the merge rules, not reviewed |
| `<task>` | the result a reviewer accepted |

`candidate` is never an author id, and `hwseg.merge` refuses an author id whose `<task>__<author>` name would be longer
than 64 characters before it builds anything. Provenance: author sets keep the author's `human` records (`annotator` =
the user id); candidate and accepted sets use `consensus` records whose `params.status` is `"candidate"` or
`"accepted"`, with the rule and its parameters.

### Names in merged documents

Names live in one removable place, never in free text (issue #129). An author's `human` records carry
`params.identity = {"display_name": <self-asserted display name>, "annotator": <the input record's own annotator, when
it differs from the user id>}`; the record's `notes` and other `params` stay as the input had them. Signing records
(`params.key`, `sig`, `log`, `head`) are copied too. A save without names (the project file, #22) deletes
`params.identity`, makes every `annotator` and version or history `author` `"anonymous"`, and lists what it keeps:
free text (notes, version messages), the pseudonymous user ids in set names, and the signing records. Only an accepted `<task>` set can serve as evaluation truth. Candidate and author sets
never do. Inter-annotator agreement is computed from the author sets (design step M2, not built yet).

How `hwseg.labels` enforces this:

- `evaluation_labels(..., strict=True)`, the gold-set gate that `hwseg.evaluate.accuracy.truth_from_documents` uses,
  refuses a label set whose name contains `__` and any voxel whose provenance is a `consensus` record with a
  `params.status` other than `"accepted"`. A consensus record without `params.status` (written before 1.1.0) counts as
  not accepted. Without `strict`, those consensus voxels become 0 (not evaluated), as weak-source voxels do.
- `training_targets` gives a consensus record that is not accepted `PseudoLabelPolicy.unaccepted_consensus_weight`
  (default 0) instead of the consensus weight, so a candidate never trains as truth.
- Human records are truth as before, in a plain set outside a merge too; their author sets are refused by name.

`hwseg.merge.accept` adds the accepted set atomically: a refused acceptance leaves the document unchanged. An
acceptance by one of the authors (`params.self_review = true`, allowed outside gold mode) is truth for local review and
training. The gold set needs more: `hwseg.merge.gold_problems` / `gold_labels` require a manifest entry with the
document's content hash, only accepted records behind the set, one reviewer listed in the manifest who is not an author
and did not self-review, and a signed `review.accept` op whose hash the acceptance records cite (design section 9.7, step
M6). Signature verification (step M5) is not implemented yet, so no merged document passes that gate today.

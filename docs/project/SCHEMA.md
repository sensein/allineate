# Project file format (`allineate.project` 1.x)

A project file holds a viewer session: the view, model runs, label documents, data sources, Python code and who saved it
when. The user guide is [docs/user/PROJECT-FILE.md](../user/PROJECT-FILE.md). This page is the reference.

| | |
| --- | --- |
| Schema id | `allineate.project` |
| Version | `1.1.0` (semantic versioning, see [Versions](#versions)); 1.1.0 added Annotate's settings in `view.ui.annotate` and Review's queue in `review` |
| JSON Schema | [packages/annotate/schema/project-1.schema.json](../../packages/annotate/schema/project-1.schema.json) (draft 2020-12, for `project.json`) |
| Reader and writer, browser | `packages/annotate/src/project.ts` (built to `packages/app/site/project.js`), zip handling in `packages/annotate/src/zip.ts` |
| Reader and writer, Python | `src/allineate/project.py` (`python -m allineate.project info FILE`) |
| Label documents | `allineate.labels` 1.4.0 or later in 1.x, [docs/labels/SCHEMA.md](../labels/SCHEMA.md) |
| File name | `*.allineate.zip` (a plain ZIP: any unzip tool opens it) |

## Layout

```
project.json                                  the manifest (always the first entry)
labels/<name>/document.json                   a label document, its chunks moved out (one per label document)
labels/<name>/chunks/<set>/<array>/<i.j.k>    one zlib stream per non-empty chunk
code/<sha256 prefix>.py                       Python code of a model run
code/editor.py                                the Python panel's code (optional)
```

- Writers store entries without compression (method 0). The chunks are zlib streams already, and other entries are small.
  Readers also accept deflated entries (method 8), for files repacked by other tools.
- Entry names are `/`-separated segments of `[A-Za-z0-9._-]`, without `.` or `..` segments, a leading `/` or a
  trailing `/`. Directory entries are ignored. Duplicates, encryption, ZIP64, multi-disk archives and other compression
  methods are refused.
- Entries not referenced by the manifest are ignored, with a warning.

### Label documents

`labels/<name>/document.json` is the JSON form of a `allineate.labels` document (docs/labels/SCHEMA.md), with one change.
Each chunk record `{"data": <base64>, "sha256": ...}` becomes `{"file": "labels/<name>/chunks/<set>/<array>/<key>",
"sha256": ...}`, and the array's `encoding` is `zlib` instead of `zlib+base64`. The chunk entry holds the bytes the
base64 string decodes to. `sha256` is unchanged: the hash of the decompressed chunk, as in the JSON form.

Annotations stay in `document.json` as written. The tracing module's shapes (label schema 1.2) are annotations there: an
open line is a `polyline` with its `plane`, a polygon or freehand region a `polygon`, each with `properties` (`tool`
`trace`, `kind` `line`, `polygon` or `freehand`, `fill`, `mode` add or subtract, `level`, an outline `color` when set), a
`label` record (class list, ontology term or free text), `author` and `created`. Both readers count them
(`isTracedShape` in project.ts, `is_traced_shape` in project.py) for the save report and the summary.

Readers turn the document back into the JSON form exactly as it was written. Number literals are kept as written (`26.0`
stays `26.0`), so the document's `version.content_hash` still verifies in `allineate.labels`.

### Names

Saving without names (the page's "include names" off) changes exactly these fields:

| Field | Change |
| --- | --- |
| `created_by` (manifest) | `null` |
| every provenance `annotator` | `anonymous` |
| every annotation `author` (who drew a traced shape, label schema 1.2) | `anonymous` |
| every annotation `properties.edited_by` (who edited a shape loaded from a file, in files before issue #451) | `anonymous` |
| in every record of a shape (`properties.records`) and of the document (`records`, label schema 1.5.0): `by`, and of its history `author` and `from.annotator` (issue #451) | `anonymous` |
| provenance `params.identity` (display names and the input records' own annotators, written by `allineate.merge`) | removed (and `params` too, when nothing else is left in it) |
| provenance `params.exported_annotator` (where earlier merge drafts put the original annotator) | removed |
| `version.author` and every `history[].author` | `anonymous`, except `allineate.labels`: a version the library recorded when it read another form (a newer patch version of the label schema, issue #261) is not a person's |
| every `review.records[].reviewer` (manifest, 1.1.0) | `anonymous` |

Everything else stays as written, and the save report lists what may still identify someone (`report.kept`, shown as
"kept as written"): free text (provenance `notes`, version and history messages, the free-text labels of annotations,
counted as "free-text labels (N annotations)", and the names typed for single shapes, "names typed for N shapes"; the comments on shapes, "the texts of N comments on M shapes", while each `by` becomes `anonymous`), the pseudonymous author ids in the
label set names and shape ids of a merged document (`<task>__<id>`, `<id>/<shape>`), the notes of review decisions (listed as "the review: N decision
notes"), and signing records (provenance `params.key`, `sig`, `log`,
`head`), which signature checks need. Layer names, the title and code are not label fields and are not changed either.
`report.names` is true when any field in the table still holds a name.

Annotators and shape authors are part of the content the hash covers, so when the document's version held
(`allineate.labels.verify_version`), the writer records a new version: `number` + 1, `parent` the previous `content_hash`,
`author` `anonymous`, `date` the save's `created`, and the message "names removed when the project was saved". The previous
version moves to `history`. The document then still verifies, and the version chain continues. A version that did not hold
before (edits since the last commit) is left as it was. The browser computes the hash as `allineate.labels` does: SHA-256 of
the canonical JSON (sorted keys, one-space indent) without `version` and `history`, numbers as written, of the document as
it was written, with its own label schema version (`labelContentHash`, `labelVersionHolds`; `stored_hash`, `verify_stored`).
The page writes each label document in the form it was read, so a document of a newer patch version keeps its version;
`allineate.labels` records one when it reads that form (docs/labels/SCHEMA.md, "Versions and diffs").

The browser writes the tracing module's export as `trace`. A project it loaded keeps all its label documents: saving it
again writes every document under its own name, unchanged, and replaces only the one the page shows (`trace`, or else
the first) with the tracing module's export, under that document's name. The page asks before it leaves a document out
(issue #128). Brush painting (issue #21) will add edits to the same document, so project files will carry painted labels
without a format change.

## `project.json`

```json
{
 "schema": "allineate.project",
 "schema_version": "1.1.0",
 "created": "2026-12-16T15:04:05Z",
 "created_by": "annotator name or null",
 "app": {"name": "allineate", "url": "https://sensein.group/allineate/"},
 "view": {
  "ui": {"stain": "YO", "sub": "MITU01", "sample": "98", "mode": "slab", "model": "unet3d_tissue", "...": "..."},
  "neuroglancer": {"position": [], "layers": [{"name": "allineate regions (hierarchical)", "type": "segmentation", "source": "run:0"}]}
 },
 "sources": [{"zarr": "<uuid>", "dandiset": "000108", "sub": "MITU01", "stain": "YO", "sample": "98", "layers": ["..."]}],
 "model_runs": [
  {"layer": "allineate regions (hierarchical)", "params": {"kind": "hregions", "level": 3, "...": "..."}, "code": null},
  {"layer": "py: blobs", "params": {"kind": "py", "name": "blobs", "view": {}}, "code": {"entry": "code/1f2e....py", "sha256": "...", "bytes": 512}},
  {"layer": null, "params": {"model": "cellpose", "...": "..."}, "code": null}
 ],
 "labels": [{"name": "trace", "entry": "labels/trace/document.json"}],
 "editor_code": {"entry": "code/editor.py", "sha256": "...", "bytes": 300}
}
```

| Key | Meaning |
| --- | --- |
| `schema`, `schema_version` | `allineate.project` and `MAJOR.MINOR.PATCH`. |
| `created` | ISO 8601 date or date-time of saving. Self-asserted. |
| `created_by` | Who saved it (at most 200 characters), or `null` when names were left out. Self-asserted: there is no signature. |
| `app` | The writer (`{name, url?}`) or `null`. |
| `title` | Optional, at most 500 characters. |
| `view.ui` | The page's controls, as shared links store them (`ui` in `#s=`), with the modes UI's own keys: `app` (the mode shown) and `annotate` (label set, class, stroke, blind; in a project file also Annotate's other settings, see [Annotate's settings](#annotates-settings)). `image` names the files of an opened image and what is known per plane, with `align` (how it is laid on others) and `pixel` (its own pixel size); `views` says which planes are side by side and where each view looks. The page opens a loaded project in Review if `app` says so, else in Annotate (in Workbench when the panel code is placed). Loading never turns on "re-run when the view settles". |
| `view.neuroglancer` | The Neuroglancer state, minus the tracing module's own layers (`trace: <set>` and the `trace-*` outlines in `trace outlines`; the label document holds them). A layer backed by a model run has the source `run:<n>`, an index into `model_runs`. Raw `virtual/seg` URLs are refused. Our stitched slab keeps its `virtual/slab/<ids>` URL without a page token: writers drop the `<token>/` of `virtual/<token>/<kind>/` (issue #73), which belongs to the page that saved it; readers accept URLs with or without one, and the loading page puts in its own. |
| `sources` | The DANDI zarr assets the view reads (`zarr` UUID, or `url` / `asset`), with the layers that read them and descriptive fields from `assets.json`. A file on the person's computer has `computer: true`, `folder` (the folder's name), `asset` (its path in the folder), `size` and `digest`. |
| `model_runs[]` | `layer`: the view layer it backs, or `null` for a run kept for provenance only. `params`: the parameters the viewer's `SegmentationStore` computes the layer from (packages/core), without Python code. `code`: the Python code entry for `kind: "py"` runs, else `null`. `code_stripped: true`: saved without its code. Such a run backs no layer, and its layer was left out of the view. `params.kind: "shape-code"` with `layer: null`: `code` drafted shapes that a person kept (`properties.params.run.code_sha256` in the label document, equal to `params.code_sha256` and `code.sha256`). Each code is there once, and no reader runs it. The page takes only code for which the three agree and says how many others it left out. |
| `labels[]` | `{name, entry}`, with `name` matching `[A-Za-z0-9_-]{1,64}` and `entry` equal to `labels/<name>/document.json`. |
| label set names | `[A-Za-z0-9_-]{1,64}`: `SET_NAME_MAX` (64) in `allineate.labels`, `allineate.project` and project.ts, the limit `allineate.merge` keeps for `<task>__<author>` names (issue #130). |
| `editor_code` | The Python panel's code (`code/editor.py`), or `null`. |
| `review` | Optional (1.1.0): Review's queue and decisions with the slab they are for. See [Review's queue](#reviews-queue). |

A code reference is `{entry: "code/<name>.py", sha256: <64 hex>, bytes: <0..1 MiB>}`. Readers check the hash and that the
text is UTF-8. **Nothing in a project file is ever run on load.** A Python run's code waits in the viewer's review panel
(docs/user/PYTHON-REVIEW.md; approval per load, per code and per data scope: keyed by the SHA-256 of the code and the
source, level, box and planes its layers read), and editor code enters the editor only when the person puts it there from
the panel.

### Annotate's settings

Since 1.1.0 a project file keeps Annotate's settings in `view.ui.annotate`, so loading the file brings back the tracing
tools as they were. Shared links keep only the first four keys: the page applies the others from a project file only,
never from a link. Every key is optional, and a 1.0 file without them loads with the page's defaults for the missing ones.
The tool is not kept: Annotate always opens with Select, whether from a file, a link or the start page.

| Key | Value |
| --- | --- |
| `task` | The label set: a string of at most 40 characters (`tissue`, `regions`, `layers` and the like). |
| `cls` | The class drawn with: a whole number from 0 to 255. |
| `stroke` | `add` or `subtract`. |
| `blind` | `true` or `false`: model layers hidden while tracing. |
| `fill` | `true` or `false`: closed shapes painted as regions. |
| `simplify`, `smooth`, `edit_tol` | One of the tracing panel's choices: `simplify` 0, 0.5, 1 or 2 voxels; `smooth` 0, 1 or 2 passes; `edit_tol` 0.5, 1, 2 or 4 voxels. |
| `ontologies` | The ontologies the label search uses: `uberon,cl`, `uberon`, `cl` or `""` (free text only). |
| `label` | The label picked for new shapes, or `null`: a shape label as in [docs/labels/SCHEMA.md](../labels/SCHEMA.md) with `source` `ontology` or `text`. |
| `hidden` | Shape ids (`[A-Za-z0-9_./-]{1,128}`, at most 200,000; after a merge an id is `<author>/<id>`) the list of annotations hid when the file was saved. The page hides those of the loaded label document's shapes. |

Both readers check each key and leave out one that does not fit, with a warning such as
`a setting was left out (view.ui.annotate.simplify: one of [0,0.5,1,2])`. The rest of the file still loads. Keys neither
reader knows are kept. The annotator name stays in the browser tab (session storage) and the recent
labels in the browser (local storage); neither is part of the file.

### Review's queue

Since 1.1.0 a project file can keep Review's queue and decisions in `review`. It is what Review's **Export JSON** writes
(`allineate.review/1`, packages/app/src/modes/review.ts), without the export's `created` key:

| Key | Value |
| --- | --- |
| `schema` | `allineate.review/1`. |
| `slab` | The slab the queue is for: `sub`, `stain`, `sample`, `session` (names, at most 80 characters each), `mode` (`slab` or `strip`) and `strips`, the zarr ids of its strips (1 to 200 UUIDs). The positions are in the coordinates of these strips. |
| `queue_without_slab` | Optional, `true`: the queue came from a queue file that named no slab (made before #249), and the page put it on the slab on screen. |
| `items[]` | 1 to 1000 views: `id` (at most 80 characters, unique), `position` (the viewer's global voxel coordinates), optional `crossSectionScale` (positive) and `question` (at most 300 characters). |
| `records[]` | At most one per item, for the decided ones: `item` (an id of `items`), `decision` (`accept`, `reject` or `unsure`), `reasons` (at most 10 texts), `note` (at most 2000 characters), `reviewer` (self-asserted, at most 200 characters), `time` (ISO 8601), `view` (`position`, optional `crossSectionScale` and optional `image`, the image shown: `even`, `stored`, `seams` or `mixed`, when the decision was made) and `layers` (the visible layer names, at most 200). |

The page saves the queue when it has items. On load it puts the queue back only when the slab on screen has the same
strips, in any order, as `slab.strips`; otherwise it leaves the queue out and its note names the slab the queue is for,
as Review does for a queue file. Loading asks one question about unsaved work, before anything changes; it counts the
current review decisions when the file opens another slab or brings its own queue. Restored decisions count as saved.
Both readers check the queue (`reviewErrors` in project.ts, `review_errors` in project.py) and leave a broken one out with
a warning such as `the review queue was left out (review.records[0].decision: one of accept, reject, unsure required)`.
The rest of the file still loads. The page checks it once more against the open viewer: positions must have the viewer's
number of dimensions. `allineate.project.write_project` writes the queue back, and `allineate.project.write(review=...)` refuses
one that fails the check.

Rules a JSON Schema cannot express, which both readers check:

- each `run:<n>` source names an existing run whose `layer` is that layer's name, and each run with a `layer` has such a
  layer;
- layer names are unique;
- a `py` run that backs a layer has `code`;
- `params` has no `code` key;
- label documents: `allineate.labels` 1.4.0 or later in 1.x (an older one: the file is not opened, with the reason), semantic sets with `uint8` labels and `uint16` provenance, instance sets with
  `uint32` labels, array shapes equal to `volume.shape`, chunk keys `i.j.k` (whole numbers without leading zeros) inside
  the chunk grid, every chunk entry decompressing to exactly its size and matching its SHA-256. One spelling per chunk
  means a document decodes to at most its grid: `volume.shape` times the bytes per voxel of its arrays.

## Limits

Readers refuse files over these limits (`PROJECT_LIMITS` in project.ts, `LIMITS` in project.py, and for the label
documents `allineate.labels.LIMITS`). The label-document caps are checked before any chunk is decompressed; they also apply
to label files loaded on their own ([docs/labels/SCHEMA.md](../labels/SCHEMA.md#limits-on-files-from-others)), whose
size cap is the JSON cap below (64 MiB):

| Limit | Value |
| --- | --- |
| File size | 512 MiB |
| Entries | 50,000 |
| One uncompressed entry | 256 MiB |
| All uncompressed entries | 1 GiB |
| Compression ratio of a deflated entry | 1000:1 |
| `project.json`, each `document.json`, a 0.x JSON project | 64 MiB |
| Nesting of lists and objects in that JSON | 256 levels |
| Decoded label voxels | each document at most its grid; all documents together 256 MiB in the page, 2 GiB in `allineate` (checked before decompressing) |
| Label documents | 16 |
| Annotations per label document | 200,000 |
| Label sets per label document | 64 |
| Stored chunks per label document | 50,000 |
| Voxels in one chunk (declared chunk shape) | 256^3 |
| Provenance records per label document | 65,535 |
| Points of one polygon or polyline | 10,000 |
| Annotations in the view | 200,000 |
| Code entry | 1 MiB |
| Model runs | 64 |
| View layers | 100 |

## Versions

- **Same major version (1.x):** readable. A newer minor or patch version is accepted. Unknown keys are allowed
  everywhere and kept in the manifest a reader returns. `allineate.project.write_project` writes unknown top-level keys
  back. The page writes what it holds.
- **Newer major version:** refused with a message naming the version.
- **0.x (the single-JSON draft of `allineate.labels.to_project`, 0.1.0):** migrated on read to 1.0.0, with a warning.
  Its `neuroglancer_state` becomes `view.neuroglancer`, its `labels` become the document `labels`, and its
  `model_runs` become runs with `layer: null` (provenance only).
- A label file (`allineate.labels`) given as a project is refused with a pointer to "Load labels". The page's drop zone loads
  it as labels.

A change that old readers would misread (a key whose meaning changes, a new required key) needs a new major version and
a migration in both readers. Adding optional keys is a minor version. 1.1.0 added the optional Annotate settings and the optional review queue; a 1.0 reader keeps them as unknown keys.

## Python

```python
from allineate import project

p = project.read("session.allineate.zip")        # validated; raises project.ProjectError
p.manifest, p.view, p.model_runs, p.sources, p.created, p.created_by
p.labels                                         # {name: allineate.labels.LabelDocument}
p.label_json                                     # {name: JSON form, numbers as written}
p.code                                           # {entry: text}
p.run_params(0)                                  # parameters of run 0, code included for Python runs
p.neuroglancer_state(base="http://localhost:8000/")   # the view with run:<n> resolved to virtual/seg URLs
print("\n".join(p.summary()))

# a new file from a viewer state, or a project read earlier with changes
project.write("new.allineate.zip", neuroglancer=state, ui={}, labels={"pseudo": doc}, created_by="script")
project.write_project("out.allineate.zip", p, labels={**p.labels, "pseudo": doc})
```

`write_project` keeps the view, runs, code, sources, author and unknown top-level keys of `p`. `created` is the time of the
new save unless given. Files written by Python open in the viewer, and the reverse. The shared fixtures in
`tests/fixtures/project/` are read by both test suites (`packages/annotate/test/project.test.ts`, `tests/test_project.py`).
Regenerate them with `python scripts/make_project_fixtures.py` and `UPDATE_PROJECT_FIXTURES=1 npx vitest run packages/annotate`.

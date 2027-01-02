# Label schema (v1.6.0)

Status: proposed in PR for issue #10, 2026-12-15; 1.1.0 (vector shapes and label records, issue #145), 2026-12-20;
1.2.0 (labels from an ontology, a list or free text, issue #148), 2026-12-20; 1.3.0 (annotation-merge conventions, issue
#25), 2026-12-22; 1.4.0 (polygons with holes and several pieces, issue #152), 2026-12-24; 1.5.0 (the history of a shape,
issue #451), 2026-12-27; 1.6.0 (shapes on a tilted plane, issue #461), 2026-12-28. Label files older than 1.4.0 are not opened (Compatibility).
Library: `src/allineate/labels.py`; tests: `tests/test_labels.py`, `tests/test_trace.py`, `tests/test_merge_versions.py`,
`tests/test_shape_history.py`, `tests/test_tilted_planes.py`.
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
  The nuclei that a model found and a person kept as a whole in Annotate (issue #681) are instances of the task `cells` with one provenance record:
  source `pseudo`, tool `allineate.run`, the model as the version, and in `params` what a shape's `properties.params.run` has (below), with `objects` (how many),
  `covered_mm2` (the area of the image that the model looked at), `planes`, and `objects_left_out` when some were not kept. The page shows all instances of one record and one class as
  one entry. It has no entry of its own in the file, so the format is as before, and each nucleus has a number by which it can be corrected later.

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
| polyline | `points_um: [[z, y, x], ...]` (>= 2), optional `radius_um` (vessel centrelines); since 1.1.0 optional `plane: {axis, position_um}`, as a polygon's: every point then lies on that plane (an open line drawn on one plane) |
| polygon | `plane: {axis: z|y|x, position_um}`, `vertices_um: [[a, b], ...]` (>= 3, in the other two axes, in order); since 1.4.0 optional `rings_um: [[[a, b], ...], ...]`, see below. MicroDraw polygons map here. |
| box | `min_um`, `max_um` (`min < max` per axis) |

**Holes and pieces (1.4.0).** A polygon is one ring, `vertices_um`, and may have more in `rings_um` (at least one ring there, each of 3 vertices
or more, on the same plane). A place is inside the polygon when an **odd number of rings** go around it. So a ring inside another one is
a hole, a ring inside that hole is an island, and a ring beside the others is another piece.

- `vertices_um` is the outer ring of the largest piece. The order of the other rings and the direction of a ring mean nothing.
- Rings do not cross each other or themselves. This is a rule for whoever writes them; readers do not check it, and the odd number decides anyway.
- When a painted label set and an outline differ, **the voxels count**. The outline of painted voxels is an approximation: it is at most
  half a voxel away from their edge. That is half a voxel of the level that was painted (`volume.level`), which can be coarse: at 8 µm per voxel it is 4 µm.
- A hole is never stored as a second polygon with `properties.mode = "subtract"`. That records that somebody erased, and it would erase other labels too.
- A program that changes a polygon writes its `rings_um` back, changed with it or as they were. One that cannot handle rings leaves such a
  polygon unchanged: writing back `vertices_um` alone would fill the holes and drop the other pieces.

**Tilted planes (1.6.0, issue #461).** A picture beside an image can be cut at an angle to its own axes, such as an MRI in the plane of a slab. The
`plane` of a polygon or a polyline is then a point and two directions, not an axis and a position:

```json
"plane": {"point_um": [z, y, x], "a": [z, y, x], "b": [z, y, x]}
```

- `a` and `b` have length 1 and are at right angles (each to 1 part in a million). `[s, t]` in `vertices_um` and `rings_um` is the place `point_um + s a + t b`,
  so its numbers are micrometres along the plane. The points of a polyline are `[z, y, x]`, as always, and lie on the plane.
- **Fill:** a voxel is marked when the plane passes through it and its center, seen from across the plane, is inside the outline. The plane passes through
  it when the center is at most `(|n1| v1 + |n2| v2 + |n3| v3) / 2` from the plane (`n`: the direction across the plane; `v`: the voxel size). So
  the fill has no holes. On a plane across z, y or x this is the same as before.
- A plane across z, y or x is better written with `axis`: older readers open that.
- The box around such a shape is mostly empty, so it has a limit of its own: 2^29 voxels in one filled shape (`TILTED_BOX_VOXELS`).
- Only a document with such a plane is written as 1.6.0. Every other one is still written as 1.5.0.
- The page draws, shows and changes such shapes on a picture that stands beside an image and is cut at an angle, such as the MRI beside a slab or the template
  beside a section. A picture that
  is opened alone shows straight planes only: the page then says how many shapes lie on a tilted plane, and saves them unchanged.
- A plane across an axis that is written as a tilted one and lies exactly halfway between two layers can mark the other of the two.

Each annotation has `id`, `type`, `class`, `prov`, optional `label_set` + `instance` (link to a voxel instance) and
free-form `properties`. Since 1.1.0 it may also have:

| field | notes |
|---|---|
| label | a label record: `source` (`list`, `ontology` or `text`), `text` (what a person sees), and by source `list` (the list id; required for `list`), `term` (a CURIE; required for `ontology`), `iri`, `ontology`, `version`; optional `class` (a class id of the table above: the segmentation class the label drives). Absent: the label is the annotation's `class`. Since 1.2.0, see "Label records" below. |
| author | who drew it (the provenance record's `annotator` says who exported it) |
| created | when it was drawn, ISO 8601 date-time. When another shape has a later time (the clock of its computer was ahead), just after that: shapes are numbered in this order |

A 1.1 reader keeps annotation keys it does not know and writes them back.

**Label records (1.2.0, issue #148).** A label comes from one of three sources:

| source | what it is | fields |
|---|---|---|
| `list` | an item of a named list. The class palette of each label set (tissue, regions, layers) is a list whose id is the label set's name, and whose items are its classes. | `list` (the list id), `text`, `class` |
| `ontology` | a term of an ontology: UBERON (anatomy) and CL (cell types) for now, looked up in the EBI Ontology Lookup Service (OLS4) | `term` (the CURIE, e.g. `UBERON:0000956`), `iri` (e.g. `http://purl.obolibrary.org/obo/UBERON_0000956`), `ontology` (the OLS id, e.g. `uberon`), `version` (the ontology release the term was looked up in, e.g. `2026-11-05`), `text` (the term's label), optional `class` |
| `text` | free text, typed when nothing matched | `text`, optional `class`; it may be mapped to a term later (`term`, `iri`) |

The rules 1.2.0 adds: `term` is a CURIE (`PREFIX:LOCAL`); `iri` is an absolute http(s) IRI; an ontology label carries
`term`, `iri` and `ontology`; `text`, `list`, `term`, `ontology` and `version` are at most 256 characters and `iri` at most
2048. `class` links the label to a segmentation class, so that an ontology or free-text label can still drive the fill and
training targets; in the viewer it is the class selected when the shape was drawn.

The term's label and IRI are stored with the annotation, so a document (and a shared link) needs no network to show its
labels. Ontologies are never copied into this repository: the viewer fetches terms from OLS4 and keeps them in the
browser, and each label records the release it came from.

Labels are identified across documents by `allineate.labels.label_key(label)`: `term:<CURIE>` when the label has a term, else
`list:<list>:<text>` or `text:<text, lower case>`. Merges (#25, #63) key on it.

**Vector shapes (issue #145).** The viewer's tracing tools store every annotation as a shape bound to one plane of the
label grid. The vertices are the source of truth; the voxels in the label set are derived from the closed shapes with
fill on.

| shape (`properties.kind`) | annotation | fill |
|---|---|---|
| `line`: open, freehand or click-placed | `polyline` with `plane` | never |
| `polygon`: closed, click-placed vertices | `polygon` | `properties.fill` |
| `freehand`: closed, dragged | `polygon` | `properties.fill` |

A polygon with `fill: false` is an outline alone. It marks no voxels, and a merge does not count it as an object with an area
or as a coverage region. On a box, `fill` means nothing.

`properties.params.image` says which image was on screen when the shape was drawn (issue #273): `even` (even illumination),
`stored`, `seams` (the former seam correction of older links) or `mixed` (visible channels differ). `properties.params.places` says
where the strips of the slab lay (issue #295, [STRIPS.md](../models/STRIPS.md)): `corrected` and the version of the places (`corrected 3.4`),
`stated` (as the archive states them; also when it is absent) or `mixed`. `volume.places` says the same for a whole file, and files
at different places are not merged. `params` is free-form, so no version changes. Absent: not known, as in every shape drawn before.

`properties.params.beside` is there when the shape was drawn on a picture beside another image, such as the photo beside the stains (issue #461), or another image
of the same section or of the section next to it, or the template beside a section. Each such picture has a label document of its own, on its own grid.
Another image of a section takes the level of its pyramid that fits the zoom at its first shape, and `volume` states that `level`, its `shape`,
and its voxel size.
The template is another brain's or an average one, and a flat plane stands for the section in it: a place in it is approximate.
It records how the picture was shown: `asset`, the image it stood beside; `x_y_from_pixel`, the 2 x 3 matrix that gave the place in voxels of that
image for a column and a row (of a picture that is cut at an angle: `x_y_z_from_um`, 3 x 4, for x, y and z in um); and `from`, the table with the places and its date. It is a record only: the shape is in places of its own image, the one in `volume`.

`properties.params.run` says that a model found the shape and a person kept it (issue #450): `model`, `weights_sha256`, `settings`, `input` (the
images and how they were read), `level`, `box`, `at`, and `kept` (`one by one` or `all at once`). Its provenance record is `pseudo`, with the
model as the tool. The shape's `author` is the person who kept it, and `created` is when. Keeping a shape is not a check of its outline.
Its outline and label can be corrected, also after saving and opening. Each edit is a record in its history, from the first one on, and the
provenance record stays that of the model, so the shape and its voxels never count as drawn by a person. For Python code that a person ran, `model` is
`python` and `code_sha256` is the SHA-256 of the code; the code itself is not in this document. A project file holds it (docs/project/SCHEMA.md,
`shape-code`). Every other shape of a model stays as loaded.

The shape's id is the annotation's `id`, and its plane index is `round((plane.position_um - origin_um[axis]) /
voxel_size_um[axis])` on the document's grid (`properties.level` names the pyramid level it was drawn at). A traced shape
may also carry these properties (`properties` is free-form, so no version changes; the first two are set by a person in Annotate):

- `properties.color` (`#rrggbb`): the color of its label. The page gives it to every shape with that label.
- `properties.name`: a name for this one shape, free text of at most 256 characters. It is there only when somebody typed one. The names that
  the page shows for other shapes, such as "Cortex 1", are made of its label and its `number`. A typed name may be the name of a person, and it stays in a
  file that is saved without the annotator's name.
- `properties.number`: the 1 of "Cortex 1", a whole number from 1 to 1,000,000 (`packages/annotate/src/numbers.ts`). A shape gets the next number of its label
  when it is drawn, or when it gets another label, and keeps it. It is for people only: the id says which shape it is, and two files can both have a
  Cortex 2. After a merge both keep it, and the page adds whose it is. When a file without numbers is opened, its shapes get them in the order of drawing; the file has them after the next change is saved.
  No number is given twice on an image, also after a deletion, an undo, a reload or a merge: the document's own `numbers` holds the highest one of each label.
  Its keys are short codes of the labels (FNV-1a, 32 bits, 8 hexadecimal digits, of the text that `labelKey` in `labels.ts` makes), so it never
  holds the text of a label. A merge keeps the higher of two. A document without `numbers` is read as before.

A polygon without `kind` (of another tool) is a filled freehand region; without a label, its label is its `class` from its
label set's list.

**Edited shapes (issue #254).** A shape loaded from a document and edited in the viewer keeps its `id`, `author`,
`created`, `label_set` and keys it does not change. Who edited it, when and how is a record of its history (see "History
of a shape", issue #451). Files written before have `properties.edited_by` and `properties.edited` instead: who edited it
last, and when. Readers keep them as they are and show them as one edit of a kind that is not known; the viewer no longer
writes them. A save without names makes `edited_by` `anonymous`, and so does an export with "Omit my current name" when
it is the current name.

Its `prov` becomes the provenance record of the session that saved the edit (who wrote the change) only when its outline,
class or voxels change, and those voxels are painted with that record. A new name or color, or a new label of the same
class, keeps its `prov` and its voxels. When the annotation has no `author`, the annotator of its old record (a `human`
one) is written as its `author`, so it stays theirs; after a merge, that is the name in `params.identity.annotator`, as
the merge keeps it. A shape whose record is not a person's (`pseudo`, `program` or
`consensus`) keeps its outline and class, because an edit must not turn such voxels into a person's (see "Merging"); it can
be renamed, recolored and deleted. A color is the color of a label: the viewer gives it to every shape with that label, and
a shape that only took its label's new color records nothing. Annotations nobody edited are written unchanged, in the
order of the file.

To change a loaded shape's voxels, the viewer splits its label set (`ng.trace.load`, packages/app/site/py/ng_prelude.py): it fills every
filled shape of the set again from its rings (the default fill, as a shared link does; a polygon with `fill: false` marks
nothing), and paints them in the order they were drawn (`created`; shapes without it in the order of the file) over the
voxels no shape covers. Only when that gives the set back exactly, labels and provenance, are a shape's own voxels known;
otherwise the set's filled shapes keep their outline, class and voxels (voxels painted over them by another tool, a custom
fill, another fill than the viewer's, such as the label library's, or shapes that were never painted), and the viewer says
why. A coverage region that no tool painted is left out of the split and stays as it is. So that a file opens quickly, no
set is split when the filled shapes of all sets of the file together are more than 1000, have more than 3000 outlines,
holes and pieces, span more than 64 million voxels (the box around all pieces of a shape, where that is more than the
boxes of its rings), or cross more than 2 million rows. That is checked from the vertices, before anything is filled, and
such a file opens with its shapes fixed and the reason. `ng.trace.document` refuses what the viewer refuses.

A polygon with `rings_um` keeps them. An edit that leaves its outline as it was (a new name, color or label) writes its
geometry back unchanged; the viewer does not change such an outline, and the library refuses an edit that would drop
its rings.

**Erase outlines.** `properties.mode` is `"add"` (default) or `"subtract"`. A `subtract` polygon or box records an
erase: the annotator removed labels inside it, and `class` names the class that was selected while erasing. It is
not a label of that class. `rasterize_annotation` erases with it (sets the voxels to 0) instead of painting its class.
Other consumers that burn annotations must do the same, or skip `subtract` annotations. Do not paint them. The
viewer's tracing (issues #21, #145) writes its shapes with `properties = {"mode", "tool": "trace", "level", "kind",
"fill", "params"}` and `label`, `author`, `created`. The painted voxels in the label set are the result after every add and subtract, so a consumer that only
reads the arrays needs no special handling.

**Comments (issue #462).** What people say about a shape is a list of small records in `properties.records`. `properties` is free-form, so no
version changes, and a document without records reads as before. The history of a shape (issue #451) uses the same kind of record. The first
draft of a shape is described by its own `author` and `created`, which no record repeats; its `prov` is the record of its last outline or
class change (see "Edited shapes").

```json
{"id": "k3J9xQ_w0bTz5LrA", "shape": "trace-81c2", "by": "Ana", "at": "2026-12-25T21:18:13.123Z", "kind": "comment.add", "text": "..."}
```

| field | notes |
|---|---|
| `id` | 8 to 64 characters of `A-Za-z0-9_-`; the viewer writes 16 random ones |
| `shape` | the id of the shape when the record was written; it stays when a merge gives the shape another id |
| `by` | a name as typed, at most 200 characters, or `anonymous`; not checked |
| `at` | UTC with milliseconds, 24 characters, years 2000 to 2099; later than every record of the shape that its writer has seen |
| `kind` | see below; a reader keeps kinds that it does not know |

| kind | also has | what counts |
|---|---|---|
| `comment.add` | `text`, and `to` (the comment that it answers) | its `id` is the id of the comment |
| `comment.edit` | `of` (a comment), `text` | the last one |
| `comment.delete` | `of`, and `own` (`true`: by the writer of the comment) | always wins; the writer's goes before that of somebody else, then the earlier one |
| `thread.resolve`, `thread.open` | `of` (the first comment of a thread) | the last one |
| `comment.was` | `of` (a comment), `text` | each: a text that the comment had, with the `id`, `by` and `at` of the record that held it |

A record is never changed, and "last" is by `at`, then `id`. Two copies of a shape are joined by taking the records of both, each once (by
`kind` and `id`), so the order of joining does not matter, and joining twice changes nothing. When one copy was saved without names, the
names of the other one stay. A list keeps only what still stands: the text of a comment that was edited or deleted goes,
and of several edits only the last one stays. Of a deleted comment the page shows who deleted it, and when.

**When the writer deletes a comment, none of its texts stay**, also no `comment.was`: not in this copy, and not in any other that takes the deletion
in. In a copy that has the writer's deletion, "Add only the comments" lets no record of a file bring a text of that comment back, also when
somebody changed the file by hand. A deletion counts as the writer's when it says `own` and its name is the one on the comment, or one of the two
is `anonymous` (files saved without names need this).

Names are not checked, and records are not signed, so some things cannot be prevented:

- Somebody who uses the writer's name, or changes a file by hand, can delete the text in every copy that takes the file in. The page asks before.
- A copy that does not have the deletion yet can get, or keep, the text from a file that was changed by hand.
- Somebody can write the text again as a new comment.
- Opening a whole file shows what is in it. It replaces what is on the page and is not joined with it.

After a deletion by somebody else, the text that a copy has stays there as `comment.was`.

"Add only the comments" is a join that nobody watches, so it drops nothing without a word. The page first says how many comments are new, changed and
deleted, and whose. A text that was here and that the file replaces, or that somebody other than its writer deleted, stays as `comment.was`. When a person edits a comment in the page,
nothing is kept; when a person deletes one, its earlier texts go, too. If a shape or the file would then be over the limit, nothing is added.

Every reader leaves out the same records, from one file alone and before it joins anything: a record that breaks a rule (whole, it is never
repaired), a record about a comment that is not there, and what is over the limits. A text has at most 4,000 characters (Unicode code
points), a shape 200 comments, a file 20,000; the earliest stay, by `at`, then `id`. A shape has at most 1,000 records of other kinds, `comment.was` included. The same limits hold after joining. The order of joining can matter
in one case only: somebody changed the time of a comment in a file by hand, and the shape has more than 200 comments. An edit or a
deletion of that comment can then be lost. The code is `packages/annotate/src/records.ts` and `comments.ts`.

**History of a shape (1.5.0, issue #451).** Each edit of a shape loaded from a file adds a record of this form to its
`properties.records`: who (`by`), when (`at`) and of what kind. A record writes down only what the edit would otherwise
lose. `author`, `created` and `prov` stay on the shape, and no record repeats them.

| kind | also has |
|---|---|
| `shape.outline`, `shape.class` | `from`: the provenance record that the edit replaced, written out (`source`, and `annotator`, `tool`, `tool_version`, `date` where it has them), not as its id, which a merge numbers again. After a merge, `annotator` is the name the person had (`params.identity.annotator`), not the key of the input. `shape.class` is also a new label text of the same class, then without `from`. `shape.class` may have the old `label` and `number` |
| `shape.name`, `shape.color` | nothing more |
| `shape.join`, `shape.split`, `shape.delete` | what the old shape had: `of` (its id), `author`, `created`, `from`. `shape.delete` may have its `label` and `number`. So the text of its label stays in the file |

- The edits of one kind by one person on one page are one record: the first, with what it replaced. An edit that changes nothing
  (a move by 0, the same fill, the same label) is none.
- The first draft is the `from` of the earliest `shape.outline` or `shape.class` record. Without one, it is the shape's own `prov`.
- The history of a shape that is no longer in the document stays in the document's own list `records` (at the top level), with
  its `shape.delete`; its comments go with the shape. At most 200,000: the page does not save more. Before 1.5.0, `records` is
  a key of another program and is kept as it is. A reader before 1.5.0 put an unknown key under `extra`; `allineate.labels` takes back
  from there what looks like a record, and leaves the rest. A record that breaks a rule of the table above (written by
  another program, say) is not read: it goes under `extra.records`, before what is there, each once.
- Two copies of a record are joined field by field, whatever their order: a value before none, a name before "anonymous"
  (`by`, `author`, `from.annotator`), and else the larger one; of copies of different times, the earlier one whole
  (`records.ts` `sameRec`, `allineate.labels.join_records`; the cases are in `tests/fixtures/history/join.json`).
- A merge (`allineate.merge`) takes the shapes of the label sets it takes, and of a merged file those of the person whose sets
  it takes: a shape in no set is the person's in its id (`<person>/<id>`), else its author's; only a shape of nobody goes
  with the first input of the file. Merged again (`allineate.merge.inputs_of`: one input per person, also for someone with
  shapes but no set), each shape is there once, with the id it had, and each provenance record once (#562). When someone's
  own file comes in place of their labels in a merged file, their file decides about their shapes: the comments others
  wrote on them there go to every copy, and a deletion in another file to their copy, but edits there (outline, label,
  name, color) stay in the merged file. A merged file given as one input that would take the sets of several people is
  refused. The merge names what it did not take, in its report and in the inputs of the candidate records (`not_taken`):
  shapes by `sets`, `tasks` and `people`; the labeled `voxels` of each set (of a candidate set that the merge makes again,
  those a person painted); `records` that went nowhere; and the `edits` that stay in the merged file, each with the
  shape's id there, who (`by`), what (`outline`, `label`, `name`, `color`, `join` or `split`) and the `record`. When some
  of a person's work is not in the result, the merge says so in a warning, with counts and names.
- A merge (`allineate.merge`) keeps the records of each shape, with the `shape` id they had, and joins the `records` of every
  input, each once (by `kind` and `id`). A shape that one input deleted and another still has stays, with the deletion, and
  a person decides: its `shape.delete` names the same id, author and time it was drawn (`of`, `author`, `created`), by the
  rule of copies below (`of` may end with "/" and the id). An author "anonymous" (a copy saved without names) matches any.
  A copy in the file that holds the deletion is one that the person kept: it gets none of these records. A deletion in a
  merged file of one person's copy (`of` is `<person>/<id>`) is of that copy: only that person's copies get it. The edits
  of the deleted copy (outline, label, name, color) stay in the list: they are of that copy, not of the one that stays.
- **One shape in several files (#469).** Two shapes are one when they had the same id in the file they were drawn in, the
  same `author` (none for a model's shape) and the same `created`. The same id alone is not enough, and a copy saved without
  names is another shape. Shapes without an author that a program numbers and gives one time are one shape in every file, and
  share their comments. A merge gives every shape it copies `properties.shape`, the id it had there; `properties.shape` counts
  only when the shape's id is that id or ends with "/" and it. Of a shape that several files have, the merge keeps the outline
  of each copy in its person's set, and each copy keeps its own history and gets the comments of all copies, read as one list
  is read (`comments.ts` `joinCopies`, `allineate.labels.join_copies`; the cases are in `tests/fixtures/history/same.json`). A text
  that somebody other than its writer took away or replaced in one copy stays as `comment.was`. Copies that together would
  have more comments or records than a shape can have keep their own, and the merge's report says so (`same_shapes`), with the
  records it left out. The order of the files does not matter, and joining again changes nothing. The page opens the copies
  with one thread: a comment goes to every copy. A shape that one file has stays as it is.
- A save without names changes `by`, `author` and `from.annotator`, in the shapes and in `records`. "Omit my current name"
  changes `by` where it is the current name.
- The page shows the history of a shape of a file in its box: one line, such as "Drafted by a model (cellpose 3.0.10),
  edited by two people." or "Drafted by Ana, edited by Ben.", then each edit, oldest first. A draft by a person is named by the
  shape's `author`. It has no tool yet that joins or splits shapes; such records are read and kept.
- Nothing in the history says how much a shape counts. Training and benchmarks read the voxels and their provenance as before
  (`training_targets`, `evaluation_labels`). A group decides which shapes go into a benchmark set ([QA.md](QA.md)).
- The limits of comments hold for each shape: at most 1,000 records of other kinds, and the earliest stay, so a cut never
  takes the first draft away. `records` has at most 200,000.

## Provenance

Every label points to a provenance record:

| field | required | notes |
|---|---|---|
| id | yes | 1..65535 (stored in uint16 `prov` arrays) |
| source | yes | `human`, `consensus`, `pseudo` (model output) or `program` (hand-written program) |
| date | yes | ISO 8601 date or date-time |
| annotator | human, consensus | person or agent id (pseudonymous ids are fine); for consensus, the adjudicator |
| tool, tool_version | pseudo, program | e.g. `cellpose` / `3.0.10`, `allineate.levelsets` / git sha |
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

`pixel_axes` (optional, a list of `z`, `y`, `x`): the axes whose voxel size is not known, for an image from "Open data"
(issue #269). On these axes one unit is one pixel of the image, so every `_um` value counts pixels, not micrometers. Absent:
all values are micrometers. A program that uses lengths or areas must look at it.

`orientation` (optional, a list with one number for each z plane): the EXIF orientation that the file of the plane states, for an image
from "Open data" that a camera marked as turned (issue #272). All places and arrays are of the **turned** image, upright as the page
shows it. The pixels of the file are not: with 6 or 8, its rows are the columns of the turned image. To use labels with the file, turn
the file first (`PIL.ImageOps.exif_transpose`), or read it with a program that does. Absent: every plane is as stored.

- When the size is given later in the page, all places are worked out again and `pixel_axes` changes: the shapes stay at their
  pixels. The same happens when such a file is loaded on the image with another pixel size.
- `allineate.merge` merges files that name the same axes, and keeps the list. It refuses a mix.
- `asset` is then the id of the image: `f` and 64 hexadecimal digits. `dandiset` is there when all its files are of one dandiset. The
  project file lists the asset and path of each file under `sources`.
- An OME-Zarr keeps its id when its files are changed in the archive, as long as its Zarr id, axes and sizes stay (issue #320). `content`
  (optional) then says what its files held when the labels were made: 6 hexadecimal digits for each file, or `......` for a file whose
  checksum the archive did not have. When it differs, the page loads the labels and says that the image has changed; without a checksum
  it says that it cannot tell. Files saved before have 16 digits in all; for these the page cannot tell either. `allineate.merge` keeps it only when all inputs have the same one.
- Readers older than this field drop it. Programs outside the page should check it before they use such a file.

## Files

### JSON form (in memory, and inside the project file)

```json
{
  "schema": "allineate.labels", "schema_version": "1.5.0", "doc_id": "...",
  "volume": {"shape": [z, y, x], "voxel_size_um": [...], "origin_um": [...], "level": 3, "dandiset": "000108", "asset": "..."},
  "classes": {"1": "background", "2": "nucleus_soma", ...},
  "provenance": [{"id": 1, "source": "human", "annotator": "a1", "date": "2026-12-15", "confidence": 0.9}, ...],
  "label_sets": {
    "regions": {"task": "regions", "kind": "semantic", "labels": ARRAY, "prov": ARRAY},
    "cells":   {"task": "cells", "kind": "instance", "labels": ARRAY, "instances": {"1": {"class": "nucleus_soma", "prov": 1}}}
  },
  "annotations": [{"id": "a000001", "type": "point", "class": "nucleus_soma", "prov": 1, "geometry": {...}},
                  {"id": "s4k2j9x0q1m", "type": "polyline", "class": "cortex", "prov": 1, "label_set": "regions",
                   "geometry": {"plane": {"axis": "z", "position_um": 12.0}, "points_um": [[12.0, 30.5, 40.0], [12.0, 31.5, 52.0]]},
                   "properties": {"tool": "trace", "kind": "line", "fill": false, "mode": "add", "level": 3},
                   "label": {"source": "list", "list": "regions", "text": "cortex", "class": 5},
                   "author": "a1", "created": "2026-12-20T15:00:00.000Z"}],
  "records": [{"id": "...", "shape": "s9", "by": "a2", "at": "...", "kind": "shape.delete", "of": "s9", "author": "a1", ...}],
  "numbers": {"6c60ebdd": 5},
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
  arrays/<set>/labels zarr v2 array (a directory, "." separator, blosc lz4, empty chunks not written)
  arrays/<set>/prov   zarr v2 array (semantic sets only)
```

Both JSON files are written canonically, so `git diff` shows which annotations, provenance records and chunks
changed. `read_store` refuses a store whose chunk files disagree with the manifest hashes.

### Project file (issue #22)

Project files are ZIPs in the format `allineate.project` 1.x ([docs/project/SCHEMA.md](../project/SCHEMA.md)). They hold
label documents in this JSON form, with chunks stored as separate entries, and `allineate.project` reads and writes them.
`to_project(doc, view_state=..., model_runs=...)` here still returns the earlier single-JSON draft (`"schema_version":
"0.1.0"`), and `from_project` reads it. Both project readers migrate that draft to 1.0.0.

### Limits on files from others

Label files are untrusted input: people exchange them, and zlib expands data up to about 1000 to 1. Readers refuse a
document over these caps before they decode anything (`LIMITS` and `limit_errors` in `allineate.labels`, `PROJECT_LIMITS`
in `packages/annotate/src/project.ts` for the page; security review finding F12, issue #77):

| Cap | Value |
| --- | --- |
| A label file (JSON), checked before the page reads it | 64 MiB |
| Nesting of lists and objects in it (the page) | 256 levels |
| Label sets | 64 |
| Stored chunks, all arrays together | 50,000 |
| Voxels in one chunk (its declared chunk shape) | 256^3 = 16,777,216 |
| Decoded bytes of all stored chunks, from the declared shapes | 256 MiB in the page, 2 GiB in `allineate` |
| Provenance records | 65,535 |
| Annotations | 200,000 |
| Records of shapes that are no longer in the document (`records`) | 200,000 |
| Points of one polygon or polyline | 10,000 |

The page's cap on decoded bytes is lower because Python in the page runs in WebAssembly: a file of a few MB whose chunks
compress 1000 to 1 could otherwise ask it for gigabytes. `allineate` reads files up to 2 GiB offline.

Shapes and chunk shapes must be JSON integers (`10`, not `10.0` or `true`), so the caps count them as declared. Array
shapes must equal `volume.shape`, and in the page `volume.shape` must match the label level of the volume on
screen. Each chunk is then decompressed to at most its expected size plus one byte, and refused unless it is exactly
that size (`inflate_exact`). Who made the labels (`provenance`) is the file's own claim: the page shows it as "the file
says it was made by ...", and nothing verifies it.

## Versions and diffs

- `commit(doc, author, message)` records a version: `content_hash` is the sha256 of the canonical JSON content
  (version and history excluded), `parent` is the previous version's hash, `number` increments. `verify_version`
  checks the content still matches and the chain is unbroken.
- **What the hash covers.** A version's `content_hash` covers the document **as it was written**: the canonical JSON
  (sorted keys, one-space indent, numbers as written; half a character, a lone surrogate such as `\ud83d`, stays that
  escape, as JavaScript's `JSON.stringify` writes it) of everything but `version` and `history`, its own `schema_version`
  included. `stored_hash(d)` computes it for a stored document, and `verify_stored(d)` checks a stored document against
  its version and chain. The page computes the same (`labelContentHash` and `labelVersionHolds` in
  `packages/annotate/src/project.ts`), so a document verifies alike in both readers.
- **Versions across schema versions (issue #261).** `allineate.labels` holds and writes a document in its own form: its
  `SCHEMA_VERSION` (a newer patch version is written as this one), unknown top-level keys under `extra`, chunks
  re-encoded. When it reads a document whose stored version held, and that form differs from the stored one, it records
  the change as a version, the way a save without names does ([docs/project/SCHEMA.md](../project/SCHEMA.md), "Names"):
  `number` + 1, `parent` the stored hash, `content_hash` the hash of the new form, `author` `allineate.labels`
  (`REREAD_AUTHOR`; not a person, so a save without names keeps it), `date` the stored version's date (so reading a file
  twice gives the same document), and the message `read as label schema 1.4.0 (written as 1.4.2); the version held as
  written`. So a document saved by another version verifies with this one, what this one writes verifies in both
  readers, and the chain shows each rewrite. Nothing needs regenerating at a schema bump: the next reader adds its own
  version on top.
- A document whose stored version did not hold keeps that version, and does not verify (`stored_version_held` is
  `False`) until it is committed. That is so even when reading undid the edit, for example a class removed from the
  `classes` table, which the library always writes in full: an edited file never verifies, whichever library reads it.
- `content_hash()`, `equals()` and `diff()` compare documents in the library's form, so a document of a newer patch
  version equals the same content written by this library. A content hash recorded outside the document (a gold-set manifest entry,
  `allineate.merge.gold_problems`) is of that form too, and changes at a schema bump.
- Test fixtures written by older libraries: `tests/fixtures/labels/legacy-1.0.json`, `legacy-1.1.json` and
  `legacy-1.2.json`, made by `scripts/make_legacy_label_fixtures.py` from `src/hwseg/labels.py` at older commits,
  `legacy-1.3.json`, legacy-1.0 read and written back by 1.3.0, and `tests/fixtures/project/ts-anon-legacy-v1.allineate.zip`,
  the page's save of the four. `tests/test_label_versions.py` and the page's tests check that both readers refuse them
  with the reason. They are never regenerated for a schema bump. (At those commits the format had the name `hwseg.labels`;
  since #646 the documents carry the name of today.)
- `diff(a, b)` reports added, removed and changed provenance records, annotations and instances, and per label set the
  changed chunks, the number of changed voxels and the class transitions (`"cortex->white_matter": 50`).

## Compatibility

- **A label file older than 1.4.0 is not opened.** 1.4.0 changed what an outline marks: `rings_um` adds holes and
  separate pieces, and a polygon with `properties.fill = false` marks no voxels and is no merge object or coverage region
  in `allineate` either (the page never filled it). There is no release before 1.4.0, so an older file is not converted or
  read in another way. Both readers refuse it with a message that names its version: `allineate.labels` (`OLDEST_VERSION`;
  `validate`, `LabelDocument.from_dict`, `read_store`, `from_project`), `allineate.project`, and the page (`LABELS_OLDEST`
  in `packages/annotate/src/project.ts`: Load labels, a project file, a 0.x JSON project). The file is not changed. A
  project file that holds one is not opened at all, so nothing of it is read in another way. Shapes drawn on the page and
  shared links hold no label file: they open as before.
- Same major version, from 1.4.0 on: readable up to the minor version that the reader knows. **A newer minor version is
  refused** with a message that names both versions, because what it adds can change what is labeled: a reader that did
  not know `rings_um` would fill the holes. A newer patch version is accepted. Unknown top-level keys are kept under
  `extra` and written back, and so are unknown annotation keys.
- What each version added: 1.1.0 (issue #145) polylines bound to a plane, `properties.kind` / `properties.fill` of
  traced shapes, and the annotation fields `label`, `author`, `created` (`kind` / `fill` are checked only on traced
  shapes, `properties.tool == "trace"`; `properties` stay free-form for every other tool); 1.2.0 (issue #148) the label
  record rules above; 1.3.0 (issue #25) the annotation-merge conventions below, which add no field but change what some
  values mean; 1.4.0 (issue #152) `rings_um`, and an outline without its fill marks nothing; 1.5.0 (issue #451) the
  top-level `records` and the kinds of the history of a shape, and `numbers` (optional). Readers before 1.5.0 refuse the files that this version
  writes, which are 1.5.0 or 1.6.0; 1.6.0 (issue #461) tilted planes, and only a document that has one is written as 1.6.0.
- A point of a plane-bound polyline may be off its plane by at most 1/100 of a voxel along the plane's axis (on a tilted plane: of the voxel's
  thickness across it).
- Different major version: refused with a `SchemaError`. Class ids never change meaning within a major version; new
  classes take new ids.
- Validation is hand-written (`validate` for structure, `validate_deep` for decoded arrays); no jsonschema dependency.

## Conventions added in 1.3.0 (annotation merge, issue #25)

Status: proposed with the annotation-merge design ([ANNOTATION-MERGE.md](../design/ANNOTATION-MERGE.md), sections 4.1
and 8.2), not yet adopted by the annotation lead (the design's question 5 asks whether to keep the coverage convention
or prefer a dedicated annotation type later). These conventions add no field and change no validation (the set-name
length limit above applies to every document). They apply to every document that `allineate.labels` reads, since it opens
1.4.0 or later only (see Compatibility), and `allineate.merge` reads and writes them.

### Coverage regions

A `box` or `polygon` annotation of class `background` with `properties.complete = true` means "every object of this
task inside this region is annotated". It records where an annotator looked, which points and polylines cannot show by
themselves. When two annotators are compared, an object that one drew and the other did not counts as a miss only
inside both annotators' coverage; elsewhere it is single-annotator, not a disagreement.

- The task is the task of the annotation's `label_set`, or else `properties.task` (a task name). A coverage region
  without a task counts for no task.
- `properties.mode = "subtract"` (an erase outline) is never a coverage region, nor is a polygon with `properties.fill = false`
  (an outline alone).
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

`candidate` is never an author id, and `allineate.merge` refuses an author id whose `<task>__<author>` name would be longer
than 64 characters before it builds anything. Provenance: author sets keep the author's `human` records (`annotator` =
the user id); candidate and accepted sets use `consensus` records whose `params.status` is `"candidate"` or
`"accepted"`, with the rule and its parameters.

The page opens a merged document with all its sets (issue #453). Of each task it paints the accepted set, else the candidate; the
sets of the persons, and a candidate derived for a task that nobody labeled, are layers that start switched off. The shapes
of every person are there as outlines, and keep their author, editors and comments. A person's shape can be edited as in any
other file ("Edited shapes" above): the edit changes that person's set only, and the candidate and the accepted set stay as they
were. Saving writes every set.

A new shape goes into the set of who drew it, never into `<task>`, which means that a reviewer accepted it. When the person has a set
in the file (by the id, or by the one name that the merge recorded for it), that is the one. Otherwise the page makes `<task>__<id>`
from the name that the person gave: without accents, other characters than letters, digits and `_` as `-`, cut to the length above.
Without a usable name, or when names are left out of the file, it is `<task>__new`.

Files of different levels are merged on the finest level among them, as that file has it. The shapes of a coarser file keep their
outline, class and voxels when the page opens the result: their voxels are blocks there, larger than what the outline fills.

### Names in merged documents

Names live in one removable place, never in free text (issue #129). An author's `human` records carry
`params.identity = {"display_name": <self-asserted display name>, "annotator": <the input record's own annotator, when
it differs from the user id>}`; the record's `notes` and other `params` stay as the input had them. Signing records
(`params.key`, `sig`, `log`, `head`) are copied too. A save without names (the project file, #22) deletes
`params.identity`, makes every `annotator` and version or history `author` `"anonymous"`, and lists what it keeps:
free text (notes, version messages), the pseudonymous user ids in set names, and the signing records. Only an accepted `<task>` set can serve as evaluation truth. Candidate and author sets never
do. Inter-annotator agreement is computed from the author sets (design step M2, not built yet).

How `allineate.labels` enforces this:

- `evaluation_labels(..., strict=True)`, the gold-set gate for expert labels (`anyzoom.checks` reads truth files that can be written from it),
  refuses a label set whose name contains `__` (`is_merge_set_name`) and
  any voxel whose provenance is a `consensus` record with a `params.status` other than `"accepted"`. A consensus
  record without `params.status` counts as not accepted. Without `strict`, unaccepted consensus voxels become 0 (not evaluated), as
  weak-source voxels do.
- `training_targets` gives a consensus record that is not accepted `PseudoLabelPolicy.unaccepted_consensus_weight`
  (default 0) instead of the consensus weight, so a candidate never trains as truth.
- Human records are truth as before, in a plain set outside a merge too; their author sets are refused by name.

`allineate.merge.accept` adds the accepted set atomically: a refused acceptance leaves the document unchanged. An
acceptance by one of the authors (`params.self_review = true`, allowed outside gold mode) is truth for local review and
training. The gold set needs more: `allineate.merge.gold_problems` / `gold_labels` require a manifest entry with the
document's content hash, only accepted records behind the set, one reviewer listed in the manifest who is not an author
and did not self-review, and a signed `review.accept` op whose hash the acceptance records cite (design section 9.7, step
M6). Signature verification (step M5) is not implemented yet, so no merged document passes that gate today.

# Project files: save a session and open it again

A project file is one download that holds a viewer session: the Neuroglancer view, the model runs behind its segmentation
layers, what you traced in Annotate (the painted labels, and every shape: lines, polygons and freehand regions, with their
labels, colors and who drew them), the data sources, and who saved it when. Open it later, or send it to someone, and the
session comes back: the view is restored, segmentations are recomputed from their parameters, the traced labels are loaded
voxel for voxel and the shapes come back as they were drawn.

The format is described in [docs/project/SCHEMA.md](../project/SCHEMA.md). This page covers using it.

## Save

1. Click ▾ beside **Save** in the top bar. Its panel holds the save options, **Save project** and **Load project**.
   **Save** beside it, or Ctrl or Cmd + S, saves at once with the options as they are set there.
2. Choose what goes in:
   - **include the Python code of segmentation layers** (on by default). A layer you made with
     `ng.segmentation()` in the Python panel can only be recomputed from its code. Turn this off to share a file without
     code: those layers are left out, and the file lists their runs as "saved without code". The code that drafted shapes is
     left out too; the shapes stay. This browser keeps the last 50 such codes. When it no longer has one, the save says so.
   - **include the code in the Python panel** (off by default). Stores what is in the editor. It is never run on load.
   - **include names** (on by default). Stores the annotator name ("Your name or initials" in the same menu) as the file's author, in the
     label provenance and on each shape as the person who drew it. Turn it off and the file's author, the annotators,
     who drew each shape, the version authors and the display names a merge recorded are left out (`anonymous`). Free-text notes and version messages, the names typed for single shapes, the texts of comments, the pseudonymous author ids of a
     merged document and its signing keys stay as written; the save summary lists them under "kept as written". If the
     labels carry a version (`allineate.labels.commit`), the file records a new version for the change, so the version
     history still checks out. The full list of fields is in [docs/project/SCHEMA.md](../project/SCHEMA.md), "Names".
3. Click **Save project**. When you typed names for shapes, the page first says that they go into the file, once for each name:
   they are free text, so do not name a shape after a person. The browser downloads `allineate-project-<date>.allineate.zip`. The panel then lists what
   the file contains: the view, the number of model runs, painted labels and traced shapes, Python code (layers, editor),
   names, and each label document with what happened to it (as loaded, as last saved, with your changes, left out). When a save fails, the page
   says why on the image, and the number of changes that are not saved stays beside **Save**.

What is saved:

| Part | How it is stored |
| --- | --- |
| View | The Neuroglancer state (position, zoom, layout, layers, shader settings, annotations), the data and model choices (stain, subject, sample, mode, model, depth, opacity) and the mode the page showed (Explore, Annotate or Review). |
| Model runs | The parameters of each segmentation layer (model, pyramid level, field of view). Layers are recomputed from them on load, as with a shared link. |
| Python layers | The code as its own file inside the zip, with its SHA-256. |
| Python that drafted shapes | When you kept shapes that Python code proposed (**Run** in Annotate), that code, once, with its SHA-256. The shapes name it by that. |
| Traced labels and shapes | The label document that **Export** in Annotate writes ([docs/labels/SCHEMA.md](../labels/SCHEMA.md)), with its voxel chunks as separate zip entries. Each shape is an annotation on its plane: an open line as a polyline, a polygon or freehand region as a polygon, with its kind, fill, add or erase, label (class list, ontology term or free text), outline color, author and time. |
| Annotate settings | The tracing settings as they were when you saved: label set, class, add or erase, blind mode, fill, simplify, smooth, edit tolerance, the ontologies the label search uses, the label picked for new shapes, and which shapes the annotation list hid. The annotator name stays in this tab and the recent labels in this browser; neither is saved. Shared links carry only the label set, class, add or erase and blind mode. |
| Review queue | The queue of views in Review and your decisions on them (accept, reject or unsure, reasons, note, reviewer, time, the view and visible layers), with the slab they are for: its subject, stain, sample and session and the zarr ids of its strips. Saved only when the queue has items. Without names, the reviewers are `anonymous` and the notes stay as written. |
| Sources | The DANDI assets the view reads (for 000108: subject, stain, sample, session). For images on your computer: their folder's name, and each file's path in it, size and checksum. The image data itself is not copied. |
| Who and when | The time of saving and the annotator name, as this page knows them. Nothing checks them: treat them as what the file claims. |

## Load

Use **Load project** (▾ beside **Save** in the top bar) or drop the file anywhere on the page, on the image too. The page:

1. Checks the file before using anything in it: the schema, the version, sizes and entry counts, and that every label chunk
   and code file matches its SHA-256. A file that fails a check is refused with the reason, and nothing changes.
2. Shows what the file contains, who saved it and when (as stated in the file, not verified), and asks before it replaces
   the current view. This is the only question about unsaved work: it lists what the current view would lose (traced labels,
   an unfinished shape, annotations, and review decisions that are not exported or saved when the file opens another
   slab or brings its own review queue).
3. Checks the view like a shared link (see "Security notes"). Parts it refuses are left out and named in the log. If the
   view loads data from other sites (anything other than DANDI 000108 zarrs this site lists and this site's own virtual
   volumes) or uses custom shaders, it opens without those layers and with the default shader, and a banner says what waits.
   In the review panel you allow the layers you want ([SHARING.md](SHARING.md#when-you-open-a-link)). The site's Content
   Security Policy (issue #71) still keeps the browser from loading data from a host it does not list.
4. Shows the mode the file was saved in (Annotate if it was saved in Explore), opens the view in a fresh Neuroglancer frame
   and loads the traced labels and shapes. Annotate shows one plane, so a view saved with several panels opens with one
   there. Annotate's settings come back as saved, and the shapes the annotation list hid stay hidden. A setting the page
   does not accept is left out with a note, and the default is used for it. The review queue and its decisions come back
   only if the slab on screen has the same strips as the queue. A queue for another slab is not loaded, and the note names
   that slab. A queue that fails a check is left out with a note. Built-in model layers are recomputed when Neuroglancer asks for them, at most 3 without asking (it asks about
   the rest, and before downloading model weights). No model runs again by itself after a load.
   A file can have the shapes of several images. The page shows those of the image that the file was saved on, and says where
   the others are. They come when you open that image, and saving keeps all of them. Shapes on the photo and on the MRI have a
   document each (`trace-photo`, `trace-mri`). They come when that picture stands beside the image.
5. **Python layers wait for your review.** A banner at the top says the file carries Python
   code; the review panel it opens shows the code in full with line numbers, size and SHA-256 (the same hash as in the
   file's manifest), and marks invisible and bidirectional characters ([PYTHON-REVIEW.md](PYTHON-REVIEW.md)), with the
   data each layer reads. Until you choose **Allow on this data until reload**, the layer's volume answers "waiting for
   approval" and nothing runs. Approval applies to this load, to this exact code and to that data: the same code on other
   data is asked about again, and loading the file again asks again.
6. If the file has code for the Python panel, or code that drafted shapes, it waits in the same review panel. It enters the editor (in the
   drawer of **Run**, in Annotate) only when you choose **Put in the editor**, and it is never run on load. Read it and run it yourself only if
   you trust it.

A label file (`.json` from **Export**) dropped on the page is loaded like **Load labels**.

Project files are only loaded when you choose or drop one. The page never opens a project file from a URL.

## Use a project file in Python

`allineate.project` reads and writes the same files (standard library and numpy only):

```python
from allineate import project

p = project.read("allineate-project-2026-12-16-10-00-00.allineate.zip")
print("\n".join(p.summary()))
doc = p.labels["trace"]                          # a allineate.labels.LabelDocument
classes, prov = doc.class_and_prov("regions")    # numpy arrays on the label grid
for run in p.model_runs:
    print(run["layer"], run["params"].get("kind"))
```

From the command line: `python -m allineate.project info FILE`. It checks the file and prints what it holds. It runs nothing.

## Security notes

A project file is untrusted input, like a shared link (see the security review, docs/security/REVIEW.md on the
security-review branch):

- Python code never runs on load. Python layers and editor code wait in the review panel (issue #67), which refuses to
  approve while the page is framed by another site.
- Who and when are self-asserted. There is no signature.
- Readers cap the file size (512 MiB), the uncompressed total (1 GiB), entry count, compression ratio, label size, code
  size and annotation count, and refuse entry names with `..`, absolute paths or unusual characters. Label documents
  also have caps on label sets, chunks, chunk shape, provenance records and points per outline. Labels may decode to at
  most 256 MiB in the page (2 GiB with `allineate` offline). A label file loaded with "Load labels" is checked the same
  way, and refused before it is read if it is over 64 MiB.
- Who made the labels is what the file says. After loading, the trace status shows it as "the file says it was made by
  ...". Nothing verifies it.
- The view is checked like a shared link before it loads (issue #69; docs/dev/ARCHITECTURE.md, "Shared state"):
  login-flow schemes, `python://`, local-network addresses, malformed or out-of-range run parameters and oversized
  lists are left out (the log names them); layers from other sites and custom shaders load only once you allow them in the
  review panel (the site's Content Security Policy still blocks data from hosts it does not list). At most
  3 segmentation layers are recomputed without asking; more, model weights to download, or many traced outlines are
  asked about first. Up to 20 traced outlines are redrawn without asking, and drawing them first downloads Pyodide and
  numpy (tens of MB from the jsDelivr CDN).
- Before sharing, check what the save summary lists. Turn off code and names if they should not travel.

## Not done yet

**Do not use project files from other people as gold-set labels yet.** Two checks are still missing, and both block that
use until they land:

- A label file dropped on the page goes to the same loader as **Load labels**, which does not yet cap its size, chunk
  count and decompression (issue #77, pull request #89). A project file's own labels are capped.
- The run parameters and the Neuroglancer state in a file are not validated yet: zarr ids are not checked against
  `assets.json`, and the state does not go through `sanitizeState()` (issue #69, pull request #88).

Also not done:

- The code sandbox from the security review (F1, issue #66) is not built: approved code runs in the page.
- The page shows one label document. A file with several (for example, one written by a script) shows the one named
  `trace`, or the first, and keeps the others: **Save project** writes all of them under their own names, unchanged,
  with the shown one as it is now. If you cleared the shown labels, or opened another view after loading, the page asks
  before it leaves any of them out. When you save on another image, the labels you keep are as they were last saved or exported.
  The shapes of that image then belong to the project, too: a later save on any of its images has the shapes of all of them.
  `allineate.project` reads all of them.
- Shapes that you saved on another image, and that are in no open project file, do not go into the new file. **Save** names them once and
  asks. They are in the file or link that you saved or opened before: do not write over that file.
- Shapes loaded from a file can be moved, reshaped, renamed, recolored, relabeled and deleted like new ones (issue #254).
  An edited shape keeps its author and created time, and the file records each edit: who, when, what kind, and what made
  the outline it replaced (its history, issue #451; docs/labels/SCHEMA.md, "History of a shape"). Shapes nobody touched are
  saved exactly as they were. A new name or color keeps the shape's voxels
  and its record. A color belongs to a label, so every shape with that label gets it. Changing a shape's voxels needs the
  file's voxels of a label set to be its shapes painted in order. Where another tool painted over them, or a set has very
  many or very large shapes, that set's filled shapes keep their outline, label and voxels, and the right panel says why.
  A shape with holes or more than one piece keeps its outline, and can be relabeled. A shape made by a model, a program or a
  consensus keeps its outline and class. Both can be renamed, recolored and deleted.
  New shapes drawn after the load can be edited, and saving keeps both.
- Which shapes the list of annotations hid, and Annotate's tracing settings beyond the label set, class, add or erase
  and blind mode, are saved in project files only. Shared links and label exports (**Export**) do not carry them.
- Review decisions are saved with the slab they are for and come back only on that slab. To use them elsewhere, export
  them as JSON or CSV in Review.
- Brush painting (issue #21) is not built yet. It will add edits to the same label document, so project files will carry
  painted labels without a format change.
- Saving from the page writes what the page holds. Top-level keys that a newer minor version added are kept by
  `allineate.project.write_project`, not by the page.

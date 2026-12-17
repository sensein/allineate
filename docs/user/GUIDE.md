# User guide

allineate is a viewer for the light-sheet microscopy of the human brain in
[DANDI:000108](https://dandiarchive.org/dandiset/000108). It shows the data in Neuroglancer. Models and your own Python
code run in your browser on the part of the image you are looking at. Image data stream from the DANDI archive chunk by
chunk. Nothing is uploaded, and no data or results are stored on a server.

This guide describes the page as it is on `main` in December 2026. The project is being refactored
([plan](../refactor/PLAN.md)). Several features in the plan are not built yet; they are listed at the end under
[Not built yet](#not-built-yet).

The screenshots were taken on 2026-12-16 and 2026-12-17 from `main`, in headless Chromium with software WebGPU
(SwiftShader) and a 1440 x 900 window.

## Contents

- [Open the viewer](#open-the-viewer)
- [The screen](#the-screen)
- [Navigate](#navigate)
- [Pick a dataset](#pick-a-dataset)
- [Run a model](#run-a-model)
- [Trace regions by hand](#trace-regions-by-hand)
- [Python on this view](#python-on-this-view)
- [Share a view](#share-a-view)
- [Not built yet](#not-built-yet)
- [When something goes wrong](#when-something-goes-wrong)

## Open the viewer

Open <https://sensein.github.io/allineate/>.

What you need:

- **A desktop browser with WebGPU** (recent Chrome or Edge) to run models. Without WebGPU you can still view the data and
  use Python, but models do not run. The banner log then says `no WebGPU: detection unavailable`.
- **Service workers allowed.** The page stitches the strips of a slab into one volume and hands it to Neuroglancer through
  a service worker. Some private-browsing modes block service workers. The page then falls back to Neuroglancer's own
  multi-source layer, where strip overlaps show as bright bands, and model results cannot be shown.
- **Network access** to the DANDI archive on Amazon S3 (image data), to jsDelivr (Python, on first use) and to GitHub
  Pages (the page itself).

The first view is subject MITU01, stain YO, sample 90, the whole stitched slab, zoomed out to fit the window.

To run the page from a checkout instead, see the [developer guide](../dev/GUIDE.md#run-the-page-locally). The page needs
a Neuroglancer build next to it, so opening `demo/index.html` directly does not work.

## The screen

The page has three parts:

- **Banner** (top): what the page is doing right now. The dot is green when idle, blue and pulsing while busy, and red
  after an error. Click the arrow at the left, or double-click the banner, to show the running tasks and the last 40 log
  lines. Messages from models and from Python appear here too.
- **Sidebar** (left): dataset choice, models, links, the tracing panel and the Python panel. Below them, a short list
  shows the subject, the number of strips and the level-0 voxel size, and after a run a summary of it.
- **Neuroglancer** (right): one x-y cross-section of the volume, with Neuroglancer's layer panel open on the image layer.
  The layer panel holds the display sliders (see below).

On a narrow window (under 820 px) the sidebar moves above the viewer.

![The page after it opens: the banner at the top, the sidebar on the left, and Neuroglancer with the image layer's
display sliders on the right. Subject MITU01, stain YO, sample 90, whole slab.](img/overview.jpg)

![The banner, expanded: running tasks (here none) and the log.](img/banner.png)

## Navigate

The viewer is Neuroglancer (pinned commit `547848a`), so its usual controls apply. In a cross-section panel:

| to | do this |
|---|---|
| pan | drag with the left mouse button, or use the arrow keys |
| zoom | Ctrl + mouse wheel, or Ctrl + `=` / Ctrl + `-` |
| move through z (depth), one plane | mouse wheel, or `,` and `.` |
| move through z, ten planes | Shift + mouse wheel |
| center the view on a point | right-click |
| switch between one panel and four (x-y, x-z, y-z, 3-D) | Space, with the mouse over a panel |
| show or hide layer 1, 2, ... | keys `1` to `9`, or click the layer's name in the top bar |
| see every key and mouse binding | `h` |

**Fit whole slab** (sidebar) goes back to the zoomed-out view of the whole slab. It reopens the dataset, so model,
Python and traced layers are removed. Copy a link or export your traced labels first if you want to keep them (see
[Share a view](#share-a-view) and [Keep traced labels](#keep-traced-labels)).

**Display window.** The image layer's shader shows log(I+1) of the raw counts. Five sliders in the layer panel set
the window: `lo` and `hi` (the log range mapped to black and white), then `contrast`, `brightness` and `gamma`. If you
closed the layer panel, click the image layer's name in the top bar to open it again. A run of one of the older
(non-hierarchical) programs sets `lo`, `hi` and `gamma` to the window that its exposure program recommends. The
hierarchical models leave your window as it is.

Models read the x-y cross-section. If a run stops with an error that asks you to show the x-y plane, go back to the
single x-y panel: press Space with the mouse over the x-y panel.

## Pick a dataset

The dataset lists come from [`demo/assets.json`](../../demo/assets.json), an index of the 4,244 OME-Zarr strips in
DANDI:000108. It holds metadata only, no image data.

| control | what it does |
|---|---|
| **Stain** | LEC (vessels), NN (NeuN) and YO (nuclei) come first, then the other 14 stains in alphabetical order. Most strips are LEC, NN or YO. |
| **Subject** | MITU01 first. Subjects without the chosen stain are greyed out. Slab numbers repeat across subjects, so choose the subject before the sample. |
| **Sample (slab)** | The slabs of that subject with that stain. |
| **Acquisition** | The acquisition date and its number of strips. |
| **View** | *whole slab (strips stitched)* or *one strip* (a **Strip** list then appears). |
| **correct strip seams** | Experimental, whole slab only. A local correction inside the strip overlaps. In our measurement it reduced the banding on LEC, did nothing on NN and made YO slightly worse, so it is off by default. |
| **Or paste a dashboard / Neuroglancer link** | Paste any link that contains DANDI:000108 zarr URLs. The page selects that dataset: the whole slab if the link has several strips, otherwise that strip. Only the dataset is taken from the link, not its position or display settings. |

Every change reopens the dataset. When a slab has a strip that was imaged again, the earlier strip is left out of the
stitch, and the banner says how many strips were left out. Horizontal banding at strip seams is still visible on YO
and NN. Its cause is not known.

You can also open a dataset from the address bar: `?stain=NN&sub=MITU01&sample=90`, or `#id=<zarr id>` for one strip.

## Run a model

| control | what it does |
|---|---|
| **Model on the current view** | The models whose status is **stable**. A model made for other stains stays in the list, greyed out and marked *(not for this stain)*. For stains that no model supports, *None (image only)* is selected. |
| **show experimental models** | Adds the **experimental** models, marked *[experimental]*. An orange note warns that they have not passed the acceptance gates. The line under the menu shows the selected model's note, with a warning first if the model is experimental. |
| **Depth** | How many z planes around the displayed plane the model sees: 1 (2-D), 5, 9 (default), 15 or 25. Cells and vessels are found in 3-D and linked across planes. Region models label the displayed plane only. |
| **Run on this view** | Runs the model on the visible field of view plus a 15% margin on every side. It is disabled until the viewer is ready and a model is selected. |
| **re-run when the view settles** | Runs the model again each time you stop moving the view (after 0.6 s). |
| **Segmentation opacity** | Opacity of the result layers (default 55%). |
| **Regenerate segmentations** | Computes the result layers again from the parameters stored in each layer. |

<img src="img/models.png" width="320" alt="The model controls with experimental models shown: the orange warning, the
selected experimental model and its note.">

**Which models are listed.** A model reaches the menu only when every acceptance gate passes. The gates check that a run
covers the whole field of view at every zoom the viewer accepts, that nothing appears on empty, flat, dark or saturated
views, that results stay about the same when brightness, contrast, gamma or the pyramid level change, and that a view
finishes within a time budget on a reference GPU. Models that fail a gate are experimental. Models that fail the
coverage gate are retired and never listed. [docs/models/STATUS.md](../models/STATUS.md) lists every model with its
status, its gate results and a link to its model card. The menu follows that page.

**What a run produces.** The result is a Neuroglancer segmentation layer whose name starts with `hwseg`. Cells get one
id each, vessels get class labels, region models get tissue, white-matter and depth-band labels. Cell models also add a
hidden annotation layer, `hwseg detections`, with each cell's center and extent. Switch it on in the layer bar. A new run
replaces the previous `hwseg` layers. Labels are computed in your browser and kept in memory. Reloading the page drops
them, unless you copied a link first.

![The stable region model on the whole slab: tissue, depth bands and white matter as a segmentation layer over the image.
Software WebGPU took 75 s.](img/model-run.jpg)

**Zoom.** The hierarchical models accept any zoom. Some experimental programs need a field of view of a few millimeters
and stop with *zoom in first* on coarser views. If your GPU allows smaller buffers than the reference GPU, a large view
can need more tiles than the page will run. The banner then says that only the tiles nearest the center were run.
[STATUS.md](../models/STATUS.md) explains when this happens, under "What the gates do not measure".

**Speed.** A run takes from seconds to minutes, depending on the GPU and the size of the view. Software WebGPU (no GPU)
is much slower.

**What the results mean.** No gate compares a result with ground truth, because there is none yet. A stable model is
consistent across zoom, brightness and empty views. It is not validated, and it can be wrong in a consistent way. Read
the model's card before you rely on a result.

## Trace regions by hand

Open **Trace regions** in the sidebar, below **Regenerate segmentations**. You draw an outline on a cross-section, and the
page fills it with a class label. This is the first part of the drawing tools planned in
[#21](https://github.com/sensein/allineate/issues/21). There is no voxel brush yet, and you can trace only the label sets
listed below.

| control | what it does |
|---|---|
| **Trace mode (drag on a panel)** | While it is on, a left-button drag on a cross-section panel draws an outline instead of panning. |
| **Label set** | *tissue*, *regions* (the default) or *layers*. These are label sets of the [label schema](../labels/SCHEMA.md). Each one gets its own layer. |
| **Class** | The classes of that label set. *tissue*: tissue. *regions*: cortex and white matter. *layers*: layer I to layer VI and white matter. Every set also has background, unknown and ignore (artefact). |
| **Stroke** | *add (fill)* paints the inside of the outline with the class. *subtract (erase)* clears it. |
| **Simplify outline** | Removes points that lie closer than this to a straight line through their neighbors: off, half a voxel (the default), 1 or 2 voxels. |
| **Smooth outline** | Rounds the corners of the outline: off (the default), 1 or 2 passes. |
| **Annotator** | Your name or initials. It is written into exported labels and remembered in this browser. If you leave it empty, labels are exported as *anonymous*. |
| **Undo**, **Redo** | Undo or redo the last stroke. In Trace mode, Ctrl+Z and Ctrl+Y (or Ctrl+Shift+Z) do the same while the viewer has the keyboard focus. |
| **Fill polylines** | Fills outlines drawn with Neuroglancer's polyline tool (see below). |
| **Clear** | Removes every traced label in this view, after you confirm. Clear cannot be undone. |
| **Export labels (JSON)** | Downloads the labels as a file (see [Keep traced labels](#keep-traced-labels)). |
| **Load labels** | Opens an exported file again. |

The line under the buttons says what the last action did, for example how many voxels a stroke filled.

**Drawing.** Turn on Trace mode and choose a label set, a class and a stroke. Then hold the left mouse button down on a
panel and draw around the region. When you release the button, the outline closes and is filled. Press Esc while
drawing to cancel. A stroke is also cancelled when you release the button outside the viewer.

- You can draw on any panel that shows an x-y, x-z or y-z plane, in the one-panel or the four-panel layout. Oblique
  panels are refused.
- Strokes on different planes add up.
- While Trace mode is on, dragging no longer pans. Pan with the arrow keys, or turn Trace mode off. The mouse wheel and
  Ctrl + wheel work as usual.

**Where the labels go.** Each label set that has strokes gets a segmentation layer, for example `trace: regions`. The
outlines go into an annotation layer named `trace outlines`, drawn as yellow lines. Turning on Trace mode adds that
layer, and in our runs this closed Neuroglancer's layer panel: click the image layer's name to open it again. The traced
layers use the **Segmentation opacity** set in the sidebar, like model results.

The labels sit on the voxel grid of one pyramid level. The first stroke picks the level that has about one voxel per
screen pixel at the current zoom, and every later stroke uses the same level, at any zoom. To trace at another level,
export what you have, click **Clear**, set the zoom and draw again.

An outline can have at most 10,000 points, and its bounding box at most 16 million voxels at that level. A larger
outline is refused with a message: zoom in, or clear and start again at a coarser zoom.

**The fill runs in Python.** Each outline is filled by `ng.trace.fill` in the page's Python (see
[Python on this view](#python-on-this-view)). The first stroke therefore waits until Python has loaded, and a stroke waits
while another Python job runs. A voxel is filled when its center lies inside the outline. To fill outlines differently,
assign your own function to `ng.trace.fill` in the Python panel. The default is defined in
[`demo/py/ng_prelude.py`](../../demo/py/ng_prelude.py).

**Polylines.** You can also place an outline point by point with Neuroglancer's polyline tool. Turn on Trace mode so
that the `trace outlines` layer exists, open that layer's **Annotations** tab and choose the polyline tool. Ctrl+click
each corner, and Ctrl+click the last corner a second time to finish. Then click **Fill polylines**. Every polyline that
lies on an x-y, x-z or y-z plane is filled with the selected label set, class and stroke, and becomes a traced outline.
We tested **Fill polylines** with polylines added by a script, not with polylines drawn with the tool.

Neuroglancer's own voxel editing (brush, flood fill) is not used. In the pinned build it writes only to zarr volumes on
an S3 store that accepts uploads, not to the page's layers.

![Tracing on the whole slab: a white-matter outline filled at pyramid level 6 (blue), and a smaller erase outline at its
upper right. The sidebar shows the Trace regions panel; its last line reports the erase.](img/trace.jpg)

### Keep traced labels

Traced labels are kept in the page's memory. Reloading the page, choosing another dataset or clicking **Fit whole slab**
drops them. There are two ways to keep them.

**Export labels (JSON)** downloads a file named `labels-trace-<date>-<time>.json` in the format of the
[label schema](../labels/SCHEMA.md). It holds:

- the painted voxels of each label set;
- the outlines, as polygons in micrometers; an erase outline is marked `"mode": "subtract"`;
- a provenance record: `source` human, `tool` allineate.trace, and the annotator.

**Load labels** opens such a file for the same dataset, or the labels inside a `hwseg.project` file. The voxels come
back as they were, and the outlines are drawn but not filled again. If you export again, the file you loaded is kept as
it was, and the strokes made since are added. Only one file can be loaded at a time: export or clear before you load the
next one. A file for another volume, or for another pyramid level than the labels already traced, is refused.

**Copy link to this view** also keeps traced labels, because the `trace outlines` layer is part of the view. The page
that opens the link fills the outlines again with the default `ng.trace.fill`, never with code from the link. A link
redraws at most 500 outlines, each with at most 10,000 points, and at most 64 million voxels in all, and only for the
label sets and classes above. Labels loaded from a file are not in links. Copying warns about that, and also when the
link is longer than 32 KB, which some chat tools and browsers cut off. Send the exported file in those cases.

## Python on this view

Open **Python on this view** at the bottom of the sidebar. It runs Python 3 in your browser with
[Pyodide](https://pyodide.org) (Python compiled to WebAssembly). The first run downloads Pyodide and numpy (about 10 MB)
and can take from a few seconds to a minute. Later runs start at once. Other packages in Pyodide's set (for example
scipy or scikit-image) load when your code imports them. torch and onnxruntime are not available.

| control | what it does |
|---|---|
| **Demo** | Loads a demo into the editor. *(your code)* keeps what you typed. |
| editor | Your code. It is saved in this browser (local storage) and comes back on your next visit. |
| **Run Python on this view** | Runs the code. Printed text and errors appear below the buttons. Errors are shown in red. |
| **Self-test (no image needed)** | Runs a small built-in check on a synthetic volume. It prints PASS or FAIL for each helper and ends with `ALL PASS`. Use it to find out whether Python works in your browser. |

**Demos** ([`demo/py/demos/`](../../demo/py/demos/)). Sizes in the demos are set in micrometers, so each demo gives a
visible result at any zoom and on any stain. A new visitor starts on the blob demo.

| demo | what it shows |
|---|---|
| Hello: mark the view centre | Prints what was read and marks the center of the view. A quick check that reading and writing layers work. |
| Intensity statistics and a suggested window | Percentiles, a text histogram and a suggested `lo` / `hi` window. Writes no layer. |
| Tissue vs background (Otsu) | Smooths the image and thresholds it with Otsu's method. Adds a segmentation layer. |
| Blob detection with sizes in micrometres (DoG) | Difference of Gaussians, with the object size set from the zoom: nuclei when zoomed in, larger structures when zoomed out. Adds a label layer and the blob centers. |
| Local-contrast segmentation | Marks voxels brighter than their surroundings at a scale given in micrometers. |
| Tube / ridge detector | A Hessian ridge filter in the plane: vessels when zoomed in, fiber bundles or sulcal lines when zoomed out. |

**Writing your own code.** The editor already has a module named `ng`, so code can use it without importing it. Calls
to `ng` must be awaited.

```python
v = await ng.read(depth=5)              # the image under the view: v.data is a numpy array (z, y, x) of log(I+1)
print(v)                                # shape, pyramid level, voxel size (um), um per screen pixel
mask = (v.data > 6.0).astype("uint32")  # any integer labels, same shape as v.data; 0 = background
await ng.segmentation(mask, view=v, name="bright")              # adds a segmentation layer "py: bright"
await ng.annotations([[v.plane, 10, 10]], view=v, radii_um=20)  # ellipsoids at (z, y, x) indices of v.data
```

- `ng.read(level=None, depth=9)` reads the visible field of view plus a 15% margin, `depth` planes around the displayed
  plane. By default it picks the coarsest pyramid level whose voxels are no larger than a screen pixel, and goes
  coarser still if the crop would exceed 8 million voxels. The returned view has `data`, `level`, `spacing_um`
  (z, y, x), `origin`, `plane` (the index of the displayed plane in `data`) and `um_per_px`.
- `ng.segmentation(labels, view, name)` adds a segmentation layer named `py: <name>`. `ng.annotations(points, view,
  radii_um, name)` adds an annotation layer of ellipsoids. A layer with the same name is replaced.
- `ng.util` has numpy-only helpers: `gaussian`, `maxfilter`, `peaks`, `otsu`, `balls`, `ridge_inplane`,
  `feature_size_um` and `sigma_vox`, which the demos use, and `fill_polygon`, `simplify_path` and `smooth_path`, which
  tracing uses. Their definitions are in [`demo/py/ng_prelude.py`](../../demo/py/ng_prelude.py).
- `ng.trace` holds the tracing code: `fill` (one outline to a mask; see
  [Trace regions by hand](#trace-regions-by-hand)), and `document` and `load`, which convert traced labels to and from
  the label file.
- One Python job runs at a time.

A Python segmentation layer keeps its code and the view it was computed on, so a shared link can rebuild it (next
section).

![The blob demo at about 6 um per screen pixel: the output under the buttons, and two new layers, the blob labels and the
blob centers (green).](img/python.jpg)

## Share a view

**Copy link to this view** copies a link to the clipboard. The link holds:

- the sidebar choices: dataset, model, depth, opacity and the toggles;
- the full Neuroglancer state: layers, position, zoom, display settings and the selected panel.

Segmentation layers hold their parameters in their source URL: the model, the pyramid level, the region, the z planes
and the image source, or, for a Python layer, its code and view. Whoever opens the link computes them again in their own
browser when Neuroglancer asks for them. Python annotation layers travel inside the link as ellipsoids. The hidden
`hwseg detections` layer is left out to keep the link short. The banner reports the link's size, which is often several
kilobytes.

When you open a link:

- **Model layers** are recomputed on your GPU. You need WebGPU, as for a normal run.
- **Python layers never run without your approval.** The Python panel opens with the code from the link and the message
  that it has not been run. A browser dialog shows the code and asks whether to run it. Python in the page can read
  the page and fetch from the network, so run only code you trust. If you cancel, the layer stays empty.
- **Traced outlines** are filled again with the page's default fill (see [Keep traced labels](#keep-traced-labels)).
- **A model that is now experimental** is shown, with the experimental toggle switched on.
- **A model that is now retired** is kept for this link only, marked *[retired]*, and not run again automatically. The
  banner explains why it was retired.
- **A model the page does not know, or one not made for this stain**, is replaced by the default choice. The banner names
  both.

For a retired or unknown model, the link's *re-run when the view settles* setting is also switched off.

<img src="img/link-python.jpg" width="750" alt="A link with a Python layer, after the dialog was cancelled: the code from
the link is in the editor, the panel says it has not been run, and the banner asks for review.">

## Not built yet

These features are in the plan and tracked as issues. They do not exist on the page today, except for the first part of
#21.

| feature | issue |
|---|---|
| UI modes (Explore, Annotate, Compare, Review, Python workbench). Today there is one sidebar. | [#19](https://github.com/sensein/allineate/issues/19) |
| 2-D annotation with MicroDraw | [#20](https://github.com/sensein/allineate/issues/20) |
| The rest of the drawing tools: a voxel brush with a size, filling across planes in 3-D, and correcting model results by hand. Tracing outlines on a plane exists (see [Trace regions by hand](#trace-regions-by-hand)). | [#21](https://github.com/sensein/allineate/issues/21) |
| Project file: save and reload a whole view, with its annotations, labels, model runs and provenance, in one file. Today a copied link keeps the view (results are recomputed when it opens), and **Export labels** keeps traced labels. | [#22](https://github.com/sensein/allineate/issues/22) |
| Peer-to-peer collaboration: rooms, presence, following another person's view | [#24](https://github.com/sensein/allineate/issues/24) |
| Merging annotations from several people | [#25](https://github.com/sensein/allineate/issues/25) |
| Several channels in one view, each with its own color and range | [#18](https://github.com/sensein/allineate/issues/18) |
| Trained models. The models on the page today are transformers whose weights were written by hand, not trained. | [#12](https://github.com/sensein/allineate/issues/12), [#15](https://github.com/sensein/allineate/issues/15) |

Neuroglancer's own annotation layers (points, lines, boxes, ellipsoids) work as in any Neuroglancer, and they travel
in a copied link as part of its state. We have not tested them, and nothing else stores them.

## When something goes wrong

- **Read the banner first.** Expand it for the log. Errors are marked with `!`.
- **"The Neuroglancer view is not ready yet"** in the Python panel: wait until the banner says `model: ready`, then run
  again.
- **Python does not start:** run the self-test. If it fails to load, the page could not reach jsDelivr.
- **Run is greyed out:** no model is selected, *None (image only)* is selected, or the viewer has not finished loading.
- **Bright bands where strips overlap**, and no model results: the service worker is not running (see
  [Open the viewer](#open-the-viewer)).
- **The region model finished but nothing shows.** The region model labels one plane of a coarse pyramid level. At
  some depths it labels the plane next to the one on the screen, a known bug. The first view after the page opens is
  one of them. Move a few dozen planes in z (Shift + mouse wheel) and run again.
- **A shared link shows layer names but no results**: wait until the banner says `model: ready`. If the layers stay
  empty, click **Regenerate segmentations** (see [Share a view](#share-a-view)).
- **Report a problem** as an issue on [GitHub](https://github.com/sensein/allineate/issues). Include the link from
  **Copy link to this view**, your browser and its version, and the banner log.

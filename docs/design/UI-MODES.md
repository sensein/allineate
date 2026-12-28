# UI modes: Explore, Annotate, Compare, Review and Workbench (design, issue #19)

> **Partly out of date (December 2026).** The page is going to three modes: Explore, Annotate and Review. Compare becomes view sets,
> and Workbench becomes the Run tool in Annotate. What holds now is in [DECISIONS.md](DECISIONS.md), with the mockups to follow in
> [`mockups/2026-12/`](mockups/2026-12/). Where this document says something else, DECISIONS.md is right.

Status: design proposal for review, 2026-12-16. **Implementation (PR #137; the only layout since #176):** the five modes are
the page; it opens in Explore, or in the mode a link names (older links, and the old `?ui=modes` flag, open in Explore).
Every control the sidebar had is in one of the modes. What works and what is still planned per
mode is listed in the PR; screenshots with real data are in [`ui-modes/`](ui-modes/) (taken before main's vector shapes, shape editing, label
picker and regions list, which now sit in Annotate: its tool rail and panel). **Explore (#150)** is now a browser for
DANDI 000108 rather than today's sidebar: every sample (slab) with its stains, voxel size, size, region and a thumbnail
(the coarsest pyramid level, rendered in the page), filters by subject, stain, region and text, and "Open", which loads
the sample with the other stains of its acquisition as channels and shows a viewing layout. The list is the
dandiset's asset listing, read live from the DANDI API (the shell's CSP allows `https://api.dandiarchive.org`, read only;
paged and bounded, no credentials or referrer, checked before use, kept for the browser session). If the API does not
answer, the page lists the snapshot `demo/catalog.json` instead and says so (`python3 scripts/build_catalog.py
demo/catalog.json --built YYYY-MM-DD`: the same listing and the sidecars' voxel size and region, which the live list also
takes from it). The page fetches each sidecar from DANDI's S3 bucket
once per browser session. Today's full panel is in Workbench. **Workbench is going away (#450):** no button leads there, and links and project files no longer name it. It
opens at `?app=workbench`, and by itself for Python code that waits for a yes, until Annotate can run models and Python. **Compare is no longer a mode (#306)**: its
uses are views in Explore and Annotate (`packages/app/src/compare/view-set.ts`), so what is said about it below is history. The rest of
this document is the
proposal as reviewed. The issue asks for wireframes first, feedback from two
users, then Explore, Annotate and Compare. This document is the wireframe step: it proposes the modes, shows them as
mockups, and lists what to ask the two users ([section 11](#11-feedback-from-two-users-questionnaire)).

The screenshots of today's page were taken from `main` (commit c9dcdfb) assembled with `scripts/assemble_pages.sh` and the
pinned Neuroglancer build (547848a), in headless Chromium on an ORCD CPU node with software WebGPU, 1440 x 900 CSS pixels,
device scale factor 2. The data are subject MITU01, YO stain, sample 90, the stitched slab (10 strips). The layout checks in
[section 8](#8-neuroglancer-layouts-in-the-pinned-build) were run in the same job (Slurm job 33364351); the zoomed views
used in the mockups came from a second job (33366990, plane z 1129 at 20 um per pixel). The mockups are static HTML pages
(`docs/design/mockups/`, HTML and CSS only) rendered to PNG by Playwright at the same size and scale factor (Slurm jobs
33367937, 33368115 and 33368122), and stored as JPEG where most of the picture is a photograph, to keep the repository
small; the viewer areas inside them are crops of those screenshots, everything around them is a mock. In the second job the default model ran on
the view ("tissue 84%, white matter 44%, bands I-VI 40%", 159 s), but its segmentation overlay did not appear in the
headless screenshots, so the one overlay in the mockups (Review's yellow outline) is drawn on the mockup.

## Contents

1. [Summary](#1-summary)
2. [Today's page](#2-todays-page)
3. [Who uses the app, and for what](#3-who-uses-the-app-and-for-what)
4. [The five modes](#4-the-five-modes)
5. [Controls per mode](#5-controls-per-mode)
6. [Switching modes: what state carries over](#6-switching-modes-what-state-carries-over)
7. [How the modes map onto the viewer core and today's panels](#7-how-the-modes-map-onto-the-viewer-core-and-todays-panels)
8. [Neuroglancer layouts in the pinned build](#8-neuroglancer-layouts-in-the-pinned-build)
9. [The mode in links](#9-the-mode-in-links)
10. [Implementation plan and acceptance tests](#10-implementation-plan-and-acceptance-tests)
11. [Feedback from two users: questionnaire](#11-feedback-from-two-users-questionnaire)
12. [Open questions](#12-open-questions)

## 1. Summary

- **One page, one Neuroglancer frame, five layouts.** A mode is a layout of the same page: which sidebar panels are
  shown, which Neuroglancer layout and chrome are used, and which layers are visible. Switching modes never reloads the
  Neuroglancer frame, so the view, the layers, the channels, the traced labels, their undo history and the Python runtime
  all survive a switch.
- **Explore** is today's page with the sidebar tidied into sections. **Annotate** gives one large 2-D panel, a tool
  rail, a class palette with keyboard shortcuts and the label set's state, and hides model menus. **Compare** shows two
  (later up to four) Neuroglancer layer groups side by side with linked position and zoom, each with its own layers.
  **Review** steps through a queue of fields of view with Accept / Reject / Unsure and reasons, with Neuroglancer's chrome
  hidden. **Workbench** puts all controls on the left and Python in a pane beside the viewer (40% of the window by default,
  resizable and collapsible, #218), with text, figure and layer outputs.
- **Everything Compare and Review need from Neuroglancer exists in the pinned build** and was checked: a row of two
  layer-group viewers restores from the state, its groups share position and zoom by default, a drag in one moves both,
  a group can be unlinked through the state, and the top bar and layer panel can be hidden through the state
  (`uiControlVisibility`). Swipe or curtain comparison and a per-pane difference do not exist in Neuroglancer.
- **The mode is part of a link** (a new `ui.app` key in today's `#s=` link, because `ui.mode` already means slab or
  strip, plus small per-mode state). Links without it open in Explore, exactly as today.
- **Plan:** a mode framework with Explore unchanged first, then Annotate (on the tracing in main, #42, and the drawing
  tools of #21), then Compare. Review and Workbench follow once the evaluation harness (#16) and the project file (#22)
  have settled their formats.

## 2. Today's page

![Today's page: sidebar on the left, Neuroglancer on the right with its layer panel open on the shader controls](img/today-explore.jpg)

Today the page has one layout: a 320-pixel sidebar and the Neuroglancer frame. Everything is in the sidebar, top to
bottom: the data source (stain, subject, sample, acquisition, whole slab or one strip, seam correction, a pasted link),
the model menu and its options (experimental toggle, object diameter, depth, run, re-run when the view settles, opacity),
three buttons (fit, copy link, regenerate), the **Trace regions** panel (#42), the **Python on this view** panel, an info
list and notes. On branch `issue-18-multichannel` (#52) a **Channels** panel joins below the link box.

With both collapsible panels open, the sidebar is 2,968 CSS pixels tall (3.3 screens at 900 pixels) and holds 35 inputs,
selects, buttons and text areas. A person who traces regions scrolls past the model menu to reach the trace controls; a
person who writes Python scrolls past both. The trace panel and the model panel both act on the same Neuroglancer view,
but nothing tells the person which one is active. In Trace mode a left drag draws instead of panning, and the only way
to pan is to untick Trace mode.

<img src="img/today-sidebar.jpg" alt="Today's sidebar with the Trace regions and Python panels open: 2,968 CSS pixels tall" width="220">

## 3. Who uses the app, and for what

| Who | Typical task | What gets in their way today |
| --- | --- | --- |
| **Visitor / explorer** (a neuroscientist, a student, a reviewer of a paper) | Pick a subject and stain, look at a slab, zoom into cortex, run a stable model on the view, copy a link. | Little: the page is built for this. The trace and Python panels are noise for them. |
| **Annotator** (a trained lab member labeling regions, layers or cells for the gold set or for training) | Trace tissue, cortex, white matter and layers I-VI plane by plane; mark cells; correct a model result; save the work with provenance. QA.md asks for blind gold annotation: no model or pseudo-label overlays. | Controls spread over a long sidebar; no class palette or shortcuts beyond undo/redo; panning needs Trace mode off; no "blind" switch that hides model layers; no plane navigator; no save other than "Export labels". |
| **Model developer** (trains and evaluates models, #12, #14, #16) | Put two models, or a model and the image, or two stains side by side at the same place and zoom; run both on the same view; see where they disagree. | One view at a time. Comparing means switching layers on and off, or two browser windows that do not follow each other. |
| **Reviewer / curator** (QA, adjudication of the gold set) | Step through sampled fields of view (gold-set strata, the harness's worst cases, random views in tissue), accept or reject each model result or annotation, adjudicate between two annotators. | No queue; each view must be opened by hand; decisions are not recorded anywhere. |
| **Analyst / programmer** | Write Python on the view (Pyodide), produce layers, numbers and figures. | The editor is a 14-row text area in the sidebar; outputs are text only, capped at 12 lines; no figures. |

These five groups map one-to-one onto the five modes. The issue asks for feedback from two users: one annotator and
one model developer cover the three modes built first (Explore, Annotate, Compare).

## 4. The five modes

A bar at the top of the page holds the mode switch, the current data source as one line (subject, stain, sample, slab
or strip), the status line that today is the banner, and the actions every mode has: copy link, and save or open a
project file (#22). The bar replaces today's banner row, so the page loses no height.

### Explore (today's page)

![Explore mockup](img/mode-explore.jpg)

- **For:** visitors and anyone starting a session. The default mode, and the mode of every link that names no mode.
- **Tasks:** choose data; look; run a stable model on the view; adjust channels and display; copy a link.
- **Layout:** sidebar with sections **Data**, **Channels** (#52), **Model**, **Display** and **About**; Neuroglancer with
  its top bar and layer panel, layout `xy` (the person can pick `4panel`, `xy-3d` and the others from Neuroglancer's own
  menu).
- **Hidden:** the trace controls and the Python editor (one click away in Annotate and Workbench). Today's
  "Python on this view" demos stay reachable as a link to Workbench.
- **Change from today:** the content is the same; it is grouped, and the long notes move under **About**.

### Annotate

![Annotate mockup](img/mode-annotate.jpg)

The layout has changed since. The tools stand in one bar, each an icon with a word: Select, Freehand and Polygon. Beside them are the
label, the options of the tool in use, undo and redo, and the planes with a mark for each plane that has annotations. On the image are what the tool does, the
stains, Display, views, place, scale bar and zoom. What is needed less often is under •••. **Close and fill** is one setting for both
drawing tools and is off at the start, so a stroke stays a line until someone fills it. There is no Line tool: Freehand and Polygon without a
fill draw lines. Lines drawn before still load. See section 4 of docs/user/GUIDE.md.

The right panel has only the annotations (`packages/app/src/modes/annotate-panel.ts`): the list grouped by label, and a box for the
selected shape. A label is chosen by its heading or its number key, in the label's menu in the bar, or added with ＋. One shape has one
label, and one label has one color. A class that is chosen takes the place of a typed label. **Undo** brings the typed label back as it
was; shapes drawn after the class was chosen are undone first. A name of its own is stored only when a person types it (`properties.name` in docs/labels/SCHEMA.md).
The others are named after their label, with a number in the order of drawing (the time stored with each shape), so a shape keeps its number
when a file is opened. Typed names are free text: the page says so before they go into a project file, a link or a label file.
Each row ends with a trash. It works on a shape that is not selected, and the message has **Undo**; a double click deletes one shape only (#410).
The tools for the selected shape (Fill, Open or Close, Simplify, Delete point) are in the bar, like the drawing tools: an icon with a word. The bar
has the trash only while the row is not on the screen. Settings for new shapes and the results of software are under •••.

- **For:** annotators.
- **Tasks:** trace regions and layers on a plane, move from plane to plane, correct a model result, mark cells, review
  what was drawn on this plane, save with provenance.
- **Layout:** one large 2-D panel (`xy` by default; `xz` or `yz` from a plane switch). A tool rail on the left edge of the
  viewer: pan, freehand (today's trace), polygon, brush and eraser (#21, when they land), fill, point. A right-hand panel
  with the **label set** (tissue, regions, layers, cells), the **class palette** (each class with its color and a number key
  1-9), the stroke mode (add / subtract), undo and redo, the outlines on this plane, the **reference overlay** (a model
  result to correct, with an opacity slider and a key to flash it), the annotator name, and **Save**. Advanced settings
  (simplify, smooth) fold away. A plane navigator under the viewer: the plane number, previous and next, and a slider.
- **Neuroglancer:** layout `xy`, layer panel hidden (`uiControlVisibility.showLayerPanel: false`), top bar kept for the
  coordinates.
- **Blind mode:** a switch that hides every model and pseudo-label layer and every other annotator's labels, for gold
  annotation as QA.md requires. A blind session records that it was blind in the label provenance (`params.blind: true`).
- **Pointer:** in Annotate the left button draws with the selected tool; the middle button, or Space with the left button,
  pans; the wheel zooms. This removes today's "untick Trace mode to pan". It needs a change in `demo/trace-ui.js`, which
  belongs to #21, so this document only asks for it.
- **2-D annotator:** a tab at the top of the viewer switches between Neuroglancer and the MicroDraw pane proposed in #20.
  The mode itself does not depend on MicroDraw.
- **Hidden:** the data pickers (the top bar's data line opens them), the model menu (a "start from model result" button
  copies a model's labels into the editable label set, #21), the Python editor (`ng.trace.fill` stays editable in
  Workbench).

### Compare

![Compare mockup](img/mode-compare.jpg)

- **For:** model developers, and anyone comparing stains.
- **Tasks:** show A and B at the same place and zoom: two models, a model and the image, two runs of one model with
  different parameters, two stains of one acquisition, two annotators' labels (adjudication, with Review). Run both models
  on the same view. See and count where they disagree.
- **Layout:** two Neuroglancer layer groups side by side, each with a header: what it shows (stain or channel, model,
  run, label set) and its own layer bar. Above them: link toggles (position, zoom, plane), swap A and B, "run both on this
  view", and a **disagreement** toggle. Below them: numbers for the current view (counts, matched objects, Dice), computed
  by the same code as the evaluation harness (#16) so the viewer and the report agree.
- **Neuroglancer:** `layout: {"type": "row", "children": [{"type": "viewer", "layers": [...A], "layout": "xy"},
  {"type": "viewer", "layers": [...B], "layout": "xy"}]}`; each group's position and zoom are linked to the root by default
  ([section 8](#8-neuroglancer-layouts-in-the-pinned-build)). Image and model layers can appear in both groups (a layer
  can belong to several groups) without a second copy of the data.
- **Disagreement:** a third segmentation layer computed in the page from A and B on the view (agree, only A, only B),
  shown in both groups. Neuroglancer has no swipe or curtain mode; the disagreement layer and flashing a group (a key toggles
  B's visibility) replace it.
- **Hidden:** trace tools, Python, the long model notes.

### Review

![Review mockup](img/mode-review.jpg)

- **For:** curators and QA.
- **Tasks:** step through a queue of fields of view, look at each result for a few seconds, decide Accept / Reject /
  Unsure with a reason, add a note, move on; send a bad one to Annotate to fix; adjudicate two annotators.
- **Queue sources:** the gold-set strata of the snapshot bank (QA.md: stain x level x tissue type), the evaluation
  harness's worst cases (#16), or random fields of view in tissue of the open slab, stratified by zoom level. A queue item
  is a view (position, zoom, plane, layout), the layers to show (a model run's parameters, or a label document), and the
  question asked.
- **Layout:** a queue list on the left (item, status, a thumbnail); one large chromeless Neuroglancer panel
  (`uiControlVisibility: {"showTopBar": false, "showLayerPanel": false}`, checked); on the right the decision panel:
  **Accept (A)**, **Reject (R)**, **Unsure (U)**, reason chips (missed regions, false positives, boundary off, artefact,
  wrong scale), a note, the progress, "back to the item's view", and "fix in Annotate".
- **Output:** one review record per item (item id, decision, reasons, note, reviewer, time, model run or label document,
  view), saved in the project file (#22) and exportable as JSON and CSV. A reviewer's acceptance is the only way an
  annotation enters the gold set (security review, #26: "Only a reviewer's acceptance promotes annotations to the gold
  set"). Display names are self-asserted until #25 adds signatures; the record says so.
- **Hidden:** everything not needed to decide. Panning and zooming stay possible; "back to the item's view" undoes them.

### Workbench

![Workbench mockup](img/mode-workbench.jpg)

- **For:** analysts and developers.
- **Tasks:** write and run Python on the view (`ng.read()`, `ng.segmentation()`, `ng.annotations()`, the demos), look at
  text output, figures and tables, and the layers the code wrote; redefine `ng.trace.fill`. `ng.read()` gives voxels
  without data (strip padding, chunks missing from the store, outside the strips of a slab) as NaN with `v.valid` False;
  the `ng.util` helpers skip them, `v.filled()` serves scipy, and `ng.segmentation()` writes 0 there.
- **Layout:** all controls on the left, Neuroglancer in the middle, the Python pane on the right (below the viewer under
  820 px) behind a divider that resizes and collapses it (#218): demo picker, editor, Run, Self-test, and
  an output area with tabs **Console**, **Figures** (PNG images the code emits, for example from matplotlib) and **Layers**
  (the layers the last runs wrote, with show/hide and remove).
- **Security:** Workbench changes nothing about who may run what. Code carried by a link is still shown and must be
  approved, and the H1 sandbox of the security review (#26) is a precondition for loading code from links into this mode.
- **Hidden:** model menu, trace tools.

## 5. Controls per mode

Rows are today's controls (and the ones the modes add); "fold" means present but collapsed. The rule behind the table:
a mode shows what its task needs on every visit, folds what it needs sometimes, and hides the rest.

| Control | Explore | Annotate | Compare | Review | Workbench |
| --- | :-: | :-: | :-: | :-: | :-: |
| Data: stain, subject, sample, acquisition, slab/strip, seams, paste link | show | top-bar line | top-bar line | queue decides | top-bar line |
| Display panel (#374): one button at the lower left of the image | fold | fold | per group | fold | fold |
| Model menu, experimental toggle, diameter, depth | show | hide | per group | hide | hide |
| Run on this view, re-run when settled | show | hide | "run both" | hide | via Python |
| Segmentation opacity | show | reference overlay | per group | show | fold |
| Fit whole slab, regenerate segmentations | show | fold | fold | hide | fold |
| Copy link, save / open project | top bar | top bar | top bar | top bar | top bar |
| Even illumination: on or stored (#273) | top bar | top bar | top bar | top bar | top bar |
| Strips where the files put them (#374) | Display, More | Display, More | Display, More | Display, More | Display, More |
| Trace: label set, class, stroke, undo/redo, clear | hide | show (palette) | hide | hide | hide |
| Trace: simplify, smooth, polylines, export/load JSON | hide | fold | hide | hide | hide |
| Annotator name | hide | show | hide | reviewer name | hide |
| Python editor, demos, run, self-test, output | hide | hide | hide | hide | show |
| Info list, legend | show | fold | per group | item info | fold |
| Notes (models, reference models, licenses) | About | hide | hide | hide | hide |
| New: tool rail, plane navigator, blind switch | hide | show | hide | hide | hide |
| New: A/B pickers, link toggles, swap, disagreement, view numbers | hide | hide | show | hide | hide |
| New: queue, Accept / Reject / Unsure, reasons, note, progress | hide | hide | hide | show | hide |
| New: Figures and Layers output tabs | hide | hide | hide | hide | show |
| Neuroglancer top bar / layer panel | show / show | show / hide | show / per group | hide / hide | show / show |

## 6. Switching modes: what state carries over

![What carries over a mode switch](img/mode-state.png)

The page keeps one **session**; a mode is a view of it. A switch changes the shell's CSS grid, Neuroglancer's layout and
`uiControlVisibility`, and the visibility of some layers. It does not recreate the Neuroglancer frame (today `open()`
replaces the iframe; a mode switch must not call it).

| State | Where it lives | On a mode switch |
| --- | --- | --- |
| Data selection (subject, stains, sample, acquisition, slab/strip, seams) | shell | kept; all modes share it |
| View: position, zoom (`crossSectionScale`), orientation, plane | Neuroglancer state | kept. Zoom is kept as a scale (micrometres per pixel), not as a field of view: in Compare each group is half as wide and shows half the field at the same scale, so a model chooses the same pyramid level in both modes |
| Layout | Neuroglancer state | set by the mode; each mode remembers the person's last layout within it |
| Image and channel layers, display windows (#52 channel state `ui.ch`) | Neuroglancer layers + shell | kept |
| Model result layers (`allineate ...`; `hwseg ...` in older links) | Neuroglancer layers, served from memory | kept; Annotate shows one as the reference overlay, blind mode hides them all |
| Traced labels (`trace: <task>`, `trace outlines`), undo/redo stacks | the trace store in the Neuroglancer page (#42) | kept: the frame is not reloaded, so the store and its history survive |
| Python runtime, `hw-py-code` | Neuroglancer page, `localStorage` | kept |
| Annotate tool settings (task, class, stroke, simplify, smooth, blind) | shell | kept for the next visit to Annotate |
| Compare pairing (A, B, link flags) | shell + Neuroglancer layout | kept; B's extra layers are hidden outside Compare, never deleted |
| Review queue, cursor, decisions | shell (and the project file) | kept; leaving Review mid-queue and coming back resumes at the same item. Another slab ends the queue (it belongs to its strips, #249); the page asks first when decisions are not exported |
| Workbench outputs (figures, console) | shell | kept for the session |

Rules:

1. A mode switch never deletes a layer and never drops labels. A mode may hide layers it does not use; it restores their
   visibility when the person comes back to the mode they came from.
2. Visibility changes go through `ViewerCore.patchLayer` (#52) or `setLayers`, which restore only the layer list, never
   the view (the viewer core's rule, PR #48).
3. A switch that would lose work (none in this design) must ask first.
4. A switch is undoable by switching back: the previous mode's layout and visibility are restored from what it
   remembered.

## 7. How the modes map onto the viewer core and today's panels

**Viewer core (`packages/core`, branch `issue-3-viewer-core`, PR #48).** `ViewerCore` already gives `state()`, `layers()`,
`setLayers()`, `addLayer()`, `removeLayer()`, `setSelectedAlpha()`, `getFov()`, `onViewSettled()`, `position()`,
`dimensionNames()`, `displayDimensionIndices()` and `slicePanelAt()`; #52 adds `patchLayer()`. The modes need:

- `setLayout(layout)`: restore only the layout (`viewer.layout.restoreState`), validated against the names the build
  accepts. An unknown name is silently replaced by `xy` in the pinned build (checked: `side-by-side` came back as `xy`),
  so the core must validate before restoring.
- `setUiVisibility({showTopBar, showLayerPanel})`: the `uiControlVisibility` state key.
- `getFov(panel?)` and `slicePanels()`: with two layer groups there are two cross-section panels. Today the hook reads
  the field of view from the first panel (`probeFov` in `demo/ng-hook.js`) and a model run covers that panel only; in
  Compare the groups are linked, so the first panel's field of view is the field of both, but the core should say which
  panel it measured.
- Nothing else: layer groups and links are plain Neuroglancer state.

**App (`packages/app`).** The mode logic is pure and testable in node: `modes.ts` with the mode table (panels, layout
preset, chrome, layer rules), `applyMode(session, mode) -> {layout, ui, patches}`, `encodeMode/decodeMode` for links, and
the per-mode state types. The DOM side is the shell.

**Today's panels.**

| Panel | Today | In the modes |
| --- | --- | --- |
| Data pickers, link box (`demo/shell.js`) | top of the sidebar | Explore sidebar; the top-bar data line elsewhere |
| Channels (`demo/channels-ui.js`, #52, branch `issue-18-multichannel`) | `<details id="chanpanel">` | Explore sidebar; per-group picker in Compare (one channel state; each group lists the channel layers it shows) |
| Model menu and run (`demo/shell.js`, hook `run()`) | sidebar | Explore sidebar; Compare's group headers and "run both" |
| Trace regions (`demo/trace-ui.js` + shell controls, #42) | `<details id="tracepanel">` | Annotate's right panel and tool rail. The controls keep their ids and drive `window.__hwNg.trace.set()` as today; the palette is a new rendering of the class select |
| Python (`demo/shell.js` + `window.__hwNg.runPython`) | `<details id="pypanel">` | Workbench's pane beside the viewer (below it under 820 px), with a draggable divider and a collapse handle; open state and size kept per browser (#218); output tabs are new |
| Banner (`demo/banner.js`) | top row | merged into the top bar's status |
| Info list, legend | sidebar | Explore; item info in Review |

The trace panel and its viewer glue belong to #21 (in progress: #145, #147, #148, #149). This design changes where the controls are
drawn, not what they do. The two requests to #21 are: pan with the middle button or Space while a drawing tool is active,
and an API to list the outlines on the current plane for Annotate's list.

## 8. Neuroglancer layouts in the pinned build

Checked on the pinned build (547848a) in the running app, by restoring each value through the viewer and reading the
state back (the `FACT` and `CHECK` lines below are from the log of Slurm job 33364351):

| What | Result |
| --- | --- |
| Layout names | `xy`, `xz`, `yz`, `3d`, `4panel`, `4panel-alt`, `xy-3d`, `xz-3d`, `yz-3d` are accepted. `side-by-side` is not a layout; it was replaced by `xy` without an error. |
| Row of two layer-group viewers | `{"type": "row", "children": [{"type": "viewer", "layers": ["slab (10 strips, stitched)"], "layout": "xy"}, {"type": "viewer", "layers": ["NN slab (11 strips)"], "layout": "xy"}]}` restores and reads back unchanged. Each group has its own layer bar. `column` is the vertical form; children nest. |
| Linked by default | Neither group carries `position` or `crossSectionScale` in the state, which means linked to the root. A drag in the left group moved the shared position from [24909.5, 9271, 1129.5] to [35503.9, 12041.2, 1129.5], and the right group followed (screenshot below). |
| Unlinking | `position: {"link": "unlinked", "value": [...]}` on a group restores and reads back. The other link types are `linked` and `relative`; zoom, orientation, depth and the 3-D projection have the same switches (`crossSectionScale`, `crossSectionOrientation`, ...). Neuroglancer's own group menu offers the same choices. |
| Hidden chrome | `uiControlVisibility: {"showTopBar": false, "showLayerPanel": false}` restores and hides the top bar and the layer panel. |
| Not available | Swipe / curtain between layers; a difference of two layers; per-pane sizes other than `flex` weights. |

![Two layer groups side by side: YO on the left, NN of the same acquisition on the right, linked](img/ng-compare-row.jpg)

The right group's NN window was set by hand for this check (lo 2.5, hi 6.8, gamma 0.6) and is too bright; the point is
the layout. The Compare mockup uses a later screenshot of the same layout (job 33366990) with lo 3.6, hi 8.2, gamma 1. The model hook (`demo/ng-hook.js`) assumes one cross-section panel in a few places (`probeFov` takes the
first panel; a run forces `layout: 'xy'` when it has to reset the view). Compare must go through the viewer core's
`getFov(panel)` and must not reset the layout; this is part of the Compare work, not of the core PR.

## 9. The mode in links

Today a link is `index.html#s=<JSON>` with `{"v": 1, "ui": {...sidebar choices...}, "ng": {...Neuroglancer state...}}`,
plus the short forms `?stain=YO&sample=98` and `#id=<zarr id>` (`demo/shell.js`). The proposal adds optional keys and
keeps `v: 1` (an older page ignores unknown `ui` keys and opens the view in today's layout):

```json
{
  "v": 1,
  "ui": {
    "sub": "MITU01", "stain": "YO", "sample": "98", "mode": "slab",
    "app": "compare",
    "compare": { "a": "slab (12 strips, stitched)", "b": "NN slab (12 strips, stitched)", "link": ["position", "zoom", "plane"] },
    "annotate": { "task": "regions", "cls": 5, "stroke": "add", "blind": false },
    "review": { "queue": "<same-origin URL or project entry>", "sha256": "<hash>", "i": 6 }
  },
  "ng": { "layout": { "type": "row", "children": [ "..." ] }, "uiControlVisibility": { "showTopBar": true } }
}
```

- `ui.app` names the mode (`explore`, `annotate`, `compare`, `review`, `workbench`). Today's `ui.mode` already means
  "slab or strip", so the new key needs another name; `app` is a placeholder for the review. The short form is
  `?app=compare`.
- Per-mode state is small. A Review queue is never inlined: the link names a queue file by a same-origin URL or a project
  entry, with its SHA-256, and the cursor. The queue is validated and size-capped like a project file (#26's
  requirements for project files apply).
- The Neuroglancer part carries the layout (for Compare, the row of groups) and `uiControlVisibility`; both pass through
  the state sanitizer the security review asks for (M3).
- A link with an unknown mode opens in Explore with a notice in the status line, the same way a link naming a retired
  model is handled today.
- Links stay under the 32 KB warning the shell already gives; per-mode state adds well under 1 KB.

## 10. Implementation plan and acceptance tests

**Step 0 (this document).** Wireframes; feedback from two users with the questionnaire below; revise; decide the open
questions.

**Step 1: mode framework, Explore unchanged.** `packages/app/src/modes.ts` (pure); `ViewerCore.setLayout`,
`setUiVisibility`, `getFov(panel)`; the shell's sidebar split into section components; the top bar with the mode switch
(only Explore enabled). Acceptance:

- Unit (Vitest): every control of today's sidebar belongs to Explore; `applyMode` is idempotent; `encodeMode/decodeMode`
  round-trip; an unknown mode decodes to Explore with a notice.
- End to end (Playwright): `shell_link_test` and every existing test pass unchanged; a link without `ui.app` opens
  exactly today's state (same Neuroglancer JSON after load).

**Step 2: Annotate.** Right panel, palette with number keys, tool rail (freehand from #42 first, the #21 tools as they
land), plane navigator, blind switch, reference overlay, Save through the project file (#22) when it exists, export JSON
until then. Acceptance:

- Switching Explore -> Annotate -> Explore keeps `position`, `crossSectionScale`, the layer list (names and visibility),
  the channel state and the traced labels; the Neuroglancer frame is the same window object before and after (no
  reload); the trace store's voxel count and undo depth are unchanged.
- A stroke right after switching to Annotate fills; Ctrl+Z undoes it; switching away and back keeps the redo.
- Number keys select classes; blind mode hides every `hwseg` layer and records `blind: true` in the provenance of the
  next stroke.
- The visible controls in Annotate equal the table in section 5 (a snapshot of visible control ids).

**Step 3: Compare.** Row of two groups, group headers, link toggles, swap, "run both", disagreement layer, view numbers
from the harness code. Acceptance:

- Entering Compare creates two linked groups; a drag in A moves B (position equal after the drag); unlinking position
  makes them independent; relinking restores a shared position.
- "Run both" produces one result layer per group on the same field of view (the field of view used by both runs is
  identical and covers the visible panel).
- The disagreement counts on a synthetic pair (two known label arrays served as virtual volumes) equal the harness's
  numbers for the same arrays.
- Copy link in Compare, open in a fresh browser profile: same mode, same layout JSON, same layers per group.
- Leaving Compare hides B's extra layers and restores Explore's layout; coming back restores the pairing.

**Step 4: Review and Workbench**, after #16 (worst-case list format) and #22 (project file). Review acceptance: a queue
of 20 synthetic items is stepped through with the keyboard only (A, R, U, J/K); decisions survive a reload through the
project file; "fix in Annotate" opens the item's view in Annotate and "back to Review" returns to the same item.
Workbench acceptance: a demo that emits a figure shows it in Figures; a demo that writes a layer lists it in Layers; code
from a link is not run without approval in Workbench either.

Performance target for every step: a mode switch takes under 300 ms and fetches no new image chunks unless the visible
field of view grows.

## 11. Feedback from two users: questionnaire

For one **annotator** and one **model developer** (or curator). About 30 minutes each, with the mockups in this document
(or the HTML mockups in `docs/design/mockups/` opened in a browser) and today's page side by side. Record answers in the
issue; do not record names without consent.

**Warm-up**

1. What do you do with the viewer today, and how often? Which panel do you use most?
2. What did you last try to do that took longer than it should have?

**Tasks on the mockups** (think aloud; note where they look first and what they expect to click)

3. (Annotator) You must trace cortex and white matter on the next 5 planes of this slab without seeing any model result.
   Show how you would do it in the Annotate mockup. What is missing? Which keys would you expect?
4. (Model developer) You want to see where model A and model B disagree in cortex at 4 um per pixel. Show how you would do
   it in the Compare mockup. What numbers do you want under the two panes?
5. (Both) You found a bad result while reviewing. How do you get to the place where you can fix it, and back?

**Ratings** (1 = strongly disagree, 5 = strongly agree, for each mode shown)

6. The mode shows what I need for its task without scrolling.
7. I could tell which mode I was in, and how to leave it.
8. I would trust that switching modes keeps my work.

**Open questions**

9. Which control that the mockup hides would you miss? Which one shown would you never use?
10. Two panes or four in Compare? Side by side, or one pane with A and B flashing?
11. Should Annotate start blind (no model layers) by default?
12. Anything a mode should do that none of them does?

The answers decide the open questions below and the order of steps 2 and 3.

## 12. Open questions

- **Name of the link key** for the mode (`ui.app` here, because `ui.mode` is taken).
- **Annotate's default:** blind or with the reference overlay. QA.md requires blind for gold views; training
  annotations may start from a model result.
- **Compare with more than two groups:** a 2 x 2 grid (`column` of two `row`s) costs four times the rendering, and models
  run per group. Two first.
- **Where Review queues come from** in practice: the harness (#16) does not write a per-view worst-case list yet, and the
  gold-set manifest of QA.md is not built yet. Until then, random views in tissue of the open slab.
- **Mobile and narrow windows:** today's page stacks the sidebar above the viewer under 820 pixels. Annotate and Compare
  need width; on a narrow window they could fall back to Explore with a notice.
- **The two users:** the issue asks for feedback from two people; who they are is for the maintainers to choose.

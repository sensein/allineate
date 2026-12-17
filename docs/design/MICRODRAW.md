# MicroDraw as the 2-D annotator (design, issue #20)

Status: design proposal for review, 2026-12-16. No product code. The investigation reads MicroDraw's public source; a
throwaway spike (kept out of the repo) checks the two questions the design rests on: tiles of our virtual volume served to
OpenSeadragon in a sandboxed frame, and the coordinate mapping between that frame and Neuroglancer. The two figures in
sections 1 and 8 are static HTML pages (`docs/design/mockups/`, HTML and CSS only) rendered to PNG by Playwright
(1440 x 900 CSS pixels, device scale factor 2, Slurm jobs 33367937 and 33368115). The pane wireframe is stored as JPEG to
keep the repository small; its viewer areas are crops of real screenshots.

## Contents

1. [Summary and recommendation](#1-summary-and-recommendation)
2. [MicroDraw as it is](#2-microdraw-as-it-is)
3. [What a client-only MicroDraw needs](#3-what-a-client-only-microdraw-needs)
4. [Overlap with the tracing in main (#42) and Neuroglancer's own tools](#4-overlap-with-the-tracing-in-main-42-and-neuroglancers-own-tools)
5. [Integration options compared](#5-integration-options-compared)
6. [Tiles: the displayed plane as DZI](#6-tiles-the-displayed-plane-as-dzi)
7. [Coordinates: MicroDraw, Neuroglancer and the label schema](#7-coordinates-microdraw-neuroglancer-and-the-label-schema)
8. [Keeping MicroDraw and Neuroglancer in sync](#8-keeping-microdraw-and-neuroglancer-in-sync)
9. [Annotations: mapping, rasterizing, import, export, project file](#9-annotations-mapping-rasterizing-import-export-project-file)
10. [Security](#10-security)
11. [Licence](#11-licence)
12. [Feasibility spike](#12-feasibility-spike)
13. [Implementation plan and acceptance tests](#13-implementation-plan-and-acceptance-tests)
14. [Proposed upstream contribution](#14-proposed-upstream-contribution)
15. [Open questions](#15-open-questions)

## 1. Summary and recommendation

**What MicroDraw is.** A GPL-3.0-or-later web application by Roberto Toro's group: a Node/Express server with MongoDB
(users, projects, annotations), GitHub and local login, a WebSocket server for chat and live updates, and an editor front
end built on OpenSeadragon 6.0.2 (tiles) and Paper.js 0.12.15 (vector drawing). It reads Deep Zoom (DZI) images, JSON
lists of tile sources (one per slice), OME-Zarr stores and, through a separate service, CZI and TIFF files. Annotations
are Paper.js paths stored per image, slice and project on its server; a browser stash keeps work that could not be saved.

**Integration decision: a sandboxed iframe and a MessageChannel, not a component.**

- The security review (#26, branch `issue-26-security-review`) requires an opaque-origin `<iframe sandbox="allow-scripts">`
  for MicroDraw, with messages over a `MessageChannel`, its own CSP and its server features turned off.
- MicroDraw's editor is a global singleton (`window.Microdraw`, a global `paper`, a global OpenSeadragon), loads about 40
  scripts from absolute paths (`/lib/...`, `/js/...`), and brings its own CSS and toolbar. As a component in our page it
  would share our origin, our globals and our CSP; in a frame it keeps its own.
- A frame that talks only through messages keeps MicroDraw a separate program from allineate, which is the clearest
  position under the GPL ([section 11](#11-licence)).
- Upgrades stay independent: the frame loads a pinned, vendored MicroDraw build; our side only speaks the message
  protocol.

**Does it still add value, given the tracing in main?** Partly. #42 already traces freehand regions on any 2-D panel of
Neuroglancer, fills them into the label sets with provenance, undo and export. Neuroglancer's pinned build also has
polyline annotations and voxel-editing tools. What MicroDraw adds is **editing of outlines after they are drawn** (move,
add and delete vertices, Bezier and polygon conversion, simplify), **boolean region operations** (add, subtract, split),
**threshold contour finding**, text and rectangle notes, **label sets with colors and ontology links** and a region list,
and an annotator interface that people in neuroanatomy already know. It costs a second viewer, a second coordinate
system to keep in sync, a licence question, and either upstream changes or a fork.

**Recommendation.**

1. Keep Neuroglancer with #42 and the drawing tools of #21 as the primary annotator. Do not block #21 or the project
   file (#22) on MicroDraw.
2. Build MicroDraw as an optional **2-D editor pane** in Annotate mode (#19), with the integration above, once two
   conditions hold: (a) the maintainers accept the licence position in [section 11](#11-licence), and (b) MicroDraw accepts
   the host API extension in [section 14](#14-proposed-upstream-contribution), so that we vendor an upstream release instead of
   a fork. Both need people; neither is code.
3. Before building, ask the two users of #19's questionnaire whether they need vertex editing and region operations. If
   only vertex editing is wanted, adding it to #21's tools may be cheaper than a second viewer.

The acceptance criterion of the issue (trace a polygon in MicroDraw on the slab, see it in Neuroglancer at the same place,
saved in the project file) is reachable with this design; the spike checks the parts that could have made it impossible
(tiles into a sandboxed frame, and the coordinate mapping).

![What runs where: our page (label document, viewer core, VolumeHost with a new dzi provider, a MicroDraw bridge) and the sandboxed frame (a vendored client-only MicroDraw with a port-backed host), joined by one MessageChannel](img/microdraw-architecture.png)

## 2. MicroDraw as it is

Read from a shallow clone of `https://github.com/neuroanatomy/microdraw` at commit
`34c26803bdfd8315847273b41aaa7f1f8ae5760e` (2026-12-04, "better czi loading"), on ORCD under
`allineate-work/tmp/microdraw-src/`. Nothing from it was installed or run, except its vendored copy of OpenSeadragon 6.0.2
(BSD-3-Clause), which the spike loaded in a headless browser inside a Slurm job.

**Licence.** `LICENSE.md` is the GNU GPL version 3; `package.json` says `"license": "GPL-3.0"`; the README says "GNU GPL v3
or any later version". Vendored libraries keep their own licences: OpenSeadragon 6.0.2 (BSD-3-Clause), Paper.js 0.12.15
(MIT), OMEZarrTileSource 0.2.0 (MIT), Vue 2.7.16 (MIT). `nwl-components` 3.9.0 (the toolbar frame and panels, same
authors) states no licence in the lock file; that needs checking before vendoring.

**Server** (`app/app.js`, `app/routes/`, `app/controller/`). Express with Mustache views; MongoDB for annotations, projects
and users (`MONGODB`); Passport with GitHub and local strategies; a WebSocket server (`microdrawWebsocketServer`) for chat
and live updates between users; routes `/data` (the editor page), `/project`, `/user`, `/admin`, `/api` (annotations, with
token access), `/getJson` (fetches a dataset description on the browser's behalf), `/getTile`, `/embed.js` and
`/data/embed`. The embed is a separate, read-only viewer by design (`embed-page.js`: "No drawing, editing, saving, upload,
scripting or chat"), so it cannot be used to annotate.

**Editor front end** (`app/public/js/`).

- `data.mustache` fetches `/microdraw` (an HTML fragment the server renders, with nwl-components' toolbar), attaches it to
  a shadow root, loads `/js/microdraw.js` and calls `Microdraw.init(shadowRoot)`.
- `microdraw.js` (2,999 lines) is one singleton object, `window.Microdraw`. `init(dom, host)` loads its scripts and
  configuration (`/js/configuration.json`: 31 tools, `useDatabase: true`), reads URL parameters (`source`, `slice`,
  `project`, `displayTools`, `layers`), loads the label set, then the dataset description, then opens OpenSeadragon.
- OpenSeadragon draws the image; a Paper.js canvas lies on top and follows the OpenSeadragon viewport in `transform()`.
- Tools (`app/public/js/tools/*.js`): select, move, draw (freehand), drawPolygon, drawLine, addPoint, deletePoint,
  addRegion, subtractRegion, splitRegion, simplify, toPolygon, toBezier, rotate, flipRegion, copy, paste, delete, undo,
  redo, findContours (threshold contours from the displayed pixels), textAnnotation, rectangleAnnotation, layers (overlay
  other datasets with opacity), color, screenshot, save, and navigation.
- `web-host.js` defines a **host**: "The viewer asks its host for what depends on where it runs: `Microdraw.init(dom,
  host)`. ... Another host (the desktop application's) is passed to init ... More of what the viewer does with the server
  is to move here, one area at a time." Today a host has one method, `labelSet()`. This is the seam an embedding needs
  ([section 14](#14-proposed-upstream-contribution)).

**Coordinates.** Paper.js coordinates are scaled so that the image width is `magicV = 1000` units (`microdraw.js`,
`transform()`; `rectangleAnnotation.js`: "pixelsPerUnit = source.width / magicV"). A vertex `(u, v)` of a stored region is
at full-resolution image pixel `(u * W / 1000, v * W / 1000)`, where `W` is the width of the slice's tile source. The value
is fixed, not set per image.

**Tile formats** (`page-helpers.js`, `loadSourceJson`). The `source` parameter names:

- one Deep Zoom image (a `.dzi` XML description; an optional `PixelsPerMeter` attribute sets the scale bar);
- a JSON list `{"tileSources": [...], "pixelsPerMeter": ..., "names": [...], "fileID": ...}`, one entry per slice; an entry is
  anything OpenSeadragon accepts, including IIIF `info.json` addresses and inline tile-source objects (a `getTileUrl`
  template given as a string is turned into a function; an address ending in `.js` is refused);
- an OME-Zarr store (`.zarr`, read by OMEZarrTileSource);
- a CZI or TIFF file, read by a separate CZI service that answers DZI.

**Annotation storage.**

- Server: `GET /api?action=load_last&source=...&slice=...&project=...` returns one document per region,
  `{annotation: {path, name, uid}, order, fileID: "<source>&slice=<slice>"}`; the save tool posts
  `{Regions: [{path, name, uid}], RegionsToRemove: [uid]}` for a slice. `path` is Paper.js `exportJSON()`:
  `["Path", {segments, closed, fillColor, strokeColor, ...}]`, `["CompoundPath", ...]` for regions with holes, or
  `["PointText", ...]` for text. Freehand regions are simplified to Bezier curves on mouse up (`draw.js`:
  `path.simplify()`), so segments carry curve handles.
- A region has a `name`, which is a label name from the label set (`{name, labels: [{name, value, color, url}]}`), and a
  `uid`. Colors come from the label set.
- Browser: `unsaved-stash.js` keeps regions that could not be saved in `localStorage`
  (`microdraw:unsaved:<source>&slice=<slice>`); an older `save()`/`load()` pair keeps the current image's regions in
  `localStorage.Microdraw`.

**What ties the editor to its server.** `/api` (load, save, permissions), `/api/getLabelsets`, `/getJson`, the `/microdraw`
fragment, `/js/configuration.json`, absolute script paths under `/lib` and `/js`, the WebSocket (`MICRODRAW_WS_PORT`), and
an analytics script on the data page (`brainspell.pasteur.fr/umami`).

## 3. What a client-only MicroDraw needs

Running the editor in our frame without its server means replacing each server tie:

| Server tie | Client-only replacement |
| --- | --- |
| `/microdraw` fragment (server-rendered Mustache with nwl-components' toolbar) | a static HTML page in the vendored build, rendered once at build time |
| absolute `/lib/...` and `/js/...` script paths | a base URL (the vendored build's directory) |
| `/js/configuration.json` | given by the host: `useDatabase: false`, a tool list without save-to-server, chat and screenshot upload |
| label set from `/api/getLabelsets` | `host.labelSet()` (exists today) |
| dataset from `source` / `/getJson` | new `host.dataset()`: `{tileSources, pixelsPerMeter, names}` with inline tile sources whose tiles the host delivers |
| load and save per slice through `/api` | new `host.loadRegions(slice)` and `host.saveRegions(slice, {Regions, RegionsToRemove})` |
| WebSocket chat and live updates | off (no `microdraw-ws.js`) |
| `localStorage` stash | off: an opaque-origin frame has no storage (spike); the host keeps the work |
| analytics script | not included |
| — | new: `host.viewChanged({slice, center, zoom})` and `Microdraw.setView(...)` / `setSlice(...)` for sync |

The new host methods are the upstream contribution in [section 14](#14-proposed-upstream-contribution). They fit the direction
`web-host.js` states.

## 4. Overlap with the tracing in main (#42) and Neuroglancer's own tools

| Capability | #42 tracing (main) | Neuroglancer, pinned build | MicroDraw |
| --- | --- | --- | --- |
| Freehand closed outline, filled into labels | yes, on any 2-D panel (xy, xz, yz), filled by `ng.trace.fill` on one pyramid level | polyline annotations (no fill; #42 fills them on request) | freehand and polygon tools; filling is ours to do |
| Add and subtract | stroke mode add / subtract | no | add, subtract and split as vector operations |
| Edit an outline after drawing | no (a new stroke changes the labels) | move annotation points | select, move, add and delete vertices, simplify, Bezier/polygon, rotate, flip |
| Contour from intensity | no | no | `findContours` (threshold on the displayed pixels) |
| Classes | label-schema classes per task, with colors | annotation properties | label sets with colors and ontology URLs; region list with visibility |
| Notes | no | point and box annotations with descriptions | text and rectangle annotations |
| Undo / redo | yes | not checked | yes |
| 3-D context | yes: other panels, other planes, 3-D view | yes | no: one plane (slice) at a time |
| Provenance and schema export | yes (label-schema JSON, `tool: allineate.trace`) | no | no: its own format |
| Voxel painting | planned in #21 | the build contains Neuroglancer's voxel-editing tools (`src/ui/voxel_editing.ts`: brush, flood fill, value picker); whether they work with our read-only virtual volumes is #21's to check | no |
| Collaboration | planned peer to peer (#24) | no | its server (projects, access control, chat); not used here |

So the honest overlap is large for "draw a region and fill it", and small for "edit regions as vectors". MicroDraw's
value to this project is the second.

## 5. Integration options compared

| | A. Sandboxed iframe + MessageChannel (recommended) | B. Component in our page | C. No embed: port tools to #21 |
| --- | --- | --- | --- |
| Security (#26) | meets the review's MicroDraw requirements: opaque origin, own CSP, no storage, no service worker, messages over a port | MicroDraw's ~40 scripts run with the site's full authority; the page CSP must allow all of them | nothing new |
| Globals and CSS | isolated | `window.Microdraw`, `paper`, OpenSeadragon and its CSS shared with Neuroglancer's page or the shell | — |
| Tiles | delivered by the shell over the port (the frame is not controlled by our service worker; checked in the spike) | from our service worker by URL | — |
| Licence | separate programs talking by messages: the clearest separation | one combined program in the page: GPL terms likely apply to the combination | none (our code; reimplement, do not copy, MicroDraw's GPL code) |
| Upstream changes | host API (section 14) | the same, plus making it work as a module | none |
| Effort | medium: protocol, tile provider, sync, mapping | medium to large: global state, script loading, CSS | per tool; vertex editing alone is small, boolean operations need a polygon library |
| Upgrade | replace the vendored build | rebuild and retest our page | — |

A **separate origin** (MicroDraw on its own domain, framed by our page) is a variant of A that also isolates it. It
needs a host and a domain; the opaque-origin frame gives the same isolation from a static site, so it is not needed.

## 6. Tiles: the displayed plane as DZI

**One DZI image per plane**, delivered over the port:

- **Grid.** The full-resolution DZI image is the plane at pyramid level 0. The data are anisotropic (x and z 2.564 um, y
  3.625 um), and OpenSeadragon and Paper.js assume square pixels, so a DZI pixel is a square of the x voxel size and rows
  are resampled from y (the image is `H0 * 3.625 / 2.564` pixels tall for `H0` voxel rows). Then `pixelsPerMeter = 1e6 /
  2.564` gives MicroDraw a correct scale bar, and its outlines are not squashed.
- **Levels.** DZI level `k` has scale `2^(K - k)` with `K = ceil(log2(max(W, H)))`. When `K - k` is a pyramid level of the
  zarr (0 to 6 here), the tile is read from that level; coarser DZI levels are resampled from the top level. OpenSeadragon
  picks the DZI level from the zoom, so MicroDraw shows "the current level" without being told, the way Neuroglancer
  picks a level from its own zoom.
- **Display window.** Tiles are 8-bit, windowed in the page with the same formula as the Neuroglancer shader
  (`NG_SHADER` in `demo/ng-state.js`: log window lo/hi, contrast, brightness, gamma), with the values of the image layer's
  shader controls. With several channels (#52), the visible channels are composited in their colors with additive
  blending, as Neuroglancer shows them. A window change gives the tile source a new key, so OpenSeadragon refetches.
- **Neighbors.** MicroDraw's slices are a list of tile sources. The host gives the displayed plane and `n` planes on each
  side (`n` = 2 by default), named by their plane index (`z=1129`), so MicroDraw's slice slider steps through planes and
  each region is stored with its plane. Changing the plane in Neuroglancer beyond the list rebuilds it around the new
  plane.
- **Other orientations.** The same with the plane's two axes for xz and yz panels.

**Where the tiles come from.** The viewer core's `VolumeHost` (`packages/core/src/host.ts`, branch `issue-3-viewer-core`,
PR #48) answers the service worker's requests for `virtual/<kind>/<id>/...` from providers in the page. The design adds
one provider kind, `dzi`: an id encodes the source (slab ids, seams), plane axis and index, and the display window; paths
are `image.dzi` and `image_files/<level>/<col>_<row>.png`. Two transports use the same provider:

- **The MessageChannel** (production): the frame's OpenSeadragon tile source overrides `downloadTileStart` and asks the
  shell over the port; the shell calls the provider and sends back an `ImageBitmap` as a transferable. OpenSeadragon 6
  takes it directly (`job.finish(bitmap, null, "imageBitmap")`).
- **The service worker** (tests and same-origin tools): `virtual/dzi/<id>/image_files/...` like the other virtual volumes,
  so a DZI can be opened in any viewer on the same origin.

The frame cannot use the service-worker transport: it has an opaque origin, so it is not a client of our service worker
and its requests would go to GitHub Pages (spike: `navigator.serviceWorker` is refused in the frame).

## 7. Coordinates: MicroDraw, Neuroglancer and the label schema

For a plane `z = p` of the stitched slab (the virtual volume's coordinate space is its own level-0 voxel grid, x, y, z,
origin 0), with voxel sizes `sx, sy, sz` (um) and DZI pixel size `sx`:

| From | To | Formula |
| --- | --- | --- |
| MicroDraw path point `(u, v)` | DZI pixel `(X, Y)` | `X = u * W / 1000`, `Y = v * W / 1000` (`W` = DZI width = level-0 x voxels) |
| DZI pixel `(X, Y)` | micrometres in the plane | `x_um = X * sx`, `y_um = Y * sx` |
| micrometres | Neuroglancer global coordinates | `[x_um / sx, y_um / sy, p + 0.5]` (a voxel `i` spans `[i, i + 1)` in both viewers, so there is no half-pixel shift in the plane; `p + 0.5` is the middle of the plane) |
| micrometres | label-schema polygon | `{"type": "polygon", "geometry": {"plane": {"axis": "z", "position_um": (p + 0.5) * sz}, "vertices_um": [[y_um, x_um], ...]}}`, relative to the label document's `volume.origin_um` |
| OpenSeadragon view | Neuroglancer view | center `(X, Y)` -> `position = [X * sx / sx, Y * sx / sy, p + 0.5]`; image pixels per screen pixel `q` -> `crossSectionScale = q` (x voxels per CSS pixel) |

The label schema's polygon type (`docs/labels/SCHEMA.md`, "MicroDraw polygons map here") holds one ring. Mapping rules:

- Curves are flattened in the frame (Paper.js `flatten(tolerance)`, tolerance a quarter of a level-0 voxel) before a path
  leaves the frame, so only polygons cross the port.
- A `CompoundPath` (a region with holes, from subtract) becomes one `add` polygon for the outer ring and one `subtract`
  polygon per hole, same class, in that order (the schema's erase outlines, `properties.mode: "subtract"`).
- `PointText` and rectangle annotations become `point` and `box` annotations with the text in `properties.text`, rendered as
  text.
- For xz and yz planes, `plane.axis` is `y` or `x` and the vertices are in the other two axes in z, y, x order.

## 8. Keeping MicroDraw and Neuroglancer in sync

| Event | Direction | Message | Effect |
| --- | --- | --- | --- |
| Pan or zoom in Neuroglancer (view settled, `ViewerCore.onViewSettled`) | shell -> frame | `{type: "set-view", center_px, px_per_screen_px}` | OpenSeadragon `zoomTo` and `panTo`, immediately |
| Plane change in Neuroglancer | shell -> frame | `{type: "set-slice", plane}` (rebuild the slice list if needed) | MicroDraw `setSlice` |
| Pan or zoom in MicroDraw (`animation-finish`, drag end) | frame -> shell | `{type: "view", center_px, px_per_screen_px}` | Neuroglancer position and `crossSectionScale` through the viewer core |
| Slice change in MicroDraw | frame -> shell | `{type: "slice", plane}` | Neuroglancer position z |
| Region created, edited, deleted | frame -> shell | `{type: "regions", plane, regions: [{uid, name, polygons}]}` | label document updated, Neuroglancer outline layer and painted labels updated |
| Label document changed elsewhere (undo in Neuroglancer, a loaded file) | shell -> frame | `{type: "regions", ...}` | MicroDraw redraws the plane's regions |

Loop guard: each side ignores a view message that matches what it last sent (within a pixel and 0.1% of scale). Sync is
by view-settled events, not per frame, so the two viewers move together after a gesture ends, not during it. When both
viewers are visible, the one under the pointer leads.

![Wireframe: Annotate mode (#19) with Neuroglancer and the MicroDraw pane side by side on plane z 1129, same field and scale. A tissue region being edited vertex by vertex in MicroDraw appears in Neuroglancer as outline and painted labels](img/microdraw-pane.jpg)

The left viewer is a crop of today's page, the right one a crop of the spike's OpenSeadragon frame on the same plane,
scaled to the same field; the outline is one gyrus traced from that screenshot. MicroDraw's own toolbar and region list
are drawn as a mock.

## 9. Annotations: mapping, rasterizing, import, export, project file

- **One source of truth: the label document** (`hwseg.labels`, `docs/labels/SCHEMA.md`) in the shell. MicroDraw shows the
  regions of its planes; it does not store anything itself.
- **Region to annotation.** Each MicroDraw region becomes one or more `polygon` annotations with `id = "md-" + uid`,
  `class` from the region's label name (the host's label set is built from the schema's classes for the chosen task, with
  the schema's colors), `prov` a human provenance record with `tool: "microdraw"`, `tool_version` the vendored commit, and
  the annotator. `properties.microdraw` keeps the original Paper.js JSON (with curve handles), so an edit in MicroDraw starts
  from the curves the person drew, not from the flattened polygon.
- **Rasterizing.** The same path as #42: polygons fill the task's painted label set on the label grid with
  `rasterize_annotation` semantics (add paints the class, subtract sets 0), so MicroDraw regions and Neuroglancer traces
  end in one label set and one undo history. Editing a region replaces its polygons and re-rasterizes them (the label store
  keeps per-annotation contributions, or re-rasterizes the plane from its annotations; #21 decides which).
- **In Neuroglancer.** The polygons appear in the `trace outlines` annotation layer (polylines) and the painted labels in
  `trace: <task>`, at the same place (section 7).
- **Import / export.** Import: a MicroDraw JSON export (per slice: `{Regions: [{path, name, uid}]}`), mapped with a
  label-name table (MicroDraw label set -> schema class), refusing unknown names. Export: our label-schema JSON, and a
  MicroDraw-format export per plane for people who want to continue in a MicroDraw server.
- **Project file (#22).** Nothing MicroDraw-specific: the label document already holds the annotations
  (`properties.microdraw` included). The project's UI state can record that the pane was open.

## 10. Security

From the security review (#26), "MicroDraw annotator (#20)", and how this design meets each point:

| Requirement | This design |
| --- | --- |
| Opaque-origin `<iframe sandbox="allow-scripts">` or a separate origin; never `allow-scripts` with `allow-same-origin` on a same-origin frame | `sandbox="allow-scripts"` only (spike: `self.origin` is `"null"`, `parent.document` and `localStorage` are refused) |
| The frame is not controlled by our service worker: deliver tiles with `postMessage` and transferables | tiles over the port as `ImageBitmap` (spike) |
| Messages over a `MessageChannel` handed over at start; check `origin` and `source`; validate every message; never `targetOrigin: '*'` for data | the frame says `ready`; the shell checks `event.source === frame.contentWindow` and hands over a port once. That one handover must use `'*'` because the frame's origin is `"null"`, and it carries no data. Every later message goes over the port and is validated against a schema (types, sizes, at most N vertices per polygon and N regions per plane) |
| Turn off MicroDraw's server features; vendor and pin its scripts; give the frame its own CSP | client-only build (section 3), vendored with SHA-256s like MicroDraw's own `vendor.json`; frame CSP `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src blob: data:; connect-src 'none'` (spike: OpenSeadragon loads, `fetch` is refused) |
| Render annotation text as text | region names and notes are shown with `textContent` on our side |

Two more points: MicroDraw's `findContours` reads the canvas pixels, which works because tiles arrive as bitmaps (no
cross-origin taint); and `'unsafe-inline'` for styles is needed by OpenSeadragon and MicroDraw's inline styles; scripts stay
`'self'` only.

## 11. Licence

Not legal advice; a decision for the maintainers.

- MicroDraw is GPL-3.0-or-later. Serving its JavaScript from our site is distributing it, so we must offer its source and
  licence with it (a vendored copy with `LICENSE.md` and a link to the commit does that).
- allineate has no licence file yet (`README` on branch `issue-7-archive-pilot`: "The repository has no LICENSE file yet").
- **Option A (frame + messages):** the FSF's GPL FAQ treats programs that communicate at arm's length (pipes, sockets,
  command-line arguments) as separate programs, but says that exchanging complex internal data structures can make them one
  combined program. Our protocol carries views, tiles and polygons, not MicroDraw's internals, which argues for "separate";
  the host methods we propose upstream would themselves be GPL, as part of MicroDraw.
- **Option B (component):** MicroDraw's code and ours run as one program in one page; the combination would likely have to
  be distributed under the GPL.
- **Option C (port tools):** reimplementing tool behavior is fine; copying MicroDraw's code is not, unless our code is GPL.
- Whatever licence allineate picks, choosing it before MicroDraw is vendored makes the question concrete. Asking Roberto
  Toro how he sees an embedding is the simplest step.

## 12. Feasibility spike

A throwaway test page (not in the repo; on ORCD under `allineate-work/jobs/issue-20/spike/`) served from the assembled site
(`main`, pinned Neuroglancer 547848a) and driven by Playwright in a Slurm job (headless Chromium, software WebGPU, 1440 x 900,
device scale factor 1):

- The parent page opens the stitched slab of MITU01, YO, sample 90 with the demo's own reader (`demo/zarr.js`) and answers
  tile requests for plane `z = floor(Z / 2)` as the DZI pyramid of section 6 (square pixels, levels from the zarr pyramid,
  window lo 4, hi 9 as the shader's defaults), sending `ImageBitmap`s over a `MessageChannel`.
- The frame is `<iframe sandbox="allow-scripts">` with the CSP of section 10, loading MicroDraw's vendored OpenSeadragon
  6.0.2 and a tile source whose `downloadTileStart` asks the parent over the port.

Results (Slurm job 33365058, `mit_quicktest`, 1 min 53 s, `DONE fails=0`, no page errors):

![Spike page: the parent's log of frame checks on the left; OpenSeadragon in the sandboxed frame showing plane z = 1129 of the stitched slab, all tiles sent over the port](img/spike-overview.jpg)

| Check | Result |
| --- | --- |
| Frame origin | `"null"` (opaque) |
| `parent.document` from the frame | refused (`SecurityError`, cross-origin frame) |
| `localStorage`, `document.cookie` | refused ("sandboxed and lacks the 'allow-same-origin' flag") |
| `navigator.serviceWorker` | refused ("Service worker is disabled because the context is sandboxed") |
| OpenSeadragon 6.0.2 under `script-src 'self'` | loads |
| `fetch` from the frame | refused by `connect-src 'none'` |
| Whole plane from tiles over the port | 49,819 x 26,215 DZI pixels (18,542 voxel rows resampled to square 2.564 um pixels), DZI levels 0 to 16, 39 tiles (28 from zarr level 5, 8 from level 6, 3 coarser), loaded in about 9 s |
| View set by the parent (center (91,969.9, 51,083.2) um, 8 um per screen pixel), read back from the frame | center error 0.000 um, scale error 0.0000 %; maps to Neuroglancer position `[35869.68, 14091.92, 1129.5]`, `crossSectionScale` 3.1201 |
| Drag in the frame, 200 px left and 100 px up | reported center moved by (+1,600, +800) um = (200, 100) screen px x 8 um |
| Neuroglancer set to the mapped view | shows the same field as the frame (picture below) |

![Left: the sandboxed OpenSeadragon frame at 8 um per screen pixel. Right: Neuroglancer set to the position and scale mapped from the frame's view. Same field, same features (Neuroglancer's panel is 100 px wider)](img/spike-vs-ng.jpg)

A polygon drawn as Paper.js points (`magicV` units) and mapped with section 7's formulas:

```json
{
  "microdraw": {"magicV": 1000, "segments": [[715.985, 395.898], [724.015, 395.898], [724.015, 403.927], [715.985, 403.927]]},
  "schema": {"type": "polygon", "class": "cortex", "geometry": {"plane": {"axis": "z", "position_um": 2896.038},
             "vertices_um": [[50570.41, 91457.06], [50570.41, 92482.66], [51596.01, 92482.66], [51596.01, 91457.06]]}},
  "neuroglancer": {"type": "polyline", "points": [[35669.68, 13950.46, 1129.5], [36069.68, 13950.46, 1129.5],
                   [36069.68, 14233.38, 1129.5], [35669.68, 14233.38, 1129.5], [35669.68, 13950.46, 1129.5]]}
}
```

What the spike taught:

- **The sandbox and CSP of the security review work with OpenSeadragon as is.** No change to OpenSeadragon was needed; the
  custom tile source (about 30 lines) is the only frame-side code besides the protocol.
- **Tile latency is the open cost, not feasibility.** Zoomed in (70 tiles from zarr levels 1 to 4), the median tile took
  20.6 s and the 95th percentile 29.3 s; at the whole-plane view, 4.4 s and 5.5 s. Each 256-px DZI tile of one plane needs
  128^3 zarr chunks read from DANDI, and the spike's reader had no cache shared with Neuroglancer. In the design the `dzi`
  provider runs in the page that already holds the slab and its chunk cache (Neuroglancer reads the same chunks for the
  same plane), tiles are cut from chunks already fetched, and requests for chunks in flight are joined. Step 1's acceptance
  includes a latency budget for a warm cache.
- **Read Neuroglancer's view after it settles.** Read back right after `restoreState`, Neuroglancer's state gave
  `crossSectionScale` 0.000008 for the 3.12 that was set: 8 um per pixel expressed in meters, probably because
  `restoreState` rebuilds the layers and the display's canonical voxel size falls back to 1 m until they are back (#19's
  screenshot job saw the same); the screenshot, taken after loading, shows the requested zoom (the 750 um scale bar is about 96 screen px, 7.8 um
  per px). Sync must read views on `onViewSettled`, as the demo's `probeFov` does, and the acceptance test compares
  micrometres per screen pixel, not raw state values.
- MicroDraw itself (Paper.js, its tools, its UI) was not loaded: without the host API of section 14 it needs its server.
  The spike checks the parts the host API does not change.

## 13. Implementation plan and acceptance tests

Preconditions (people): licence position accepted; upstream answer on the host API; the two users' answer on whether
vector editing is needed (#19 questionnaire).

1. **Tile provider** in the viewer core: `dzi` provider kind on `VolumeHost` (pure tile geometry and windowing in
   `packages/core`, unit-tested; the slab read through the existing slab provider). Acceptance: unit tests for DZI level
   to zarr level mapping, square-pixel row resampling, edge tiles, window formula equal to `NG_SHADER` on a grid of values;
   a Playwright test that opens `virtual/dzi/<id>/image.dzi` in OpenSeadragon on the same origin.
2. **Frame and protocol** (`packages/app/src/microdraw/`): message schemas and validation (pure), the shell side (port,
   tile requests, view sync through `ViewerCore`), the vendored client-only MicroDraw build under `demo/vendor/microdraw/`
   with `LICENSE.md`, the commit and SHA-256s. Acceptance: message validators reject oversize and malformed messages
   (unit); in Playwright the frame's origin is `null`, it cannot read `parent.document`, `localStorage` or fetch, and no
   `securitypolicyviolation` other than the expected blocked fetch occurs.
3. **Sync.** Acceptance: a view set in Neuroglancer appears in MicroDraw within 1 screen pixel and 0.1% scale, and back; a
   plane change in either moves the other; no oscillation after 20 alternating changes.
4. **Annotations.** Mapping (pure, unit-tested on Paper.js JSON fixtures with curves and holes), rasterizing through the
   label store, the outline layer. Acceptance (the issue's): a person traces a polygon in MicroDraw on the slab; the same
   polygon appears in Neuroglancer's `trace outlines` layer at the same place (vertices within half a level-0 voxel after
   flattening) and in the painted label set; it is in the saved project file (#22) and comes back after reload, editable
   in MicroDraw from its original curves.
5. **Annotate mode pane** (#19): the Neuroglancer | MicroDraw tab and side-by-side view.

## 14. Proposed upstream contribution

A pull request to `neuroanatomy/microdraw` that extends the host interface of `web-host.js`, keeping the web host's
behavior unchanged:

- `host.dataset()`: the dataset description (`tileSources`, `pixelsPerMeter`, `names`) instead of `source` and `/getJson`.
- `host.loadRegions(slice)` / `host.saveRegions(slice, {Regions, RegionsToRemove})`: instead of `/api`, so `useDatabase`
  becomes the web host's business.
- `host.viewChanged({slice, center, zoom})` and `host.regionsChanged(slice)`: notifications.
- `Microdraw.setView({center, zoom})` and `Microdraw.setSlice(name)`: commands.
- `host.config()`: the tool list and options, so an embedding can drop save, chat, screenshot upload and the WebSocket.
- A base URL for scripts instead of absolute `/lib` and `/js` paths, and a static build of the `/microdraw` fragment.
- Optionally, `flatten(tolerance)` on export, so embeddings get polygons without Paper.js.

Each piece is small and useful to MicroDraw's own desktop host, which `web-host.js` already anticipates. We would offer
it after talking with the maintainers, as one PR per piece.

## 15. Open questions

- Do the annotators need MicroDraw's vector editing, or is #21 with vertex editing enough? (#19 questionnaire.)
- Licence of allineate, and the maintainers' view of option A.
- Upstream's interest in the host API, and whether `nwl-components` can be vendored (its licence is not stated in the lock
  file).
- Slice list size (neighbors on each side) and how far MicroDraw may move away from Neuroglancer's plane.
- Whether MicroDraw outlines should also appear as editable polylines in Neuroglancer (two editors of one outline need a
  rule for who wins; this design makes MicroDraw the editor of its own regions and Neuroglancer a viewer of them).

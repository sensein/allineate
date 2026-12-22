# Data sources: open any image, not only the built-in ones

Design for issue #269 (22 December 2026). It says how the app opens other people's images: files from the disk first, then
links. No new code names a dataset. The present datasets keep their bytes, links and project files.

## One description of a volume

Everything that needs to know an image reads one record, `VolumeInfo` (`packages/core/src/source.ts`):

| Field | Meaning |
|---|---|
| `id` | what labels, runs and approvals are tied to: strip ids for the present slabs, `f` + 64 hex digits for opened files |
| `source` | what to open again: strips, a URL, or files (name, size, fingerprint) with the reading options |
| `kind` | `volume`, `sections` (planes that are not aligned) or `plane` |
| `dtype`, `channels`, `range` | `uint8`, `uint16`, `int16`, `float32`, ...; names and colors; RGB is one image with three samples |
| `levels[]` | shape, spacing and **factor per axis** (z, y, x); planes of a stack are never averaged with each other |
| `voxel` | spacing in µm, or null per axis when it is not known |
| `unknown[]` | what the file does not say: the panel asks for this and nothing else |

A reader gives `VolumeInfo` and `read(level, box)` in the stored data type.

## Where the app assumes strips or 16 bit today

| Place | Assumption |
|---|---|
| `demo/zarr.js` | one bucket, Zarr v2, `Uint16Array`, `log(I + 1)` |
| `volumes.ts` `slabInfo`, `parseSlabId`, `countsFromLog`; `host.ts` `slabProvider` | strip ids joined by `+`, `uint16`, one channel |
| `volumes.ts`, `host.ts`, `sanitize.ts`, `project.ts` | `slab` or `seg` written into each URL pattern |
| `layers.ts` `imageSource`; `sanitize.ts` `checkSrc`, `checkSlabId` | the image is a list of zarr ids of `assets.json` |
| `ng-state.ts`, `channels.ts` | shaders for 16-bit counts; channels are stains of one acquisition |
| `trace.ts`, `trace-ui.js`, `plan.ts`, `geometry.ts`, `ng-hook.js` | level `l` is `2 ** l` times coarser on **all** axes |
| `trace-ui.js` `volumeDict`; `hwseg.labels` | sizes in µm always known; `dandiset: '000108'` |
| `shell.js` (`assets`, pickers, `named`), `project.ts` `sources`, `explore.ts`, review | subject, stain, sample, session name the image |
| `csp.ts` | the pages may read image data from one host |

## Readers

Bundled into `demo/vendor/` with their licenses as today, loaded only when a file needs them, run in a worker. Sizes are
minified, measured on 22 December 2026. None uses `eval`, so the policy of the pages stays as it is.

| Input | Library | Size (gzip) | License | Notes |
|---|---|---|---|---|
| TIFF, OME-TIFF | geotiff 3.0.5 | 556 KB (204) | MIT | tiles and strips, LZW, Deflate, Zstandard, JPEG; reads a `File` in parts; WebAssembly for Zstandard and LERC, already allowed |
| PNG | fast-png 8.0.0 | 34 KB (12) | MIT | keeps 16 bit; the browser's decoder gives 8 |
| JPEG | jpeg-js 0.4.4 | 21 KB (9) | BSD-3 | the same values in every browser, which a canvas does not promise; slower |
| NIfTI | nifti-reader-js 0.8.1 | 33 KB (9) | MIT | later |
| Zarr v2 and v3, shards | zarrita 0.7.7 | 46 KB (codecs on demand) | MIT | later; for tools and models. Neuroglancer reads the link itself |

Size caps apply before decoding: files, planes, pixels per plane, decoded bytes, and memory for the cache.

## From a file to the view

1. The page reads the headers and makes the description. The panel shows it and asks for what is missing.
2. The Neuroglancer page gets the `File` objects (no copy) and serves a new kind of virtual volume,
   `virtual/<token>/vol/<id>`. Service worker, token and claims are those of today; nothing is uploaded.
3. The volume is served **as a small OME-Zarr**, not as `precomputed`. Tried in our Neuroglancer build: with `precomputed` an
   image without a pixel size does not show, because that format always has a unit. As OME-Zarr it shows in pixels, RGB works,
   and so do signed 16 bit and levels that are coarser in the plane only. Label layers of such an image get the same form.
4. For big planes, coarser levels are made by averaging 2 x 2 pixels in the plane, after the plane is decoded once.

**No pixel size:** the axes have no unit, the scale bar counts pixels, and exported labels say `units: pixel`.

## Safety

- **Links and project files (#88).** `sanitizeState` gets a source class `file`. It accepts `vol/<id>` only when this page has
  opened that image; otherwise the page asks for the file. Nothing in a link can name a file on the disk.
- **A copied link cannot carry a local image.** The page says so and offers a project file. File names go into the project file
  only, and the share dialog lists them.
- **Python approval (#87)** is tied to the image `id`, so code approved for one image is asked about again for another.
- **Same file.** The fingerprint is the SHA-256 of the file. Above 256 MB it covers the size and 64 samples of 1 MB, and says
  so. A project with another file does not put its labels on it.
- **Links to other hosts** need a wider policy (question below).

## Order of pull requests

1. **Description and readers.** `VolumeInfo`, TIFF, PNG and JPEG readers, the kind `vol`; factor per axis in tracing. No visible
   change; slabs compared byte for byte with `main`.
2. **"Open data"** (first visible slice): choose or drop files, the panel, view, annotate in the plane, save, open again with the
   file asked for. Models, Python and even illumination are off for these images and say why.
3. OME-Zarr by link, v2 and v3 (#242).
4. Float and NIfTI.
5. Catalogs as files; the sample list becomes the first one.
6. Dataset features as add-ons; models say what they were made for.

## Decided

- Two or more files open as `sections`, in natural name order ("2" before "10"), with a switch to reverse the order.
- New shapes on other people's images start with a free-text label; the cortex classes stay for those who pick them.
- Time series and more than one OME-TIFF series: the first is shown, with a choice in the panel.

## Question

**Which hosts may a link read from?** Today the browser blocks all but DANDI.
- *A list* (public image archives, extended by pull request): safe, but people cannot use their own server.
- *Any https host*, after the page asks: works for everyone. But then Python code that a person approved could send data out,
  local images too, until Python runs in its own sandbox (#66).

Proposal: the list now, any host once #66 is done. This holds up only pull request 3.

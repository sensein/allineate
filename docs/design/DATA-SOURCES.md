# Data sources: open any image, not only the built-in ones

Design for issue #269 (22 December 2026). It says how the app opens other images: first those of any public dandiset, then a
folder on the person's computer. Other sites come later. No new code names a dataset. The present datasets keep their bytes,
links and project files.

## One description of a volume

Everything that needs to know an image reads one record, `VolumeInfo` (in `@allineate/core`):

| Field | Meaning |
|---|---|
| `id` | what labels, runs and approvals are tied to: strip ids for the present slabs, `f` + 64 hex digits for opened files |
| `files`, `options` | what to open again: each file with name, size, digest and where it is listed; the order and series |
| `kind` | `volume`, `sections` (planes that are not aligned) or `plane` |
| `dtype`, `channels`, `range` | `uint8`, `uint16`, `int16`, `float32`, ...; names and colors; RGB is one image with three samples |
| `levels[]` | shape, spacing and **factor per axis** (z, y, x); planes of a stack are never averaged with each other |
| `voxel` | spacing in µm, or null per axis when it is not known |
| `planes[]` | per plane: section, contrast, position along the cut, how that is known and how sure, the orientation the file states, its own size in pixels, its own pixel size when the images differ (the stack then counts pixels), and how it is aligned with others (#280). Neighbors in a stack may be one section in two contrasts, or two nearby sections |

A reader gives `VolumeInfo` and `read(level, box)` in the stored data type.

## Where the app assumes strips or 16 bit today

| Place | Assumption |
|---|---|
| `packages/app/site/zarr.js` | one bucket, OME-Zarr 0.4 in Zarr v2 or 0.6 in Zarr v3 (shards, blosc; #242), `Uint16Array`, `log(I + 1)` |
| `volumes.ts` `slabInfo`, `parseSlabId`, `countsFromLog`; `host.ts` `slabProvider` | strip ids joined by `+`, `uint16`, one channel |
| `volumes.ts`, `host.ts`, `sanitize.ts`, `project.ts` | `slab` or `seg` written into each URL pattern |
| `layers.ts` `imageSource`; `sanitize.ts` `checkSrc`, `checkSlabId` | the image is a list of zarr ids of the datasets' manifests |
| `ng-state.ts`, `channels.ts` | shaders for 16-bit counts; channels are stains of one acquisition |
| `trace.ts`, `trace-ui.js`, `plan.ts`, `geometry.ts`, `ng-hook.js` | level `l` is `2 ** l` times coarser on **all** axes |
| `trace-ui.js` `volumeDict`; `allineate.labels` | sizes in µm always known; `dandiset: '000108'` |
| `shell.js` (`assets`, pickers, `named`), `project.ts` `sources`, `explore.ts`, review | subject, stain, sample, session name the image |
| `csp.ts` | the pages may read image data from one host |

## Readers

Bundled into `packages/app/site/vendor/` with their licenses as today, loaded only when a file needs them, run in a worker. Sizes are
minified, measured on 22 December 2026. None uses `eval`, so the policy of the pages stays as it is.

| Input | Library | Size (gzip) | License | Notes |
|---|---|---|---|---|
| TIFF, OME-TIFF | geotiff 3.0.5 | 556 KB (204) | MIT | tiles and strips, LZW, Deflate, Zstandard, JPEG; reads a `File` in parts; WebAssembly for Zstandard and LERC, already allowed |
| PNG, and Deflate in TIFF | fflate 0.8.4, own PNG reader | 9 KB (4) | MIT | keeps 16 bit; the browser's decoder gives 8; unpacks no more than the pixels need |
| JPEG | jpeg-js 0.4.4 | 21 KB (9) | BSD-3 | the same values in every browser, which a canvas does not promise; slower |
| NIfTI | nifti-reader-js 0.8.1 | 33 KB (9) | MIT | later |
| OME-Zarr 0.4 to 0.6, Zarr v2 and v3, shards | none | 0 | | Neuroglancer reads the values; `omezarr.ts` reads only the metadata. A reader for models (such as zarrita 0.7.7, 46 KB) can come later |

Size caps apply before decoding: files, planes, pixels per plane, decoded bytes, and memory for the cache. Compressed data are
unpacked up to the size of the image and no further. A worker that no longer answers is ended after 60 seconds, with a message.

## A list of images

A dandiset and a folder give the same thing, a `Collection`: a title, the properties its items may have, the items in parts,
a thumbnail on request, and `resolve(items)`, which names the files in the chosen order with what is known about each plane
and the pixel size. Properties have fixed names (`subject`, `sample`, `section`, `contrast`, `position`, `pixel`, ...), from BIDS
names and side files where they exist. Explore (#272) sorts and groups by them and knows nothing about where they come from.

## From an image to the view

1. The person picks one image, or several in an order. The page reads the headers and makes the description. The panel asks
   for the pixel size first when it is missing, then the distance between planes.
2. The Neuroglancer page opens the same files again in a worker and serves a new kind of virtual volume,
   `virtual/<token>/vol/<id>`. Service worker, token and claims are those of today; nothing is uploaded.
3. The volume is served **as a small OME-Zarr**, not as `precomputed`. Tried in our Neuroglancer build: with `precomputed` an
   image without a pixel size does not show, because that format always has a unit. As OME-Zarr it shows in pixels, RGB works,
   and so do signed 16 bit and levels that are coarser in the plane only. Label layers of such an image get the same form.
4. Coarser levels are averages of 2 x 2 pixels in the plane, made after the plane is decoded once.

**Pixel size.** Shapes are stored in pixels. Without a size the axes have no unit, the scale bar counts pixels, and exported
labels name the axes that count pixels in `volume.pixel_axes` ([SCHEMA.md](../labels/SCHEMA.md#volume-reference)); a merge
refuses a mix of pixels and micrometers. A size comes from the file, else from its side files (its own and those it inherits from, as BIDS says), else from
`packages/app/site/open-data.json`: sizes that were measured, by asset id (`scripts/image_facts.py` writes them), else from the person. When the person gives or corrects the size later, no shape moves in the image; lengths and areas in
physical units are worked out again with the new size.

**Orientation.** A photo that the camera marked as turned is turned once, when it is decoded. View, shapes and export use that.

**Sizes.** The archive answers range requests, so of a TIFF only the needed parts are read. PNG and JPEG files are loaded
whole, up to 300 MB. A plane may have 180 million pixels. Beyond that the page says which limit was met.

**A photo beside a slab** is only looked at (#411). It is read in one request, before the parts of the slab, and the browser unpacks it.
That is faster than our decoder in JavaScript, which takes over where a browser cannot do it. The two differ a little where colors change,
and browsers differ from each other. So an image that is opened for itself, to draw on or to export, always goes through our decoder.

## OME-Zarr (#242)

**Neuroglancer reads OME-Zarr itself.** Nothing is decoded by our code or served through the service worker, so shards, codecs
(JPEG XL too), levels and the memory limit are Neuroglancer's, and only the parts on the screen are loaded. The other way, through the
virtual volume of the whole-file images, would decode every chunk twice and need our own codecs.

- **Metadata.** `packages/readers/src/omezarr.ts` reads axes, sizes, levels and transforms of 0.4 (Zarr v2), 0.5 and 0.6 (v3). It
  follows Neuroglancer's reading of the same file. What Neuroglancer would refuse is refused here, in words.
- **The image's own pixels.** `packages/core/src/zarrimage.ts` writes the source of the layer with a transform that takes the stated place
  away: the view counts voxels of level 0, and voxel *i* covers *i* to *i + 1*, as for every opened image. Outlines, label grids and fills
  therefore need no change. Labels use the levels of the file, whose factors need not be whole numbers.
- **Identity.** The id is made from the Zarr id and the axes and sizes of the levels, so it stays when somebody corrects the description of
  the image (#320). A TIFF, PNG or JPEG of the archive counts by the archive's id of its content. DANDI computes size and checksum of a
  Zarr in a background task after the upload; its files can be read all the time. So neither the id nor whether an image opens depends on
  them. A link, a project file and a label file hold a short form of the checksum of each file, when there is one. When it differs later, the page opens
  the image and says that it has changed; without one it says that it cannot tell. A link or project file names the dandiset, the path and the asset: the page takes what stands at
  the path, else the asset, because an upload can give a file another asset id. The layer source in it is never used: the page writes its
  own. Links, project files and labels made when ids still came from the checksum open too, when the page can compute their id again; this will be removed before a release.
- **Several slides** are the sources of one layer, each one voxel thick at its own plane. So they are a stack like any other, and
  comparing them (#280) works. When their pixel sizes differ, the stack counts pixels. A file with its channels in separate chunks has a
  layer per channel, added up on the screen, because Neuroglancer needs all channels of a layer in one chunk.
- **Images together** (`packages/core/src/together.ts`). One image is the first: a volume before a slide, then the largest, then the finest,
  then one that is not turned. The view, the labels, tracing and the id are those of this image, so its labels fit it alone too. Each
  other one (`VolumeInfo.beside`) is a layer of its own with a matrix from its voxels to those of the first. The matrix comes from a space
  that both files name (0.6: a further coordinate system; the name of a file's own system counts only when another file has a transform
  into it). Else it comes from the places in the files' own spaces, when they state some and the images meet there. Else middle lies on
  middle. Images that name a space among themselves, but not with the first, stay together. A name does not prove that images fit, so the
  page says which space it used. A person can align one by hand (`align3d.ts`): the marked pairs are kept (`BesideImage.hand`, in links and
  projects), and the matrix is made from them again. `stated` holds the place from the file. Slides of one kind that do not all name one space become a stack.
- **Aligning by software** (issue #654; `packages/core/src/register`, `packages/app/src/compare/auto-align.ts`, `auto-views.ts`, `auto-bar.ts`). The page
  reads one plane of both images, at most 1024 pixels wide or high. A worker (`packages/app/site/register-worker.js`) finds the affine transform that makes them agree
  best, from where they lie now: windowed correlation (squared, 9 pixels), its slope, and Adam, at 1/16, 1/8, and 1/4 of the size. The squared
  correlation does not mind which stain is bright. Only real gaps in the data are left out, never the outside of the tissue, whose border helps the fit.
  The result is `BesideImage.hand` with `by: 'software'`: the corners of the image and where each lies, so links, projects, and "Back to the
  file's place" work as they do for an alignment by hand. `judge.ts` holds the limits for a fit that is not shown at all.
  WebGPU does the fit (`gpu.ts`). The CPU (`cpu.ts`) does it when there is none, when the device is lost, or when the run fails. Both give the same place
  within half a pixel at the corners when the images belong together; when they do not, no place is clearly the best, and the two can differ. The method is that of FireANTs; the code is our own (`packages/app/site/vendor/LICENSE-fireants`).

  | Seconds for the fit, longer side | 512 px | 1024 px | 2048 px |
  |---|---|---|---|
  | WebGPU, one image each | 0.15 to 0.54 | 0.18 to 1.1 | 0.29 to 1.4 |
  | CPU, one image each | 0.21 to 0.45 | 0.67 to 1.3 | 2.7 to 5.2 |
  | WebGPU, three stains each | 0.18 to 0.92 | 0.26 to 0.88 | 0.56 to 2.0 |
  | CPU, three stains each | 0.49 to 1.1 | 2.0 to 4.0 | 8.0 to 16 |

  Measured in Chromium on December 28, 2026, on servers with an NVIDIA data center GPU, once quiet and once busy; other machines differ. The first run needs about 0.05 s more to
  set up the GPU. Programs that skip steps by `dispatchWorkgroupsIndirect` took ten times as long, because Chromium checks each such call.
- **Scene files** (`packages/app/src/scene.ts`). A dandiset can hold views that were saved from Neuroglancer (`*scene.json`). The file is
  untrusted, and it is never loaded as a view. The page takes from it: ids of Zarrs, a matrix for each (three axes, no direction stretched or
  pressed more than 1000 times), brightness ranges, opacity, whether 0 is drawn, named points, position and zoom. It takes no address, shader
  or other setting. It reads at most 2 MB, 200 layers and 200 points. A Zarr has to belong to the same dandiset, and the address has to name
  the whole Zarr: a matrix for one level counts the voxels of that level. An image that cannot be used is left out with the reason, and the
  others open. The matrix writes lengths over lengths and its shift in steps of the scene, and counts from the
  viewer's own zero of the file (`ZarrPart.shift`). `VolumeInfo.scene` names the file. Links and projects hold its asset and digest, not
  the matrices, so a link cannot claim a place that the dataset does not state. The layer with the named places is built again from the scene
  file too; what a person added to it, moved or renamed stands in a layer of its own. The id of a mark ends with a short sum of its name and
  place, so an old mark can be told from one that a person changed when the scene file has changed since. The page says what it leaves out (for
  a link and a project as well), and when the scene shows an image mirrored, or more than 5 % larger or smaller than the files say, next to the
  first image. Which of the two the scene changed is not said.
- **A scene without a matrix.** The image lies where its file puts it, and the scene can give the axes of the file other names, in their
  order. A file of 0.6 can state ways into further spaces. A scene is a view that was made in Neuroglancer, so the page does as
  Neuroglancer does: it takes the first way that starts in the file's own space, one step and no chain, and puts the image there. For a
  matrix of the scene it measures the voxels there too. 0.6 does not say which of several further spaces to show. When a file names
  several and the scene gives no matrix, the page says that it took the first one. An image that is opened alone stays in its own space,
  as 0.6 advises.
- **What a view costs** (`packages/readers/src/view-cost.ts`). The page counts the parts that one view of 1600 x 1000 pixels needs: each is
  a request. It counts every level in use, as Neuroglancer loads the coarser ones too. In an ordinary file they add about a third. Where
  planes are stored each on its own and stand upright, each level needs as many as the largest one. Shards do not change that: the viewer
  asks for each part in a shard by itself, and for the index of the shard as well, which is not counted. A part counts whole, also where it
  reaches past the edge of the image. The thickness of a single plane counts when it is shown in a volume: if it grows from level to level,
  the viewer keeps the fine levels in use. For images together it counts them where they lie, turned and stretched, on the x and y of the
  first one. It looks for the zoom and the place where the images that are on need the most, so images beside each other or one behind the
  other are not added up. Above 2,700 requests or 3.3 GB it asks, for a link and a project too, and also when an image that is off needs as
  many alone. Above 27,000 requests, or 8 GB for one image, it leaves the costliest images of a scene out; a link, or images chosen one by
  one, do not open then. The memory is that of all images, also of those that are never in one view. The views xz and yz are not counted for
  images together.
- **Brightness.** `packages/core/src/chunkvalues.ts` asks Neuroglancer for a few chunks of a coarse level in the middle plane. The same
  request tells why data cannot be read.
- **Not read:** 64-bit and complex values, plates, tables of labels as labels, a choice of time point or image. Models and Python do not
  read these images yet.

## A folder on the computer

| | Chrome, Edge | Firefox, Safari |
|---|---|---|
| Pick a folder | `showDirectoryPicker` | folder input (`webkitdirectory`) |
| Next visit | the browser can keep the permission if the person agrees | pick it again |

- Only names are read at first, in parts. After 20,000 files the page stops and offers to go on. Small pictures are made when the
  list shows an item, headers are read when images are opened.
- BIDS names and side files are used when they are there. An OME-Zarr folder is one item.
- A project names each image by its path inside the folder, size and digest. It asks for the folder again and checks the files.
  The digest is the SHA-256 of the file, above 32 MB of its size and 32 samples of 1 MB, so that a stack of a hundred large sections
  is checked in seconds. A change between the samples of a large file is not seen.
- The browser keeps no permission by itself. When the person ticks "Remember this folder", the page keeps the directory handle in
  IndexedDB with what was said about the images. On the next visit the browser asks again, and Chrome offers "Allow on every visit".

**Sections and contrasts.** The list has a table of section, contrast and position per image. They come from BIDS names, from words
that microscopes use (`DF`, `Nissl`, `section 12`), from a pattern such as `*_{section}_{contrast}`, from the number of the section
times a distance (then called assumed), or typed. The list can stand in their order, and a stack takes the order of the list. On the
image on screen they can be corrected too, without a change of the order. Gray and color planes of the same bit depth can stand in
one stack: gray becomes three equal samples.

## Comparing images (#280)

Stains and sections side by side are planes of one stack, in one Neuroglancer viewer: `packages/app/src/compare`.

- `together.ts`: which images belong to one section of one subject, which are neighbors, and the next stain. It knows no views, so a list can use it.
- `align.ts`: the pose of each image in a common plane (a 2 x 2 matrix, and where its middle lies, in µm), the fit to
  points, and sets of images that are aligned with each other. An image without a pose lies with its middle on the middle of the others.
- `match.ts`: the pairs of points a person places. `rough.ts`: a first fit from the outline of the tissue alone.
- `arrangement.ts`: which image is in which view and where it looks. In links and project files: `ui.views`, and
  `ui.image.planes[].align` and `.pixel`.
- `picture-look.ts`: how the MRI, the photo and other slabs beside the stains are shown (`ui.views.looks`). Links and project files carry only
  numbers, a color and a flag in it, never a shader.
- `views.ts` runs in the Neuroglancer page, `bar.ts` in the page around it. `packages/core/src/panels.ts` has the parts that touch
  Neuroglancer.

**The view is turned, not the image.** Each view is a layer group with its own plane, position, zoom and orientation. A mirrored image is
seen from behind (half a turn about the vertical axis). A stretch in one direction is not shown in the view, but outlines, points, and the
place that linked views share follow the whole matrix. So image, label grid, fills and shapes stay in the pixels of the image, and an
alignment can change at any time. Source transforms per layer would also show the images, but every label layer, outline and pointer
position would need the same transform.

**Loading ahead** uses a slice view without a panel at the place where the next stain would be shown. Its requests have prefetch
priority, so they come after what is on screen. As many stains are loaded ahead as fit into the reader's memory limit at the present zoom.

## Safety

- **Hosts.** Images come from the DANDI archive or the computer. The policy of the pages does not change.
- **Links and project files (#88).** `sanitizeState` gets a source class `file`. It accepts `vol/<id>` only for an image that this
  page has opened itself. A link to an image in a dandiset names the dandiset, version and assets; the page looks them up in
  the archive and checks that they give the same `id`.
- **A copied link cannot carry an image from the computer**, and says so. Folder and file names go into the project file only,
  and the share dialog lists them (#90).
- **Python approval (#87)** is tied to the image `id`, so code approved for one image is asked about again for another.

## Order of pull requests

1. **Description and readers:** the description, TIFF, PNG and JPEG readers, the kind `vol`, the `Collection` interface, factor per
   axis in tracing. No visible change; slabs compared byte for byte with `main`.
2. **Any image of any public dandiset** (first visible slice): paste a number, an asset or a link, or pick from the files; the panel;
   view, annotate in the plane, save and open again. OME-Zarr v2 and v3 (#242) included. Models, Python and even illumination
   are off for these images and say why.
3. **A folder on the computer**, with the same list and panel.
4. NIfTI and float.
5. Dataset features as add-ons; models say what they were made for.

## Decided

- Several files open as `sections`, in natural name order ("2" before "10"), and the order can be changed. Planes of different
  sizes stand at the upper left of one canvas.
- New shapes on other images start with a free-text label; the cortex classes stay for those who pick them.
- Time series and more than one OME-TIFF series: the first is shown, with a choice in the panel.
- Other archives and servers: not now (decision of the project lead, 22 December 2026).

## Public examples (CC-BY-4.0)

| Dandiset | What |
|---|---|
| 001278 | HiP-CT of human brain, OME-Zarr 0.5 (an example in the dialog) |
| 000108 | MRI of a human brain, OME-Zarr 0.6, 32-bit float (an example in the dialog) |
| 001246 | one block of cortex in three contrasts, OCT, OME-Zarr 0.4 (an example in the dialog) |
| 001875 | color images of nerves, OME-Zarr 0.4 with channels apart, no pixel size |
| 000108 | 110 photos of slabs, JPEG, most turned by the camera |
| 001345, 001353 | fluorescence sections of mouse brain, TIFF, with `PixelSize` and `SliceThickness` |
| 001630 | bright-field nerve sections, TIFF |
| 001442 | electron microscopy, PNG |

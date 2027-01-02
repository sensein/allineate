# Release notes

What changes for people using the deployed site (https://sensein.github.io/allineate/), newest first. Developer details
are in [docs/dev/ARCHITECTURE.md](dev/ARCHITECTURE.md).

## Next deploy

### A gallery in Explore (issue #703)

The list of Explore can be shown as a **Gallery**: a matrix of pictures, one for each image that the filters leave. Choose several by clicks,
Shift-click, or a lasso, and open them together. A slab still opens alone. See [the guide](user/GUIDE.md#2-find-and-open-a-sample-explore).

### Draw on every view of a section

Beside the open image of a section you can now draw on its other images, such as bright field or Nissl, on the section next to it, and on the
template, as on the photo and the MRI beside a slab. A shape belongs to the image you drew it on, in that image's own pixels, and shows dashed on
the others. Saving, links and project files keep it there. The place in the template is approximate.

### Align two images automatically (issue #654)

**Align two images** lays one open image on another, for example two neighboring sections, whether they are on each other, one after the other, or
side by side. You choose which one moves. **Side by side**, next to it, shows images that lie on each other apart again, still aligned. The tool of that name under **Run** has the same list of images. **Display** works on the result, for
each image by itself, and what you set there stays when you go back. It runs in your browser, on the graphics card where there is one. You
see the images before and after, and keep the result or drop it. Nobody has checked it, and the page says so. **On each other, to align them** in **Open** opens sections as layers for this.
See [the guide](user/GUIDE.md#align-them-automatically).

### Open an image from the front page, and each image with its own brightness (issue #654)

The front page has a button **Open an image**. It leads to the datasets with their pictures, where you can choose one or several images.

Images that are open on each other now each get **Auto** when they open. Before, they stayed as stored, and dark field covered bright field.
**Side by side** now shows bright field and dark field of one section side by side, each where its file places it. Before, they opened on each
other, because their files name the same space. Images of one section that were scanned in parts have names of their own under the picture, such as "chunk 2".

### Choose several images under their pictures (issue #654)

In **Open**, each picture of a dataset has a box for each of its images. Tick two or more, and a bar asks how you want to see them: on each other,
one after the other, or side by side. Before, this was only in a second list, behind a link below all pictures. That list is still there as
**Files by name**, for files without a picture. A slab still opens alone.

### One name for everything (issue #646)

The Python package, the npm packages, and the names inside the files are now **allineate**; before, they were `hwseg`. Label files have the format name
`allineate.labels`, and project files have `allineate.project`. The page does not open files with the old names. No release had them.

### The Workbench is gone (issue #450)

Models and Python are now in **Annotate**, under **Run**. The page has three modes: Explore, Annotate, and Review. `?app=workbench`, and a link that was
made there, open in Explore and say where the tools are. A model no longer runs again by itself when the view changes, also not from an old link.
Python code from a link still waits until you allow it.

### Open an image, with pictures (issue #654)

**Open** is in the top bar in every mode. It shows the datasets as pictures first, then a card for each slab or section. One press opens a slab
with its stains. A link or a dandiset number, and a folder on your computer, are one press away. The button was called "Open data".

The list of files shows the section and the stain in words, and the small pictures of the site. When you pick several images, the page asks how you want
to see them: on each other, one after the other, or side by side.

For images on your computer you no longer need a folder: choose or drop one or several files. A project file opens there too.

### Auto runs once when an image opens (issue #545)

An image that opens gets **Auto** about a second after it shows, unless a person, a link, or a project file has set it. **Reset** shows it as it was
before. **Auto for every image** in **Display** switches this off and on. Several slabs side by side open without it.

### Auto keeps the colors of photos and stained sections calm

Black point, white point, gamma and **Auto** now change only how light a color image is, and its hue stays: Nissl no longer turns bright violet,
bright field no longer turns orange, and the fibers in dark field stay yellow. See [CHANNELS.md](user/CHANNELS.md#color-mapping). In a link or
project file with a color image that was saved before, the image keeps its old look, but the page asks before it uses the old drawing code, and
Display does not change it. Open the image again and share a new link. The photo beside a slab can look a little different in such a link. Labels
and what a model reads do not change.

### Run has a model for nuclei, the Python examples, and results as layers (issue #450)

**Run** in Annotate now also offers an experimental model for nuclei. It finds many small objects, so its result is a layer over the
image, not a list of shapes. Two other models for nuclei are no longer offered: one missed many cells, and one was not checked. A link that names
one of them opens the image and says so. The examples for Python are in the drawer with the code, also the one with level sets. Your own code can propose
shapes or add layers: choose under **Result**. A new list, **Results over the image**, has **Run again** and **Remove** for each such layer.

### The line "Visible" is gone (issue #646)

The information about the open image no longer has the line **Visible**, which guessed from the zoom which structures can be seen. The line
**Window (model)** is gone too: it belonged to models that are no longer in the page.

### The programs with hand-written weights are gone (issue #646)

`fable_*`, `hier_*`, and the other programs with hand-written weights are no longer part of the page. An old link or project file that names
one opens the image and says that this page does not have the model; its results are not computed again.

### The view stays at its place when an image is laid anew

After aligning by hand, or "Back to the file's place", the view could jump: x, y, and z of the place changed places, so it often showed another plane, and
the numbers under the image had the wrong letters. Shapes were always kept where they were drawn on the image. A link or project saved after such a jump
opens at the place that was on screen.

### Click a slab in the brain to open it, and one button back

In **Slabs on MRI**, the bar names the slab under the pointer, and a click on a slab opens it beside its MRI and photo, at the point that was
clicked. The button **All slabs** at the bottom right of a slab leads back to the same point of the brain. A drag still moves the view. **Macaque sections in the template**, in the list of Explore, is new and works the same way, for the sections of one brain in dark field, bright field, and Nissl: **All sections** leads back. Each section is flat, placed by software, and not checked. One of the opening views shows a section face on.

### Macaque sections beside their template, and a map for slabs and sections

A section of DANDI:001762 has a new view, **Template**: the MRI template of a macaque brain, cut in the plane of the section, as the MRI stands
beside a slab. **Map of sections**, or **Map** beside a slab, shows all slabs of MITU01, or all sections, as lines on the MRI or the template, and one click opens another one. Nissl and
tracer sections are on one map, each in its color, and the arrows go through both by sample number. The places are approximate, and nobody has
checked them.

Dark field and bright field of one section are now one section with two images: buttons at the bottom left, F, and side by side, at the same place
and zoom. Beside the template, a button switches each view on or off: the template, dark field, bright field, and the Nissl section next to it.

The slabs on the MRI have such buttons for the MRI and each stain. In Explore, **All in one view** opens them once a dataset is chosen.

An image that you put beside one from a card, a link, or a file now gets Auto too. What the card, link, or file shows stays as it was saved.

### Brain regions over all slabs on the MRI

The view of all slabs on their MRI now has **Regions** in **Display**, off at first: outlines and names on the xy, xz and yz views, over the MRI and
over the stains, and **Fill** on every cut. The choice stays when you open a slab and come back.

### The MRI beside a slab shows its own regions

With **Regions** on, the MRI beside a slab has the outlines that were made on it. Until now it had those of the slab, which lie a little off it.
Names and colors are the same in both. Regions that the file says not to use are now named in the list of warnings, for the slab too.

### Fill and opacity of the annotations

**Display** has a line **Annotations** when shapes are filled: **Fill** (`Shift + H`) shows or hides the fill of all of them, and **Opacity** sets how
strong it is. The shapes do not change. With the fill off, a cut-out has a red outline. The opacity in Workbench is for results of models only now.

### Python in Annotate (issue #450)

The **Run** tab lists Python next to the model: an example that outlines tissue, and your own code. The code is in a drawer beside the image. What it
marks comes back as proposed shapes, which you keep or remove. A project file holds the code of the shapes you kept.
While code or a model runs, the tab shows the time and the step. See [the guide](user/GUIDE.md#4-draw-and-label-regions-annotate).

### Auto uses all the grays for the tissue in view (issue #545)

**Auto** in the **Display** panel now sets black point, white point and gamma so that the tissue in view fills the range from black to white as evenly as
possible, with one rule for every image. It says in words what it did. With several stains together it sets the ranges that were measured for them
beside each other. See [CHANNELS.md](user/CHANNELS.md#auto).

### Fewer edges between the strips of a slab

The page brings neighboring strips to the same brightness. The numbers for it were partly wrong and made edges that the images do not have, such as the
one at the bottom of slab 33. All joints were measured again, in the tissue that both strips show. This changes the display only: no data, no shape and
no result of a model. See [Joining the strips of a slab](models/STRIPS.md#brightness-at-the-joints).

### Even illumination no longer moves the strips (issue #374)

**Even illumination** changes the brightness only. The strips of a slab stay where they fit together, so the regions and layers stay on when you
switch it off. To check the original data, open **More** in the **Display** panel and check **Strips where the files put them**: even illumination and
the regions are off meanwhile, and shapes stay where they were drawn. Older links open as they were made.

### A shape keeps its number

When you delete Cortex 1, Cortex 2 stays Cortex 2, and the next shape takes the next number that Cortex has not used. Undo brings
Cortex 1 back. No number is given twice on an image,
also after Undo or a reload. The number is saved with the shape, so a comment or a message that names a shape stays true. Shapes of older files
get their numbers once, in the order they were drawn. When you open the file of somebody else beside your own shapes, a name that is there twice
says whose it is.

### Labels and brain regions over an image (issue #419)

Images of DANDI 001762 (macaque sections) and the slabs of DANDI 000108 now have a layer **Regions** in the **Display** panel, off at first: outlines, the name
under the pointer with the parts of the brain above it, and what the file says about its own errors. A sign with a
number above the image lists the warnings that hold for the view, first of all that software made the labels and that no anatomist has
checked them. A link opens with the layer on.
See [the guide](user/GUIDE.md#3-view-it-well-channels-and-navigation).

### The history of a shape (label format 1.5.0, issue #451)

When you change a shape that came from a file, the file keeps what the change replaced: who drew it, or which model, and
when. The box of such a shape says it in one line, such as "Drafted by a model, edited by two people.", then lists each
edit, oldest first. A deleted shape leaves its record in the file. A merge with `allineate.merge` keeps every record, and a save
without names takes the names out of them, too. The history does not say how much a shape counts. Label files are now
written as 1.5.0; files of 1.4.0 still open, and their "edited by" is shown as the first edit. See
[SCHEMA.md](labels/SCHEMA.md#compatibility).

### Outlines with holes and separate pieces; older label files are not opened (label format 1.4.0, issue #152)

An outline can now have holes and separate pieces, and an outline without its fill marks no voxels. **Label files made
before this (label format older than 1.4.0), and project files that hold one, are not opened.** There was no release
before, so they are not converted. The page and `allineate` say why and do not change the file. The page says it on the image
at every way in: Load labels and Load project in each mode, a file dropped on the page (in Review too) and a file opened
from the front page. Shapes you draw, links and review sets are not affected: no label file is kept in the browser. See [SCHEMA.md](labels/SCHEMA.md#compatibility).

### The programs with hand-written weights left the model menu (issue #177)

The menu no longer offers `fable_blobs_v2`, `fable_vessels_v2`, `hier_cells`, `hier_vessels` and `hier_regions`. A trained model is
to replace them. Behind "show experimental models" there are drafts for tissue and nuclei; there is no model for vessels or cortical
regions until then. Links and project files that name one of the five still open: the page says that the model is retired, computes
the saved result layers as before, and runs the model only when you press Run.

### Strips of a slab are joined where they fit together (issue #295)

With even illumination on, a slab shows its strips at measured places, and the sharper of two strips where they overlap. The overlaps
were blurred before, because the archive states many places wrongly by about 0.05 mm per strip. All stains of a slab share one set of
places, so they lie on each other. 69 strips in 42 images that the archive states on top of others are shown again. For images from November 2021 on, the voxel height of YO is corrected as well. Shapes, results and
links record the version of the places; the note under the switch says when they were made with other ones. Shapes drawn before this
do not move. See [STRIPS.md](models/STRIPS.md).

**Label files and project files of an earlier version cannot be opened on most slabs.** The grid of a slab is larger now, and a slab is
named by all its strips. The page says so, and does not change the file. Of an older project file, the view still opens. Links still
open, with all strips of the slab.

A review set says at which places the strips were when its outlines were made (`strip_places`). When the page shows them elsewhere, it
hides the outlines, takes no answers and says what to do. A set that does not say it counts as made at the stated places. See
[REVIEW-SET.md](review/REVIEW-SET.md).

### Virtual volumes are served by the tab that opened them (page tokens, issue #73)

Every virtual volume URL (the stitched slab, model segmentations, painted labels) now names the Neuroglancer tab that
serves it: `virtual/<page token>/slab/...` instead of `virtual/slab/...`. Each tab registers its token with the service
worker, which sends that tab's requests to it and to no other window.

- **Reload tabs that were open during the deploy.** A tab left open keeps running the old page. Once the new service
  worker takes over, that tab's virtual volume URLs carry no token and answer 400 ("the URL names no page"), so its
  image and model layers stop loading. Reloading the tab fixes it. Nothing is lost that a link would not restore:
  painted labels that were not exported or saved in a project file are lost with any reload.
- **Shared links made before the deploy still open.** The tab that opens one points its volumes at itself (and at this
  site, for links from the pilot's URLs).
- A link that carries Python code asks for approval only in the tab that opens it, never in the tab that made it.

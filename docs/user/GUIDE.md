# User guide

allineate is a browser app for the light-sheet microscopy of the human brain in
[DANDI:000108](https://dandiarchive.org/dandiset/000108). You find a sample, view its stains as channels in Neuroglancer,
draw and label regions on a plane, save your work as a project file, and export the labels. Image data stream from the
DANDI archive chunk by chunk. Nothing is uploaded, and no data or results are stored on a server.

This guide describes the app as it is on `main` in December 2026. Features that are planned but not built are listed at
the end. The screenshots were taken from `main` on 2026-12-25, in headless Chromium with software WebGPU, in a 1440 x 900
window.

## Contents

1. [Open the app](#1-open-the-app)
2. [Find and open a sample (Explore)](#2-find-and-open-a-sample-explore)
3. [View it well: channels and navigation](#3-view-it-well-channels-and-navigation)
4. [Draw and label regions (Annotate)](#4-draw-and-label-regions-annotate)
5. [Save and reload a project](#5-save-and-reload-a-project)
6. [Export the labels](#6-export-the-labels)
7. [Compare samples and results](#7-compare-samples-and-results)
8. [Review](#8-review)
9. [Models and Python](#9-models-and-python)
10. [Share a link](#10-share-a-link)
11. [Credits (About)](#11-credits-about)
12. [Not built yet](#12-not-built-yet)
13. [When something goes wrong](#13-when-something-goes-wrong)

## 1. Open the app

Open <https://sensein.github.io/allineate/> in a recent desktop browser.

The front page says what allineate is for and lists featured datasets. **Open in Explore** opens one on a first view,
with its other images in the list beside it. **Details** has size, license and how to cite it. **Open an image** shows all datasets with
a picture of each slab or section, where you can also choose [several images](#images-together). Under "Open something else" you can
open images of a dandiset, a folder on your computer, or a project file. The name **allineate** in the top bar leads back to this page. A link to a view
skips it.

- **Service workers must be allowed.** The app stitches the strips of a slab into one volume through a service worker.
  Some private-browsing modes block service workers.
- **WebGPU** (recent Chrome or Edge) is needed for most models. ONNX models run on the CPU without it, more slowly.
  Viewing, drawing and Python do not need it.
- **Network access** to the DANDI API and the DANDI archive on Amazon S3 (the data), and to the EBI Ontology Lookup
  Service (label search, optional).

The top bar is the same in every mode:

- the **mode switch**: Explore, Annotate and Review. Switching modes keeps the view, the layers and
  your drawings;
- the **data line** (for example `MITU01 · YO · sample 98 · whole slab`), which goes back to the list of samples;
- the **status** of the page. Click the arrow next to it to see the running tasks and the log;
- **About**, **Copy link**, **Save** and its menu ▾ for project files.

In Annotate, the status and **About** are under **•••**, and **Copy link** is called **Share**.

To run the app from a checkout instead, see the [developer guide](../dev/GUIDE.md#run-the-page-locally).

## 2. Find and open a sample (Explore)

The app opens in Explore, with nothing loaded yet. In place of an image it shows a few examples, and the ways to open a dandiset, a folder
or a project file. Work that this browser kept and that you did not save is named there too. A link or an address that names a sample opens it at once,
for example `?app=explore&sub=MITU01&sample=33`.

The left side lists every sample (slab) of DANDI 000108, read live from the DANDI API. If the
API does not answer, the app uses a stored copy of the list and says so.

![Explore: the samples of subject MITU01 that have YO, one row each with a small picture and its stains, and sample 38 on screen.](img/explore.jpg)

1. Type a number or a subject in **Find a sample**. **Filter** opens the rest: **Dataset** (when there are several), **Subject**,
   **Stain** and **Region**. The line below the list's order counts what is left and names what is chosen. **Clear** shows everything again.
2. **Arranged by** says how the list is arranged. The first property counts most. **+** adds one, and only those that tell the images apart are
   offered. Click a name to change, move, or remove it, and the arrow beside it to turn its direction around. Dataset, subject, stain, and region give
   headings, and a date gives one for each month. **Along the brain** and **Number** only sort. A property that stands after one that only sorts gives no
   heading. When stain gives the headings, a sample stands under each of its stains. A dashed line says where sections are missing.
   For MITU01 the order along the brain was measured; for the others it follows the sample numbers. The macaque sections of 001762 follow their numbers too. **note** marks those whose order is in question: point at it, or open the details, to read why.
3. Each row shows a thumbnail, the name and the stains of a sample. **incomplete** marks one with strips that DANDI does not
   have. The arrow at the end of the row opens the details: the number of strips, the voxel size, the size on DANDI, the region,
   the acquisition date and a few fields from the sample's metadata file (pathology, fixation, embedding, microscope).
4. Click the thumbnail or the name to open the sample. Click a stain to open it with that stain as the main channel.

The opened sample replaces the list with its own panel: the channels (the other stains imaged in the same acquisition),
the sample's metadata, what is known about the image on screen, and a button that goes on to Annotate. **‹ All samples** goes back to the
list. **Next ›** and **‹ Previous** (keys **J** and **K**) go along the list, and quick presses move several samples at once. The stain you chose stays; a sample without it shows another one
and the page says so. The browser remembers the arrangement.
A link carries them too, with the filters: it opens with the list beside the view. An image that allineate cannot open yet has a link
**Opens in Neuroglancer**.

**Photos of the slabs.** For 107 slabs of MITU01 the button **photo** opens the photo of the section on a ruled mat, next to the
buttons of the stains. Draw on it as on any other image. It is shown upright, as the camera noted. For 103 photos the scale is known from
the ruled mat under the slab; the others count pixels. For six numbers (57, 81, 150, 151, 165, 166) the slab and the photo show
different sections, and the page says so.

**Make the panel narrower.** The handle between the left panel and the image has two arrows. **‹** goes from the full panel to
thumbnails only, and then closes it; **›** goes back. The key **T** goes through the three widths. Click a thumbnail to open its sample; the sample
on screen has a frame. The page remembers the width. In a small window the thumbnails are a row under the image.

**Another acquisition, or one strip.** Some slabs were imaged more than once. The details of a sample (**▾**) then list the
acquisitions with their dates and strips, the whole ones first; click one to open it. Under **Strips** each number opens that strip
alone.

**Many images at once: the gallery.** The switch **List | Gallery** at the top of the list shows every image that the filters leave, one
tile for each stain of each sample, over the viewer. The filters and **Arranged by** work as for the list, and its headings are the same. Pages hold
12, 24, 48, or 96 images. Before an image is open, a picture that does not come with the site is replaced by the name of the image.

- A click chooses an image, and a second click takes it off. **Shift**-click takes all from the last one you touched, also across pages.
- **All** (with the number) takes what the filters leave, on every page. **This page**, **None**, **Invert**, and **Select all** on a heading do
  what they say. What you chose stays when you change the page, the filters, or the order.
- Drag with the mouse or a pen around tiles to choose those inside. With **Alt**, the drag takes them off. **Escape** cancels the drag.
- **Show only chosen** and **Remove chosen from view** narrow the gallery; **Bring all back** undoes it.
- **Open** on a tile, or a double click, opens that image alone. With several chosen, the page asks how to see them, as **Open** does. A slab
  opens alone, and the page says so.
- With the keyboard: **Tab** to a tile, the arrow keys move, and **Space** or **Enter** choose.

Opening an image goes back to the viewer. Your choice is there when you come back to the gallery, until you reload the page.

### Open other images

**A link of a dashboard or of Neuroglancer** goes into **Open**, **From a link or number**, too. A slab of this list opens as a slab, any other image as an
image. Only the images are used, not the colors or the position, and the page says how many images of the link it does not show.

**Open** in the top bar has three ways to an image, in every mode:

- **Datasets** shows the datasets of this site as pictures. Choose one, and each slab or section is a card. Type a number, a name, or a stain to
  find it. One press opens it: a slab with all its stains. Under each picture is a box for each image: tick a photo, or another contrast of the
  same section, and press **Open**, or tick several to see them [together](#images-together).
- **From a link or number** opens images of any public dandiset: OME-Zarr, TIFF, OME-TIFF, PNG, and JPEG.
- **From this computer** [reads files or a folder](#open-images-on-your-computer).

For a link or a number:

1. Paste a dandiset number, a link to the DANDI archive, an asset id or the address of a Zarr in the archive, or take one of the
   examples, and press **Look up**. The list shows the images with small pictures (none for large files, and for OME-Zarr only where the site has one). Filter it, or change how it is
   arranged: the line **Arranged by** works as in [Explore](#2-find-and-open-a-sample-explore), without headings.
2. Pick one image, or [several to open them together](#images-together), and press **Open**.
3. When the files do not say the pixel size, the page asks for it. You can leave it empty: the image then opens in pixels,
   without lengths in micrometers. For a stack it also asks for the distance from one plane to the next.

**OME-Zarr is the best format for large images.** The page loads only what is on the screen, at the zoom you look at. A TIFF, PNG or
JPEG file is loaded as a whole: from 20 MB on, the page says how large it is before it loads it, and it does not open files above
500 MB.

- **Volumes**, such as HiP-CT and MRI, open in the middle plane. The list at the lower left has the other planes, and
  **all**: the three planes and 3-D.
- **Slides**, one file each, open alone or together, also when their pixel sizes differ. Different sections become one stack. You can then [compare them](#compare-stains-and-sections).
- **Brightness and color.** A gray image opens with the brightness of the data in its middle, a color image as stored. Black and white
  point, gamma, color, **Auto** and more are in the [Display panel](CHANNELS.md#opened-images), the same for every image. Auto runs once by itself when
  an image opens; **Auto for every image** in Display switches that off.
- OME-Zarr 0.4, 0.5 and 0.6 are read, with whole numbers of up to 32 bits and 32-bit floats. Of a time series, the first time point
  is shown. When a file cannot be opened, the page says why.

The control for the **planes** is at the right end of the bar above the image, for every image and in every mode: the direction, one plane back
and forward, a slider, and **Middle**. On a touch screen the slider is wider. The keys are `,` and `.` or **Page Up**
and **Page Down**; with Shift, `,` and `.` go ten planes. Planes have the numbers of Neuroglancer, which count from 0, as links and files do; the range is in brackets. A slab is bent, so
**Middle** goes to the middle of the tissue at the place you look at. Sections are separate pictures and have one direction.

The bar under the image says which section it is, and the pixel size. Click
the pixel size to give or correct it. Shapes stay where they are in the image.

#### Images together

Tick several images, and a bar says how many are chosen and asks how you want to see them. In a dataset the boxes are under the pictures, one
for each stain. What you ticked stays ticked while you search; **Clear** starts again. A press on a picture opens that image alone. A slab
says "opens alone": it cannot be open together with other images yet. **Files by name** has all files of the dandiset, also those without
a picture here; there you can correct their sections and contrasts.

- **On each other, to align them**: each image is a layer, also when they are different sections. OME-Zarr only.
- **One after the other, as a stack**: for different sections. When the page does not know that they are different ones, the button says
  **Together, as their files say**.
- **Side by side**: a stack with up to four images next to each other, also when their files name a common space. Volumes cannot stand side by
  side: they open on each other, and the page says so.

Volumes, slides, or both can be open on each other. The list **Images** at the upper left of the view has a line for
each. Switch an image off, or move its slider to see more or less of it. **Adjust** opens its brightness and colors. Each image gets its own
black and white point when it opens ([Auto](CHANNELS.md)).

- **When the files name a common space**, such as an atlas, each image stands at the place that its file states, with its turn and its
  size. A small scan then lies at its place in a large one, and a bright-field image on the dark-field image of the same section. The
  page does not check that they fit. Switch one off and on to see it.
- **When they name no common space**, the images open all the same. They are put in the middle, at the right size, and marked
  "not aligned". When the files state places in spaces of their own, these are used, and the list says so.
- **"not checked"** stands at images of different subjects or templates that name one space. Nothing here checks that they fit. An
  image that you delete in the viewer says "removed from the view".
- **Labels and outlines belong to the first image**, the largest volume or slide. The list names it. Tracing reads its values, also when
  another image covers it.
- **Different sections** without a common space become a stack instead: one section after the other. **On each other, to align them** opens them as layers,
  to compare or align them.
- **Colors of slides**: the color controls act on the first image, or on the one where you pressed **Adjust**. They name it.
- Up to 24 images can be open together. A link and a project file bring them all back. TIFF, PNG and JPEG files open as a stack only.

##### Scenes of a dataset

Some datasets hold scene files: views in which their makers put several images together, such as a whole hemisphere and finer scans in it.
**From a link or number** lists them above the images, under **Scenes**.

- The images open together, each where the scene puts it, with its brightness. Switch one on or off in the list, and zoom in.
- The places that the scene names are buttons in the list. One moves the view there.
- The list says "placed by the scene file". The page does not check whether the images fit.
- The bar under the view gives the pixel size of the finest image in the middle of the view, and of the first image, both by name.
- Only whole images of the same dataset are opened. One that cannot be shown does not stop the others. The page says what it leaves out, and why.
  Lines, boxes, colors and other settings of the scene file are not used.
- The page says when the scene shows an image mirrored, or in another size than the files say, next to the first image. It cannot tell which of
  the two is right. Check left and right then.
- When a view needs very many requests or much memory, the page asks before it opens the images. It also asks when a hidden image would need
  them. Images that need too much are left out.
- A link and a project file bring the scene back, with the places from the scene file. They say so when the scene file has changed since.
  Points that you add, move or rename in the layer "scene places" come back in the layer "added places".

##### Align them automatically

**Align two images** lets software lay one open image on another. The button is under the image, however the images are
shown: on each other, one after the other, or side by side. Choose which image stays, which one moves, and **Align automatically** or
**By hand…**. The tool **Align two images** under **Run** has the same list of images. **Align automatically** in the list of images on each
other does the same for that image. A slab has no such button: the dataset says where its stains, MRI, and photo lie.

1. Lay the image roughly in its place first, when it is far off: the software starts from where the images lie now. A quarter of the image is the
   most that it moves one, and 25 degrees the most that it turns one.
2. It works on the plane that you see, and takes a few seconds. When the images still load, it waits for them first. **Stop** ends it.
3. The page shows both images before and after, side by side: the first one is green, the other one magenta, and both together are gray. Of a color image
   you see how light it is; on white glass, how dark, so that the tissue has the color and the glass is black. Zoom and move to compare. **Keep it** lays the image there. **Drop it** leaves everything as it was.
   Drawing, shapes, and Save wait until then.
4. **Adjust** with the name of an image opens **Display** for it: black point, white point, gamma, and Auto. **Own colors** shows both images in
   their own colors, one over the other. What you set before counts here, and what you set here stays when you go back.
5. After **Keep it** or **Drop it**, **Side by side** is beside **Align two images**. It shows the images apart, up to four at a time, each still
   where you aligned it. The button is there whenever flat images lie on each other, however they were opened. Volumes have no such view.
   Of two images side by side, the same button is **On each other**. Two that you chose from three or more on each other have **Back to all 3 images**
   there instead. When you align the two again, the software starts from there.
   While only the two are open, a project file holds only these two: go back first to save all images. **Save** says so when others were aligned.
   A view side by side shows its image turned and sized as a whole; a stretch in one direction shows in the outlines and in the place that the views share.
   Images that you aligned with each other stay together: when you align one of them to an image outside this group, the whole group moves along,
   and when you align two of the same group, only the one that you chose to move does.
   Of three images or more on each other, the others stay in place. When that is the first one, it stands still on the screen and the
   others are laid on it anew, because places are counted in the first image.
6. When a size changed by more than 5 % in one direction, the bar says so, for example "Stretched by 8 % in one direction: look closely". Tissue
   can really differ that much, or the fit can be wrong. The 5 % is a choice, not a measured limit.

The page cannot tell whether two sections belong together: sections that lie far apart can be fitted too. The software turns, moves, and
stretches the image. It does not bend it, so torn or squeezed tissue will not fit everywhere. Nobody has checked the result: the list says
"fitted by software, not checked". When the images do not get better, or would move too far, the page says so and changes nothing.

It runs in your browser, on the graphics card (WebGPU). When the browser has none, or the graphics card fails, it runs on the processor, and the page says
so. No image is sent anywhere. The result is kept like an alignment by hand, and **Align by hand…** can correct it: mark pairs of places then.

##### Align them by hand

**Align by hand…** in the list lays an image on the first one, turned in any direction. It works for a small scan in a large one, for a slide in a
volume, and for two slides or slabs.

1. Two views open, each with one image. They move by themselves: scroll goes through the planes, Ctrl and scroll zooms, Space (or Shift)
   and drag moves. The slider and buttons above a view choose the plane and another cut. On a touch screen two fingers move and zoom a
   view, and a tap marks a place.
2. Click a place that you find in both images, then the same place in the other image. No image moves when you click.
3. Mark three pairs or more, far apart. The bar says how far they are off, for each pair too. Click a pair to see it in both views. Drag a
   point to correct it.
4. **See the fit** shows the same place in both views. **Done** keeps the alignment. "Save project" or a link keeps it for later: the page
   asks before you leave marked pairs or an alignment that is not saved. A project that you save before **Done** does not hold the marked pairs.

**Turn and move** keeps shape and size. **Also change the size** stretches all directions alike. **Stretch each way** is a full affine, and
needs four pairs that are not in one plane. **Mirrored** is for an image that shows the other side.

The list then says "aligned by hand". The alignment stays in links and project files. **Save as a file** gives it as OME-Zarr 0.6 metadata: an
affine from the coordinate system of one image to that of the other. **Back to the file's place** removes it. Nothing is written to DANDI.

You can annotate in the plane, copy a link and save a project. Models, Python and even illumination do not work on these
images yet. A page address that ends in `?data=001278` lists the images of
that dandiset ([Links to a dandiset](SHARING.md#links-to-a-dandiset-or-one-of-its-images)).

For some dandisets the site knows the sections, their stains and their order, such as `?data=001762`: brain sections of a macaque.
Their list has only these images; **Show the other images too** adds the rest, such as maps made from them. A position marked
"assumed" was not measured.

### Open images on your computer

**Open**, then **From this computer**, reads images on your computer. The files stay there: nothing is uploaded. TIFF, PNG, and JPEG open.
OME-Zarr and NIfTI on your computer do not open yet.

- **A few images**: press **Choose files…**, or drop them anywhere on the page. One image opens at once. Several are picked in the list, and the
  page asks [how you want to see them](#images-together).
- **A project file** that you saved opens in the same way, by itself. When it asks where its images are, choose them or drop them on the page.
- **A folder**: drop it on the page (Chrome and Edge), or follow these steps.

1. Press **Choose a folder…**. The list shows its images with small pictures. In Firefox and Safari the browser may speak of an
   upload. That only lets the page read the files.
2. For a stack of sections, open **Sections and contrasts**. Type the section, contrast and position of an image, or read them
   from the names: `*_{section}_{contrast}` fits `brain_12_Nissl.tif`. `{section}` is a number, and `*` is any text. The page
   shows what it reads from the first, the middle and the last name: check these before you press **Read the names**. When the
   sections are evenly spaced, give the distance from one section number to the next and press **Fill in positions**.
3. Under **Arranged by**, choose section, position, or contrast. Then pick the images, and press **One after the other, as a stack**.

The page reads a section number from a name only when the name is clear, such as `slice012` or `M23_s012_DF`. Check the list all
the same. Files of other formats, such as CZI, are counted but not shown.

Chrome and Edge can keep the folder for your next visit: tick **Remember this folder**. It is off at first. Other pages on
sensein.group, including test versions of this site, could then read this folder. Do not tick it for confidential data. This
changes when the app has a site of its own ([#68](https://github.com/sensein/allineate/issues/68)). Other browsers ask for the
folder again on each visit.

What you type in the list stays while the page is open, also when you choose the same folder again. To keep it longer, remember
the folder, or open the images and save a project. The page asks before it drops what is not saved.

To correct a section or contrast later, click the pixel size under the image. The list takes the correction too. The order of the
planes stays.

**Copy link** does not work for these images, because a link cannot carry them. **Save project** does: the file holds your
labels and the names of the images and their folder, not the images. When you load it, the page asks for the folder and checks
that the files are the same. Files that you renamed or moved inside the folder are found by their content, and the page says
which. If the content of a file changed, the project does not open.

## 3. View it well: channels and navigation

![An opened sample: YO and NN of the same acquisition as two channels, in green and magenta.](img/explore-open.jpg)

**Display.** Press **Display** at the lower left of the image, or the key **C**. The panel is the same for every image and in every mode. Drag it by its title to where you want it; the arrow in the title folds it. Tick a stain to show it. Click the name of a channel to set its black
point, white point and gamma, or press **Auto**. **Only** shows one channel alone, and **Reset** takes a channel back to how it opened. **More** has
brightness, contrast, opacity and the background. Press the color of a channel to make it gray, fire or any color. **Distinct colors** gives all that are shown
colors that can be told apart, and **Original** brings back the colors from before. No color shows or hides a channel ([Colors](CHANNELS.md#colors)). The first channel is the main stain: models and Python read it.
[CHANNELS.md](CHANNELS.md) describes the panel in full.

**Regions.** Some images have labels: brain regions or layers that somebody drew or a program made. For these, **Display** has a line **Regions**.
It is off at first. Switch it on to see the outlines over the image. Point at a region, or touch it, to read its name and the
larger parts of the brain it belongs to. With the mouse, your annotations at that place are named below it
([section 4](#4-draw-and-label-regions-annotate)). The line below the name of the labels says which template and which atlas they come from.
**The warning sign** above the image shows how many warnings hold for what is on screen, such as "Made by software, not checked by an
anatomist." Point at it, or touch it, to read them. **How sure is it?** shows what the file says about its own errors. A picture saved with
the camera of the viewer has the outlines and that first sentence in it. A dotted line marks a region that the file says not to use. When several sets exist, choose one from the list.
Entries that start with **How sure** show, as colored areas, where the regions of a set are tested, not tested, or close to a border. The name
under the pointer says the same for one place. If the order of some sections is in question, the warning sign names them. A link
keeps the layer on. If something is wrong, mark it in **Annotate** and add a comment. The regions of a slab fit its strips at their
corrected places. They go off while **Strips where the files put them** is on, and need the whole slab. Even illumination does not matter to them.

**Regions over the MRI.** The MRI beside a slab of MITU01 shows its own regions, not those of the slab. They have the same names and colors, so a region
looks the same on both sides. They reach as far as the MRI does. They come coarse first and get sharp when more has loaded. The set **layers** follows
the cortex. The set **regions** is coarser there than on a slab (0.48 mm), and its outlines often run outside the brain, by about 0.6 mm and in places more than 1 mm. The MRI
itself lies about 1 mm off the slab (median of all slabs), so the pointer does not mark exactly the same place in the two views. The warning
sign says so. The photo has the regions of the slab.

**From the brain to one slab, and back.** Open **Slabs on MRI**: all slabs of one brain at their places in its MRI. The bar at the bottom names the slab under
the pointer. Click it to open that slab beside its MRI and photo, at the point that you clicked. A drag moves the view and opens nothing. Without the mouse,
move the cross and press **Open slab**. The button **All slabs**, at the bottom right of the slab, leads back to the same point of the brain. The places were found by software, and nobody has checked them. **Macaque sections in the template** works the same way for the sections of one macaque brain in dark field, bright field, and Nissl, with **All sections**. Bright field covers dark field, because both show the same sections. The template is another brain. Each section is flat. Where sections cross or lie close together, the page can name a neighbor.

**Regions over all slabs on the MRI.** The view of all slabs on their MRI has the same line **Regions**, with the regions of the MRI. Outlines and names
show in the xy, xz and yz views, over the MRI and over the stains. A slanted cut and the sections in the 3-D view show regions with **Fill** only, without names.
The outlines come coarse and get finer as you zoom in. The slabs lie about 1 mm off the MRI, so over a stain the regions can be off by that much.
The choice stays when you open a slab and come back.

**Even illumination**, at the top of the **Display** panel, removes the strips, the fine lines and the change of brightness with
depth from the display. It is on at first; the switch or the key **I** shows the stored image. Next to it the page says what
you see: **even**, **stored** or **no correction**. Click that for the reason. The correction can also add soft light or dark
patches that are not in the tissue, so compare a finding with the stored image. It changes what you see only: models and
Python read the stored values.

**Where the strips lie** does not depend on it. The page puts the strips of a slab where they fit together and shows the sharper one where two overlap,
because the archive often states their places wrongly. All stains of a slab move together, so they stay on each other. To check the original data, open
**More** in the **Display** panel and check **Strips where the files put them**. Even illumination and the regions are off meanwhile. The note says how far tissue moves
and what could not be measured; [STRIPS.md](../models/STRIPS.md) has the details. Shapes do not move: the note says when some were
drawn with the strips at other places. A link opens with the setting it was copied with, and older links open as stored. An address
that you write yourself, such as `?sub=MITU01&stain=NN&sample=33`, opens with it on; add `&even=0` for the stored image. Slabs are bent, so **Go to the middle of
the slab here** moves to the plane in the middle of the tissue at the current place.
A slab with a correction opens on a plane inside the tissue, the same one for all stains of its acquisition.

**Navigation.** The viewer is Neuroglancer, so its usual controls apply in a cross-section panel:

| To | Do this |
|---|---|
| pan | drag with the left mouse button (in Annotate with the **Select** tool, or with Space held); the arrow keys move one voxel |
| zoom | Ctrl + mouse wheel |
| move one plane in depth | mouse wheel, or `,` and `.` |
| move ten planes | Shift + mouse wheel |
| switch between one panel and four (x-y, x-z, y-z, 3-D) | Space, with the mouse over a panel |
| see the whole image again | **Fit**, at the lower right of the image |
| see every key and mouse binding | `h` |
| Explore: full panel, thumbnails only, closed | `t` |

### Stains of a slab side by side

The row above a slab chooses what stands on the screen, in Explore and in Annotate:

- **Channels**: one view, as you set it under **Display**.
- **Flip**: one stain at a time. `F` goes to the next stain at the same place and zoom, `Shift+F` goes back.
- **Stains**: a view for each stain, and one with all of them in color. With more than three stains, the first three have a view, and
  the page says which are left out.
- **MRI and photo**: the MRI of the same brain, cut in the plane of the slab, the photo of the cut face, and the stains. For most slabs of
  MITU01. The button says **MRI** or **Photo** when a slab has only one of them. The MRI is coarse at first, and gets sharp when the stains
  are there.
  An address can ask for it: `?app=explore&sub=MITU01&stain=NN&sample=33&views=mri`.
- **Template**: the same view for the macaque sections of DANDI:001762: the MRI template of a macaque brain, not of this brain, cut in the plane
  of the section, and the image. There is no photo.

**Map** in this row shows all slabs or sections as lines on a cut through the MRI or the template. For sections it is called **Map of sections**,
and also brings the template beside the image. Click a line to open that one at that place, or use the arrows and the list. They follow the same order as the list of Explore: sections by sample number, Nissl and tracer in turn, and slabs by
their place along the brain. For sections, choose **both**, **Nissl**, or **tracer** to step through one series. Dashed orange lines are those whose
order, number, or place is in question. The map also names those without a place, and says why. It opens by itself when the window is wide enough.

A section with several images, such as dark field (DF) and bright field (BF), has a button for each at the bottom left, as the stains of a slab do. F goes to
the next one, and the views **DF and BF** and **Template** show them side by side. There each button at the bottom left switches one view on or off, and
leaves the others: **Template (MRI)**, **DF**, **BF**, and **Nissl**, the Nissl section before or after this one. Place and zoom stay the same, and the matrices in the files lay one image
on the other. **Display** is about the image in the chosen view. The two have colors of their own, so they are not added up. You can draw on the image that
is open: open the other one from the list to draw on that.

All slabs or sections of a brain in one volume: choose the dataset under **Filter** in Explore, and press **All in one view**. The buttons at the
bottom left switch the MRI and each stain on or off.

The place of a section in the template is approximate: one flat plane. The view says how far that plane is from the stored map of points. How good
that map is, nobody has checked. After section 40 the numbers of the two series drift apart, so a step by number can jump on the map.

The places of the MRI and the photo are approximate: software fitted them, and nobody has checked them. Each view says how far off it may
be: for the MRI about 1 mm on most slabs, up to 5 mm on some; for the photo about half a millimeter where the fit is good. So use them to
find a region, not to measure. The photo is one plane and stays the same at every depth. Some slabs seem to show another section than their
number says, and some photos fit badly. The page says that first, and shows the picture when you ask for it. Where the place is not known,
or the stain was imaged turned over, there is no picture: without either, the button **MRI** is pale, and a click says why.

The MRI was placed automatically. The number that each view gives for its own slab is the one that counts: a few are far off, such as LEC of
104 (5.1 mm) and of 72 (3.8 mm). In four slabs checked at the corrected places, half of the outline lies within 0.7 to 1.9 mm of the MRI, and
some places are off by more than 4 mm. The menu of the MRI view says so too.

**Draw on the photo:** the tools work there as in the views of stains, once the photo is there. Such a shape belongs to the photo: its points are
pixels of the upright photo, and it stays on it at every depth. The list says **on the photo**. The size is in pixels. It says
nothing about the voxels of the stains.

**Draw on the MRI:** this works in the same way. The shape lies on the plane of the slab that you see, and its points are places in the MRI, so it stays
right when the MRI is placed better later. It fills the MRI voxels that the plane passes through. These are about 0.16 mm thick, so you see the shape on
the planes of the slab close to it, and a click on it in the list goes there. The list says **MRI**, and the size is in mm². An outline whose
box holds more than 32 million MRI voxels cannot be filled: turn **Close and fill** off, or draw it in parts.

**Dashed outlines:** a shape shows in the views of the other images as a dashed line, about where it lies, and never filled. A shape on the photo is dashed on
every plane, as its depth is not known. One on the MRI or on a stain is dashed only where the plane that you see passes through it. A small
name says which shape it is and on which image it was drawn: "Cortex 2 · photo". Names without room are left out. The label at the pointer has them, too: it lists
every shape there, filled or dashed, the smallest first. A click on the line or inside chooses the shape, unless a shape of this image lies there. You change it in the view of its own image. Links and
project files hold the shape once, on its own image. Labels of a file that have no outline show on the stains only, and the view says so.

For some slabs the files put strips at wrong places. The page shows the strips at corrected places, and the MRI and
the photo follow them. With **Strips where the files put them** on, the page names each strip that is more than 0.24 mm off (two voxels of the MRI), and says how far.

The name on a view is its menu. A name in it shows only that stain, and a box adds a stain in color. **Match brightness to this
place** sets the range from the part of the image on screen, which helps at cell level. **×** takes a view away and **+ View** adds one,
four at most. The page then says **changed**, and **Back** undoes it.

The page chooses the grid that shows the images largest, and **Layout** changes it. On a small screen there is one view, and `F` goes to the
next. Double-click a view in Explore, press Enter or use its button to make it large; Escape goes back. The views move together and a small cross
shows the place of the cursor in the others. **Layout** can let each move by itself. Every view has its own scale bar.

**Display** is about the view that you click. Its name stands at the top of the panel, with the names of the other views, which can be
pressed too. In a view of stains the panel has the stains: tick the ones that this view shows, and set their range. In the view of the MRI,
the photo or another slab it has the settings of that picture, as for an [opened image](CHANNELS.md#views-side-by-side).

The choice stays when you open the next slab and when you go to Annotate. Links and project files keep it. A shape
that you draw in a view of stains shows in all of them. One that you draw on the photo or the MRI is dashed there. Models, exports and labels do not depend on the views.

### Compare stains and sections

Open the images that belong together as one stack: pick them in the list under **Open** and press **One after the other, as a stack**. Give their sections and
contrasts there, so that the page knows which images show the same section. The bar under the image then compares them, in Explore
and in Annotate. You can draw in every view.

![Four views of made-up sections: three stains of one section and a neighboring section, aligned by hand. A shape drawn on the Nissl
image is an outline in the others.](img/compare-images.jpg)

- **Next stain** (`F`) shows the next image of the same section at the same place and zoom. `Shift+F` goes back. The other stains
  are loaded ahead. When one is not ready, the image before stays until it is, for up to half a minute.
- **Views** `1` to `4` puts images side by side. Choose the image of a view in its header: any stain, any section. The header says
  what is known: same section, neighboring section, another section, another subject, or not known. The same number of two subjects
  is not one section. Without a subject in the name, a number read from names in two folders is not taken for one section either: type
  the section under **Sections and contrasts** when it is. The view with the blue frame is the active one.
  The control for the planes, `F`, the wheel and Page Up and Page Down work on it.
- The views are **linked**: they move and zoom together, by size in micrometers. A blue mark shows the place of the cursor in the
  other views. **Let go** moves a view alone, and **Link again** brings it back.
- **Images with different pixel sizes** can stand in one stack when their files give the size. Leave the pixel size empty when the page
  asks. Each view then has its own scale bar. Lengths in label files count pixels. When you
  type one size for all later, the alignment is removed, because it was made for the sizes before.
- While you draw a shape, no view shows another image. Finish the shape (Enter) or cancel it (Esc) first.
- A shape belongs to the image you draw it on. The other views show it as a dashed outline, and so do the other stains of the
  section when you flip. **Outlines of other images** turns this off.

**Align two images.** Where the files name a common space, images that you open side by side lie as the files say, and the line above the view
says "placed by its file", or "placed by its dataset" when only other files there name it. The page does not check whether that fits. Without a place or an alignment, images lie center on center, and the line
says "not aligned". Press
**Align two images**, then **By hand…**. It offers to lay the image of the active view on that of the first view (the second view's image when the
first is active).

- **Match points** comes first. The two images are not linked now, so that you can find the same place in each. Scroll, or hold Space
  and drag, to move the image under the mouse. Pinch, or Ctrl and scroll, to zoom. `Z` zooms in at the mouse and back.
- Click a place in one image, then the same place in the other. The page says what comes next. The point lands where you press, also
  when the finger drifts. Two or three pairs are enough, far apart. Three pairs also tell whether an image is mirrored.
- Drag a point to correct it. Click it and press Delete to remove it with its partner. **Undo** takes back the last step.
- **Use these points** turns the image and links both again. The page says how well the points fit. The size stays as it is unless you
  tick **Also change the size**.
- **Rough fit** lays the outline of the tissue on that of the other image. It is a start, so that both look alike before you match
  points. The view then says "roughly aligned by outline". It needs images that show the whole section.
- **Drag and turn:** drag the image, type the turn in degrees, or use the buttons. **Mirror** flips it left to right.
- **Done** keeps the alignment. **Cancel** brings back the one from before. Points that you did not use are asked about first.

An alignment turns the view, never the image: shapes keep their pixels, also when you align later. If you align image A to B, and
then B to C, A comes along. The alignment and the views are in the project file, and in the link for images from DANDI. A view
shows an image turned, mirrored, and sized, but not stretched in one direction. Outlines and the cursor of another view follow the stretch, too.
Torn sections fit in one place at a time.

## 4. Draw and label regions (Annotate)

Click **Annotate** in the top bar (or on the sample's panel). The tools are in one bar: **Select** moves the image and changes a shape,
**Freehand** and **Polygon** draw. Annotate opens with **Select**, so nothing is drawn until you choose a drawing tool. The bar then shows
the label, what the tool can do, undo and redo, and the planes. The line at the upper left of the image says what to do next. The list of
your annotations is on the right, or under the image in a tall window. **List** hides it.

![Annotate: the tools in one bar over the image, three filled shapes on one x-y plane, one of them selected with its tools in the bar, and the annotations by label on the right. The scale bar is 10 mm.](img/annotate.jpg)

**Draw a shape.** Each shape is bound to the plane you draw it on.

| Tool | How |
|---|---|
| **Select** | Drag to move the image. Click a shape to select it, then drag its points (see below). |
| **Freehand** | Drag to draw a line. End where you began to close it. |
| **Polygon** | Click the corners. Enter or a double-click ends the line, a click on the first corner closes it. Backspace removes the last corner, Esc cancels. |

**Close and fill** in the bar is off when the page opens: what you draw stays a line, or a closed outline without a fill. Switch it on, and
Freehand and Polygon close every shape and fill it with its label. **Add** (`A`) and **Cut out** (`S`) then choose whether the shape gives its area the
label or takes it away. The two keys also switch **Close and fill** on. To fill a line later, select it and press **Close and fill** in the bar. The
page closes it with a straight line and says how long that line is. **Remove fill** takes the fill away again.

To see the image under filled shapes, open **Display** and go to the line **Annotations**, below Regions. **Fill** (`Shift + H`) shows or hides the
fill of all shapes, and **Opacity** makes it lighter or stronger. This changes only what you see: no shape and no file changes. With the fill off, a
cut-out has a red outline. Labels of a file that have no outline are not shown then; the page says so. Links and projects keep the choice.

A line has no area. It is saved, loaded and exported as a line, and it is never part of the painted labels.

- A shape belongs to the plane it began on. While you draw, the wheel, the keys and the slider do not change the plane. Finish the
  shape (Enter) or cancel it (Esc) first. Ctrl and the wheel still zoom.
- The planes are at the right end of the bar. The menu chooses the plane to draw on: `xy`, `xz` or `yz`. The buttons ‹ › (or `,` and `.`) move
  one plane; with Shift, `,` and `.` move ten. The slider jumps. The marks on it are planes with annotations, in the colors of their labels. Click a mark to go there. With a finger, tap near
  a mark, and tap again for the next one if two lie close together.
- **Keys:** `V` select, `D` freehand, `P` polygon, `1` to `9` a label, `H` hides or shows the selected shape, `F` the next stain. Esc goes
  back to Select. **?** in the top bar, or the key `?`, lists them all.
- **Move the image while you draw:** hold Space and drag, or drag with the middle button. It works with every tool, also between two
  corners of a polygon. The points stay on the tissue.
- **On a tablet:** one finger draws with the chosen tool, two fingers move and zoom the image. A tap places a point of a polygon; a tap on
  the first point, a double tap, or **Finish** closes it. **Undo point** and **Cancel** are beside it. With Select, one finger moves the image, and a tap selects a shape.
  Change the plane with the slider. A pen draws; while it is in use the hand does not, and for a minute after it a finger moves the image.

**Choose the label first.** A shape gets the label that is current when you draw it. The label button in the bar shows it, and opens the labels.
Choosing a label does not start drawing.

- **Set** chooses what you label: *regions* (the default), *tissue* or *layers*.
- **Class** is the class of the label set, with a number key for each (for regions: `1` cortex, `2` white matter,
  `3` background, `4` unknown, `5` ignore). The class sets the color of the fill.
- **Find a label, or type your own** is a search box. It offers your recent labels, the class list, and terms from the ontologies chosen under
  it (UBERON for anatomy and CL for cell types, by default). Type two or more letters and pick one, or press
  Enter for the first suggestion. Esc closes the list. Anything else you type becomes a free-text label. A term is stored with its id (for
  example `UBERON:0000956`) and the ontology release, so it reloads without the network. **Use the class label** goes back
  to the class name, and so does a click on a class or its number key. **Undo** then brings your typed label back.
  To give another label to a shape that you have, select it and choose the label in its box.
- **Undo** and **Redo** step through your edits (also Ctrl+Z, and Ctrl+Y or Ctrl+Shift+Z; Cmd on a Mac). The keys work wherever you clicked last. In a text field
  they undo your typing. In the middle of a polygon, Ctrl+Z takes back the last point. Shapes of a loaded file or link stay.
- **Your name or initials** are stored with each shape and in the files you save. The page asks for them once, at the first save. You can
  leave them empty, and change them in the menu ▾ beside **Save**. They are kept for this browser tab only, and they are not checked.

While you draw, the view keeps its panels, and a point on the button in the corner of the view is a point of your shape. To see
several panels, choose **Viewer controls (Neuroglancer)** under **•••**, and press that button when no shape is begun. What just happened is said on the image, near its lower edge, with **Edit it** and **Undo** after a new shape. The first shape
takes a few seconds, because Python is loaded for it.

**Edit a shape.** With **Select**, click a shape on its own plane, or its row in the list. It shows its points. Drag a point to move it, drag the outline to add
one, and double-click a point (or choose it and press Delete) to remove it. Hold Shift and drag to move the whole shape. A drag without Shift moves the image. Esc ends the selection.
The bar shows what else you can do with the selected shape: **Fill** or **Remove fill**, **Open** (it becomes a line) or **Close**, **Simplify** (fewer points), and
**Delete point** for a point that you clicked. The box of the shape says how many points it has, and how far **Simplify** may move the outline.

**Delete a shape** with the trash at the end of its row in the list. The shape need not be selected. With a mouse, the trash shows when you point at the row, and
always on the selected shape. The key Delete works too, when no point is chosen. While the row is not on the screen, as with the list closed, the trash is in the bar.
The page says what it deleted, with **Undo**. Each edit is one undo step. The other shapes keep their names: after Cortex 1 is deleted, Cortex 2 stays
Cortex 2, and no number is given twice, also after **Undo**, a reload, or when you open the saved file again. When two people have the same number, as after you open somebody's file, the names say whose they are: Cortex 1 · Ana.

**The annotations** are in the right panel, grouped by label. The heading of a label has its color, its name, its number key and an eye.
Under it, each shape has one row: what kind it is (a wavy line, an outline or a filled area), its name, an orange dot while it is not saved,
the plane and the stain it was drawn on, an eye, and a trash.

<img src="img/regions.png" width="280" alt="The annotations, grouped by label, and the box of the selected shape with its name, label, color, plane, stain and area.">

- Point at the image to read what lies there: the region, when **Regions** is on, and then each annotation whose area holds that place, the
  smallest first. A closed outline counts without its fill, a line within a few pixels, and a cut-out says "cut out". There are at most four,
  and then how many more. Hidden annotations are not named, and nothing is while you draw or drag. On a touch screen, a tap names the region only.
- Click a heading, or press its number, to draw with that label next. The tool stays as it is. **＋** adds a label.
- Click a row to go to its shape and select it. A shape that you draw, or select in the image, marks its row.
- The eye hides a shape or shows it, and the eye of a heading does so for all shapes with that label. With Alt, only that label is shown.
- **This plane** lists only the shapes on the plane in view, and **Not saved** those that no file holds yet. **Find** searches names, labels and planes.
- The selected shape has a box under the list, with its name, label, color, plane, stain, size and who drew it. A color belongs to the
  label, so all its shapes change. Type a name if you need one, or leave it empty to have the shape named after its label. A name is free text and is saved in files and links.
- **Hide** and **Only this** are for this view only. Exports and links keep every shape.

**Comments.** Under the box of the selected shape you can write a comment, and **Reply** to one. On a tablet and in a small window the box has
two tabs for this, **Shape** and **Comments**. Ctrl+Enter, or Cmd+Enter on a Mac, sends what you typed. **Resolve** folds a thread to one line, and **Open again** opens it. Under **•••** you
can edit or delete your own comments. Undo takes back each step. Shapes loaded from a file can have comments, too.

![Annotate: an outline on YO is selected, with an open thread of three comments and a resolved one on the right. The scale bar is 10 mm.](img/comments.jpg)

- The row of a shape shows how many comments it has, in bold while a thread is open. The button with the speech bubble over the list
  leaves only the shapes with open threads.
- Your name stands on what you write. You type it under ▾ beside **Save**, and nobody checks it.
- Comments are saved in project files and label files, **not in links**. The page says so before the first file. Without names, the texts stay as written.
- After a reload the saved comments are back with their shapes. Some things are not: comments on shapes that were loaded from a file, the
  **Earlier text** of a comment that somebody else deleted, the other label sets of a project file, and all comments when the browser has no
  room. The page then says what is missing, counts that as not saved, and asks before you save. Open the saved file again to have them.
  Moving an image layer in the list does not change the image of your shapes: they stay with it, also after a reload.
  When the image cannot be read after a reload, as without a network, reload again later: shapes and comments come back with the image.
- To get the comments of a colleague onto your own shapes, use **Add only the comments of a file** under ▾ beside **Save**. Nothing else of
  the file comes in, and a comment that you already have is not added twice. The page first says how many comments
  are new, changed or deleted, and who wrote them. A text that the file changes stays under the comment as **Earlier text**, until you
  **Remove** it. When you delete your own comment, its texts are gone for good, also from the copy of a colleague as soon as they take in your
  update. **Comment deleted**, with your name and the time, stays. Names are not checked: somebody who uses your name can delete your text in every
  copy that takes their file in. The page asks before, and Undo takes it back. If a shape would get more than 200 comments, nothing is added. It works for shapes that came from the same file.

The plane numbers in the list, in the messages and under the image are the same: planes of the image. Outlines have the color of
their class until you give the label another one.

**Zoom in before the first shape.** The first shape decides from the zoom how fine the labels are, also from plane to plane. Zoomed
out, each shape fills many planes of the image, and shapes on planes nearby lie on top of each other. The page warns you on the image
when a shape would fill eight planes or more, and **Zoom in** goes to a zoom at which it fills fewer. If you already drew shapes that
are too thick, undo them all and zoom in, or save your work and use **Clear all shapes** under **•••**. The box shows the planes that a thick shape fills,
such as "plane 1129 (fills 1120 to 1151)". It shows on all of them. In a link or a file, the plane that it was drawn on is not known, so the row names
the planes that it fills: "z 1120–1151".

**On the image.** At the lower left are the stains, **Display** (colors, brightness and even illumination, the same in every mode) and **Views** (the
stains side by side). At the lower right are the place under the pointer (click to copy it), a scale bar, − and + to zoom, and
**Fit**, which shows the whole slab.

**Let a model find shapes (experimental).** Press **Run** in the bar (`R`). The column on the right then shows a second tab with the settings.

1. Choose the model, the image it reads, and how many planes. Only what the model can use is offered. These steps are for the tissue outline; for nuclei and other results that are layers see [section 9](#9-models-and-python).
2. Choose the label for what it finds, and leave out small pieces if you like. **Run** works on the part of the slab that you see, on this plane.
   You can go on drawing meanwhile. **Stop** ends it.
3. What it finds is shown with dashed lines. It is only a proposal. **Keep** makes an annotation of it, **Remove** drops it. **Keep all** and
   **Remove all** do so for all of them, and Undo takes a **Keep** back.

A run never changes the shapes that are there. A kept shape is an outline without a fill, and the file says which model found it. Holes are not in
the outline, and the page says how many there were. Running the same model again replaces its proposals that are still open in that place.
You can correct a kept shape like one that you drew, also after you saved and opened it. Its history says which model drafted it, who kept it
and who changed it.
Proposals are not saved: keep the good ones before you close the page. No result has been checked by people, so look at every shape.

**Find shapes with Python.** In the **Run** tab, choose **Python: tissue, an example** or **Python: your code**. **Read code** or **Open code** pulls out a
drawer beside the image. Python runs in this page of your browser: it can read and change what the page can, such as your shapes. It loads the first time, and it cannot be
stopped while it computes. For a loop without an end, close the tab and open the page again: it offers what you had not saved.

```python
# setting: smooth 300, 0 to 2000 um
v = await ng.read(depth=1)                       # the image under the view (section 9)
await ng.progress(0.2, "Smoothing")              # how far it is, from 0 to 1
g = ng.util.gaussian(v.data, ng.util.sigma_vox(v, smooth))
await ng.segmentation(g > 5, view=v)             # what is True here is outlined and proposed
```

- A line `# setting: name value, least to most unit` makes a box in the tab. The code reads it as a number with that name.
- Each connected piece becomes one proposed shape with the label that you chose. Points from `ng.annotations` are shown only when the **Result** is layers (section 9).
- While it runs, the tab shows the time, the step (loading Python, reading the image, computing, making outlines) and what `ng.progress` says. The
  page can draw only while the code waits, so put `await ng.progress(...)` in long loops.
- Until it ends, the shapes, the tools, the planes, other images, the code and **Save** wait. You can still move and zoom the image and use **Display**.
- What the code prints, and any error, is under **Output**.
- **Change this code** copies the example to your code, which this browser keeps. A project file holds it if you tick that box when you save.
- A kept shape names the code by its fingerprint (SHA-256), its settings and the image. A project file also holds that code, once, unless you leave
  Python code out. The file of **Export** and a link do not hold it.
- Code from a link or a file never runs by itself: you read it first ([PYTHON-REVIEW.md](PYTHON-REVIEW.md)).

**•••** in the top bar holds what you need less often: the results of software in the view with a box for each (`M` hides and shows them),
**Hide results of software (blind)** for labeling a gold set, how new shapes are smoothed and simplified, **Clear all shapes**, **Viewer controls (Neuroglancer)** and **About**. Esc or a press elsewhere closes a menu.
If the view has lines that were drawn with Neuroglancer's own tool, **Fill lines drawn in Neuroglancer** is there, too: it makes filled shapes of them.

**In a small window,** such as a phone, there is no room to draw. Annotate then shows a short message. A larger window, or a turned
device, brings it back with your shapes and with a shape you had begun. Explore works at every size.

## 5. Save and reload a project

A project file holds the whole session: the view, the channels, the model runs behind any result layers, every shape with
its label and color, the painted labels, and who saved it when.

A shape is in the list as soon as you draw it, and is then filled. The first one takes some seconds, because Python is loaded for it.
A project file, exported labels and a copied link wait until the last shape is filled, and the page says so.

1. Click ▾ beside **Save** in the top bar. (**Save** itself saves at once with the options last chosen. The number of
   changes that are not saved stands beside it. Ctrl+S, or Cmd+S on a Mac, saves too.)
2. Choose what goes in: the Python code of result layers (on by default), the code in the Python editor (off), and names
   (on). Then click **Save project**. The browser downloads `allineate-project-<date>-<time>.allineate.zip`, and the panel
   lists what the file holds.

   <img src="img/project.png" width="380" alt="The project panel after saving: the options, Save project, Load project,
   and the summary of the saved file (the view, painted labels and three shapes, names).">

3. To reload it, click ▾ beside **Save** and use **Load project**, or drop the file on the page. The app asks before it replaces
   the current view, and lists any work there that is not saved. The view comes back, result layers are computed again,
   and the shapes come back with their labels.

**Unsaved work.** Shapes and painted labels count as saved once they are in a project file or a label export.
Annotations drawn with Neuroglancer's own tools count once they are in a project file, and review decisions once they are
exported. Before anything drops unsaved work (opening another sample or stain, a new review queue),
the page lists what would be lost and asks. **Stay** (or Esc) keeps the current view, and **Go on without it** drops the
work. Closing or reloading the tab makes the browser ask too.

**The same image again.** Saved shapes and comments come back when you go to another image and return, or open the same image again. If you
reloaded the page in between, it may not have them any more. Then it says what the saved file has that is not here, also after more reloads,
and asks before you save without it. **Load project** opens your saved file.

**After a reload.** While you draw, this browser keeps your unsaved shapes, edits and comments for each image. If the page reloads, or a
tablet drops it, they come back and a line says "Your unsaved work from 14:32 is back", with **Discard**. If you open the image
in another way, for example from a link, Annotate asks: **Bring it back**, **Not now** or **Delete it**. Nothing you have open is
replaced before you say yes.

- This is no backup. It stays in this one browser until you save, discard or delete the work. On a shared computer, the next
  person can see it.
- Not kept: a polygon that is not finished, a comment that was not sent, annotations drawn with Neuroglancer's own tools, and corrected image facts.
- Undo starts new after the work is brought back.
- The shapes of a layer that you had hidden come back too, also with a link. If the image shows more shapes than the list has, Save says how many
  and asks first.
- If the image takes long, the page says after ten seconds that your unsaved work waits for it. **Save project** waits for that work, too, and asks before
  it makes a file without it.
- **Reload frame** in the browser's menu loads only the image view again. Saved and unsaved shapes and comments stay, also those of a file.
- Each tab brings back its own work first. If another tab left work on the same image, Annotate then asks about that. Bringing it back
  replaces what you see, and your own work stays in the browser for next time.
- **Delete it** takes the work away from every other tab at once. If its own tab was only still loading, that tab can have it back for 10
  minutes. After that any open page of the app removes it from the browser. If none is open, it goes with your next visit. The page says so for
  some seconds, with **Delete for good now**, which removes it at once.
- If the last change before the reload may be missing, the page says so. Check the shapes before you save.
- If you change something before your work is back, what you do now counts, and Annotate asks about the older work.
- If the browser has no room, the page says so, also before it brings back other work. Save the project then.

**Large projects.** A project with tens of thousands of notes opens like any other. After a reload it comes back as long as the browser has
room for it in the tab, about 5 MB. If not, the page says so: open the project file again.

Shapes loaded from a project or a label file can be edited like your own. Each keeps who drew it, and the file records who
edited it, when and how. The box of such a shape in the right panel says it in one line, such as "Drafted by a model, edited
by two people.", and lists the edits under it, oldest first. When you delete such a shape, its comments go, and the file keeps
who drew it and who deleted it. In a merged file, a shape that two people had in their files is there with the outline of
each, and both share one thread; each keeps its own history. Its box says "Also in the labels of Ben", and whether his
outline is another. When a shape's outline or fill must stay as it is, its box says why: for example a
shape with holes or more than one piece, or labels where another tool painted over the shapes.
A reload does not bring back what came from a file: its shapes, its other labels and their comments. Their outlines are not drawn then.
The page says what the saved file has that is not here, counts it as not saved, and asks before you save. Open the file again to have them.
Your own shapes come back with the reload, and Save waits until they are back. With more than 20, they wait for your approval in the bar
above, and Save asks first. The page says which ones the reload could not bring back, for example over the limit of 500.
[PROJECT-FILE.md](PROJECT-FILE.md) gives the details: what is saved, the limits on files from others, and how to read a
project file in Python.

## 6. Export the labels

**Export labels (JSON)** (in the menu ▾ beside **Save**, with **Label file, for other programs**) first lists what the file records and how many
shapes are not filled, with an option to omit your current name. Then it downloads `labels-trace-<date>-<time>.json` in the
[label schema](../labels/SCHEMA.md). It holds:

- every shape as a vector annotation on its plane, with vertices in micrometers, its kind, its label (text, and for a term
  the CURIE, IRI and ontology release), its class, author and time, and the comments on it;
- the painted labels of each label set;
- a provenance record and a reference to the volume.

With shapes on the photo or the MRI, too, you get a ZIP with a label file for each: `labels-trace.json` for the stains, `labels-trace-photo.json` for the
photo and `labels-trace-mri.json` for the MRI. **Load labels** reads each of them. Those of the photo and the MRI need that picture beside the image.

**Load labels** (in the same place) opens such a file again for the same volume. The evaluation code in `src/allineate/` reads
the same format. A label file made before outlines could have holes (label format older than 1.4.0) is not opened: the page
says so on the image, in every mode, and does not change the file. A file that cannot be opened leaves the view as it was.

A file that was merged from the labels of several people (`allineate.merge`) shows the accepted labels filled, or the merged ones when
nobody has accepted them yet. What each person drew is there as outlines. The box of a shape says from whose labels it is, and **Find**
finds a person's shapes by that name. In Explore, a click on a layer such as `trace: regions__alice` shows that person's labels
filled. Saving keeps everything.

- What you draw goes to your own labels in the file, under the name you gave. It never counts as accepted. When you give no name,
  the list says "after the merge" instead.
- When the people drew at different zoom levels, the file has the finest of them. Shapes from a coarser one keep their outline: the
  box of the shape says so. To change one, change it in that person's own file and merge again.
- The page opens up to 256 MB of labels, counted as they are in memory. The labels of each person add to it, so a merged file gets
  there sooner than the files it was made from. If it is refused, merge fewer people into one file.

## 7. Compare samples and results

The row above the image has the views, in Explore and in Annotate. The menu on the name of each view changes what it shows. For the
stains of a slab see [Stains of a slab side by side](#stains-of-a-slab-side-by-side), for a stack of images see
[Compare stains and sections](#compare-stains-and-sections).

- **Samples**: this sample and the next one of the list. They move and zoom together. `J` goes to the next sample, and the view beside it
  follows. **+ View** also adds the sample before, and **Show beside the sample on screen**, in the details of a sample, adds any other.
- **Results**: your labels and what each model or Python run found, each over the same image. It is there when there is a result.
  A result that comes later gets its own view. In Annotate, every view shows your labels, so you see what you draw. One strip alone has it too.
  Under **Over it** in the menu of a view you choose which labels and results are drawn in that view.

![The set Samples: slab 99 above and the next slab below, turned to the same place.](img/compare.jpg)

Slabs of MITU01 are turned and moved to the same place by their fit to the MRI. This is approximate, and nobody has checked it. Where the
place is not known, the two lie middle on middle, and the view says so. In depth, the planes on which the two open lie on each other. Shape and
size stay as they are in the file. You can draw on the sample that is open, not on the ones beside it. Labels, models and exports belong to
the open sample only.

## 8. Review

### Judge labeled structures

Somebody named and outlined structures in images, and asks you: is the name right, and is the outline right? You get a link or a
file. Open the link, or open the file under **Review**, **Open a review set**. You can also drop it on the page. To see how it
works, press **Try the example**: four structures in the hippocampus, two of them wrong on purpose.

![A structure in the full image, the list on the left, and the two questions on the right.](img/review-structures.jpg)

1. Read the first screen, type your name, and press **Start**. With a link to a review the page shows the review alone; **allineate** at the top left shows the rest.
2. **Look.** The page goes to the structure. Drag to move, turn the wheel to go through the planes, and hold Ctrl while you turn it
   to zoom, down to single cells. Under the image are the stains (`F` for the next one, `Shift+F` for the one before), **Whole image** (`Z`), **Structure**
   (`B`, back to it) and the other cuts. When a structure is outlined on several planes, Page Up and Page Down go through them. `Space` hides the outlines. Hold the pointer on an outline to see its name. The answers open when the picture is sharp enough to judge the structure. After half a minute with a
   coarse picture they open too, and the page says so. Without a picture you can only try again or skip. The words at the edges say which way is which in the brain,
   and the line at the top how far the slab lies behind the front. These directions, and the note that a picture is a mirror image, come from our own fit
   to the MRI; an anatomist has not confirmed them yet. On a tablet, two fingers move and zoom, one finger goes through the planes.
3. **Answer.** `R` says that name and outline are right and goes on. Or answer each question: `Y`, `W` (something else), `N`
   (not there) or `T` (can't tell) for the name, and `G` (good), `O` (off) or `L` (can't tell) for the outline. `U` says that you can't
   tell both, and goes on. For a group, such as the cells of a small area, `M` and `H` say "some of them".
4. **Something else?** Type the right name. The page offers terms of HOMBA and UBERON, and also takes your own words. A name that you typed and did not pick from the list counts as you typed it.
   A comment is
   always possible, and the line above it names the structure it is about. If you click it just after the page went on, the page goes back
   to the structure that you answered. `Esc` leaves the comment, and the keys count again.
5. `Enter` goes to the next structure without an answer. The list on the left goes to any of them.
6. At the end press **Save my answers**, and send the file to the person who asked you. The page sends nothing.

An outline is right when it follows the border on this plane, give or take the width of the line. Straight ends at the edge of the drawn
area do not count.

Your answers stay in this browser, also when the set is open in two windows: each shows what you answer in the other. `Ctrl+S` saves the file at any time. You can close the page and go on later, on the same computer. To go on elsewhere, save the file
there and use **More**, **Load answers from a file**. For each structure the later judgment and the later comment count; a judgment that was replaced stays in the file.
The page asks before it mixes in the answers of another person. After both answers for a structure you can open **The maker's notes**. When you
then change your answer, the file keeps the first one too.

The files are described in [REVIEW-SET.md](../review/REVIEW-SET.md).

### Decide on a queue of views

**Review** also steps through a queue of views and records a decision for each.

![Review: a queue of 20 random views on the left, the view in the middle, the decision panel on the right.](img/review.jpg)

1. Make a queue: **New queue: 20 random views** (on the open plane), **Add this view**, or **Load a queue (JSON)**.
2. For each item, decide **Accept** (`A`), **Reject** (`R`) or **Unsure** (`U`). Add reasons (missed regions, false
   positives, boundary off, artifact, wrong scale) and a note if you like. `J` and `K` move to the next and previous items.
3. **Back to the item's view** undoes your panning. **Fix in Annotate** opens the item in Annotate, and **Back to Review**
   returns to it.
4. **Export JSON** or **Export CSV** saves the decisions, with the slab and its strips. They are kept in the page only:
   project files do not hold them yet. Fill in **Reviewer** with your name; it is not checked.

A queue belongs to its slab. Opening another slab ends it (the page asks first if the decisions are not exported), and
going back to the same slab keeps it. A queue file that does not say which slab it is for opens on the current slab, with
a note to check that it is the right one.

## 9. Models and Python

Models and Python run in Annotate: press **Run** in the bar (`R`), see [section 4](#4-draw-and-label-regions-annotate).

**Models.** They are experimental: no model has passed every acceptance gate yet, and no result has been checked against human labels.
There are drafts for tissue (all stains) and for nuclei (YO and NN), and none for vessels or cortical regions at the moment. A result may
change with brightness or zoom, or find things on an empty image. When the view needs more tiles than one run may use, only the middle is
run, and the page says so. Zoom in, or move, and run again. [docs/models/STATUS.md](../models/STATUS.md) lists every model with its gate
results and its card.

- The tissue model proposes **shapes**, which you keep or remove.
- **Nuclei: synthetic-data 2-D detector** finds many small objects, plane by plane. They come as **one annotation**, such as "Nuclei: 1,234", with the
  model and the area that it looked at. **Keep** puts it into the list, where you hide, show, or delete it as a whole, and Save keeps it with the record of the model.
  Until then it is a layer over the image, and it is not saved. Single nuclei cannot be corrected yet. A link does not carry kept nuclei: save the project and send the file.
  When there are too many for one annotation, the page says so, and the result stays a layer: zoom in, and run again. Zoom in until you see
  single cells. In the cortex it marks most of the bright cells, with marks smaller than the cells. Where there are few cells, it marks noise. A new run takes the place of the one before.
- **Results over the image**, at the end of the **Run** tab, lists the layers of models and of Python, also those that came with a link or a file.
  **Run again** computes one again, with the settings that it was made with. **Remove** takes it off the image. Show, hide, and opacity are in **Display**.

**Python.** It runs in your browser with [Pyodide](https://pyodide.org). In the **Run** tab choose **Python: your code**, open the drawer with
**Open code**, and take one of the **Examples** or write your own. **Result** says what comes out: shapes that you can keep, or layers over the
image. The examples come as layers. One of them, "Tissue, inner region and depth from level sets", shows the regions and bands of depth. The first run
loads Python and takes longer. Your code is kept in this browser.

```python
v = await ng.read(depth=5)          # the image under the view: v.data is log(intensity + 1), a numpy array (z, y, x)
print(v)                            # shape, pyramid level, voxel size in um
mask = (v.data > 6.0).astype("uint32")
await ng.segmentation(mask, view=v, name="bright")   # with layers as the result: adds "py: bright"
```

Voxels with no data are NaN in `v.data`, and `v.valid` marks the others. The helpers in `ng.util` skip them. The examples
and `packages/app/site/py/ng_prelude.py` show the rest of the `ng` module.

## 10. Share a link

**Copy link** copies a link to the clipboard. It holds the mode, the data and channel choices, the full Neuroglancer view
and your shapes. Whoever opens it gets the same view in the same mode. The button then says **Link copied** for
a few seconds. When the browser refuses to copy, the page shows the link, so that you can try again or copy it yourself.

- When the view has Python layers, the page first says what the link would carry and offers a copy without them.
  [SHARING.md](SHARING.md) lists what a link and an exported label file contain.
- Result layers are computed again in their browser from the parameters stored in the link. The page asks before it computes
  more than three of them or downloads model weights.
- The link is checked before it loads. Parts that are not allowed are left out. Layers with data from another site or a custom
  shader wait: a banner names them, and **Review** lists them so that you can allow the ones you want
  ([SHARING.md](SHARING.md#when-you-open-a-link)).
- **Code in a link never runs without approval.** A banner says that the view carries Python, and **Review** shows the code
  in full with the data it reads. Approved code can read the page and reach the network, so approve only code you trust.
  [PYTHON-REVIEW.md](PYTHON-REVIEW.md) explains the panel.
- A link that names a model that has since left the menu (a retired one) still opens, and says so. The model does not run by itself.

A link with shapes runs to thousands of characters, and some chat tools cut long links. Send a project file instead.

## 11. Credits (About)

**About** in the top bar, or **About and credits** on the front page, shows the credits in five categories:

- **About**: what allineate is, how to cite it, its source code and the version of the site, the people and the funding.
- **Data**: the datasets with their licenses and citations, and the ontologies.
- **Models and papers**: the models with their cards, and the publications.
- **Software**: the software in the page and for training and evaluation, the design references, and the license texts.
- **AI use**: how AI was used, and how the work was checked.

A long entry shows its name, what it is for and its license; click it for the rest. **Search all** looks in every category,
and each category says how many entries match. The arrow keys go from one category to the next, Tab goes on into the text,
and Esc empties the search, then closes About. Each category has its own address, so you can link to it, for example
`?about=data`; the browser's Back button closes About.

<img src="img/about.png" width="480" alt="The About panel.">

To cite allineate, use [`CITATION.cff`](../../CITATION.cff).

## 12. Not built yet

| Feature | Issue |
|---|---|
| A voxel brush, an eraser, a fill tool and points (the shape tools exist) | [#21](https://github.com/sensein/allineate/issues/21) |
| Annotate settings, hidden regions and review decisions in the project file | [#253](https://github.com/sensein/allineate/issues/253) |
| Two annotators' labels side by side, and a map of where two results differ | [#25](https://github.com/sensein/allineate/issues/25), [#16](https://github.com/sensein/allineate/issues/16) |
| Correcting and adding outlines in a review, label images, HiP-CT and MRI in a review | [#288](https://github.com/sensein/allineate/issues/288) |
| Figures from Python | [#19](https://github.com/sensein/allineate/issues/19) |
| Working together: rooms, presence, merging several people's labels | [#24](https://github.com/sensein/allineate/issues/24), [#25](https://github.com/sensein/allineate/issues/25) |
| Stepping all views to the next section, copying a shape to another stain, automatic alignment, brightness per stain | [#280](https://github.com/sensein/allineate/issues/280) |
| OME-Zarr, NIfTI, models and Python for images opened from elsewhere | [#269](https://github.com/sensein/allineate/issues/269) |
| Models validated against human labels | [#16](https://github.com/sensein/allineate/issues/16) |

## 13. When something goes wrong

- **Read the status first.** Click the arrow next to it for the running tasks and the log.
- **The list of samples does not load:** the DANDI API may be down. The app falls back to its stored list and says so.
- **No image, or bright bands where strips overlap:** the service worker is not running. Allow it, or leave private
  browsing.
- **"Some parts of the image could not be read":** the server did not send them, also after a few tries. Their place is
  black, or blurred where a coarser version is there. **Try again** asks for them once more. The image can be blurred for
  a moment, because all parts at this zoom are read again. The message goes when the parts have come or are out of view.
- **A stroke does nothing:** check that a drawing tool is chosen (not **Select**) and that you draw on an x-y, x-z or y-z
  panel. The status line says why a shape was refused.
- **Python does not start:** the output in the drawer of **Run** says why (see [Models and Python](#9-models-and-python)).
- **Report a problem** as an issue on [GitHub](https://github.com/sensein/allineate/issues). Include the link from
  **Copy link**, your browser and its version, and the log from the status.

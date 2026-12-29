# Viewing settings and channels

Many samples in [DANDI:000108](https://dandiarchive.org/dandiset/000108) were imaged with two or three stains in one
acquisition: for example nuclei (YO) and neurons (NeuN, `NN`) of the same slab. These stains share one voxel grid, so the
viewer can show them on top of each other, each in its own color. This page describes the **Display** panel, which does
this (issue #18), and has the viewing settings of every other image too (#374). For the rest of the page, see the [README](../../README.md) and the modes design
([`docs/design/UI-MODES.md`](../design/UI-MODES.md)).

The screenshots were taken on 2026-12-16 from branch `issue-18-multichannel` by `tests/browser/channels_test.mjs`, in headless
Chromium with software WebGPU (SwiftShader), a 1440 x 900 window and a device scale factor of 2. The data are subject MITU01, sample 90, stains YO and NN, streamed from DANDI; the view is
zoomed into cortex, with **auto** pressed on both channels. Pictures of the panel from before 26 December 2026 show an earlier layout of it.

![YO (green) and NN (magenta) of one slab in cortex, blended additively, with the panel](img/channels-composite.jpg)

## Contents

- [Where the panel is](#where-the-panel-is)
- [Open a multi-channel view](#open-a-multi-channel-view)
- [The Display panel](#the-display-panel)
- [Views side by side](#views-side-by-side)
- [Colors](#colors)
- [Show, Only and blending](#show-only-and-blending)
- [Auto](#auto)
- [Opened images](#opened-images)
- [The background](#the-background)
- [Model results](#model-results)
- [Models and Python use the first channel](#models-and-python-use-the-first-channel)
- [Links](#links)
- [Saved state](#saved-state)
- [Design: one layer per channel](#design-one-layer-per-channel)
- [Not built yet](#not-built-yet)

## Where the panel is

The panel is called **Display**. Its button, with the sliders icon, is at the lower left of the image in Explore, Annotate and Review,
for every image. The key **C** opens and closes it too. It opens over the lower left of the image and stays open until you close it.
The panel never moves by itself. **More** makes it longer below its title, and a long panel scrolls. Drag it by its title to another
place, with the mouse or a finger. It stays there, in every mode and at your next visit. The small arrow in the title folds the panel down
to the title and opens it again. The title is always below the top bar and inside the window. Until you move it, it leaves the **Display** button free.
**Shift+C** presses **Auto**.

At the top of the panel is **Even illumination**, for images that have a correction. The key **I** switches it.
For a slab, **More** has **Strips where the files put them**, to check the original data. Even illumination and the regions are off meanwhile.

When Explore opens a sample, its other stains are already in the view, hidden: tick one to show it. Opening the sample again keeps
one layer per stain. The other screenshots on this page show the settings in an earlier layout.

## Open a multi-channel view

Pick a subject, sample and stain as usual (in Explore), then open **Display**. The panel
has a line for each stain imaged in the same acquisition (same subject, sample and session). Tick a stain to show it. When a
second one comes, each gets a color, and they add up. A stain that you added comes out again when you untick it. The first line is the main stain, the one you opened. 165 of
the 234 acquisitions in the dataset have more than one stain.

A deep link can ask for the extra stains with `channels=` (comma-separated stain names):

```
index.html?sub=MITU01&stain=YO&sample=98&channels=NN
```

The extra stains stay when you change the sample: the panel adds the ones the new acquisition has.

Only stains of one acquisition can be channels of one view. Each stain is its own slab of strips; the slab of one stain can
start at another strip than the slab of the other (a strip that was re-imaged, or one missing), so the viewer places each
channel on the first channel's grid by its OME-Zarr translation. A stain with another voxel size is refused with a message
in the panel's status line (this does not happen in the dataset: stains of one acquisition were checked to share one grid).

Each stain is shown where the archive states that it is. For some acquisitions these positions differ between stains, by up to
several millimeters or more, and the stains do not line up (for example MITU01 25 and 23). The page then says by how much
while both are shown; it moves nothing (#251).

In strip mode, each channel is the same strip (chunk) of its stain.

## The Display panel

The panel is the same for a slab, a color slide, an MRI, an X-ray volume and separate channels.

![Slab 98 with the panel as it was, and as it is](img/channels-brightness.jpg)

| Control | What it does |
| --- | --- |
| check box | shows or hides a channel |
| color swatch | the color of a gray image or a channel: gray, fire or any color ([Colors](#colors)) |
| **Only** | shows this channel alone; click again for what was there, or for all of them. With several channels |
| **Black point / White point** | what is shown as black and as white. The percent is the place on the slider, from the lowest to the highest value; the stored value stands beside it |
| **Gamma** | darkens or brightens the middle tones |
| **Saturation, Gray, Invert** | color images only. **Gray** shows red, green, blue or luminance alone: in dark field one color can show a tracer best. **Invert** needs **Gray** |
| **Auto** | sets black point, white point and gamma from the tissue in view ([Auto](#auto)) |
| **Reset** | this channel as the image opened: color, range, gamma and all else, and shown |
| **Distinct colors, Original** | the colors of all channels ([Colors](#colors)) |

**More** holds the rest. It stays open once you have opened it.

| Control | What it does |
| --- | --- |
| **Brightness, Contrast** | lighten or darken all of it; more or less difference around the middle |
| **Opacity** | how much this stain counts, where several lie over each other |
| **Add the channels up** | on: the colors of the stains add up; off: each stain is drawn over the ones before it |
| **Results of models** | a line for each: shown or not, and how strong ([below](#model-results)) |
| **Background** | [the color around the image](#the-background) |

A number can also be typed in. Click the name of a channel to set that channel. A control that has nothing to do for an image is not there.

The stained slabs have a slider that counts the logarithm of the stored value, since most of their signal is dark: 36.1% is a stored value
of 54, 81.2% is 8,102.

Changes go to the open Neuroglancer layers directly: the image is not loaded again, and the view does not move. Adding or removing
a stain rebuilds the layer list, which loads the image again.

Each channel is a Neuroglancer image layer named after its stain (`YO slab (10 strips, stitched)`, `NN slab ...`). The settings
are the shader controls of that layer, so Neuroglancer's own layer panel shows the same ones, and what is changed there shows up here within
a second.

## Views side by side

When [views of a slab stand side by side](GUIDE.md#stains-of-a-slab-side-by-side), the panel is about one of them: the one that you click,
or whose name you press at the top of the panel.

![Slab 33: the panel on the MRI and on the photo, before and after a change](img/channels-mri-photo.jpg)

- **The MRI and another slab** have black and white point, gamma, color, **Auto** and **Reset**, and brightness and contrast under **More**.
  **The photo** has saturation and gray too, as a color slide. Each setting changes this picture and no other.
- **The stains**: the check boxes and **Only** say which stains this view shows; one stays at least. A range that you set holds for the
  stain in every view. Until you set one, a view that combines stains uses a range that the page measured for it.
- **A stain has the same color in every view**, alone or beside others, and its name on the view has it too. A stain that no one gave a
  color is gray alone, and has a color beside others. If you then look at it alone, it keeps that color.
- **Reset** is how the picture opened.
- The settings of the MRI, the photo and other slabs stay when you open the next slab, choose other views or go to **Channels**. Links and
  project files keep them. Each other slab has its own settings.

The MRI is brighter toward its edge, because of how it was recorded. The panel sets one range for the whole picture and does not
correct that.

## Colors

A color never shows or hides anything: the check boxes and **Only** do that.

**One channel.** Press the color in its line. The choice opens below it, and the sliders stay in view. It is the same for every stain, every
channel, an MRI and an X-ray volume:

| Choice | What it does |
| --- | --- |
| **Gray** | gray, also beside others |
| **Fire** | from black over red and yellow to white |
| the colors, and the last box with a dropper | any color. Point at a color to read its name. A check mark is on the one in use |

Fire is hard to read when several channels are added up; the panel says so then.

**All channels.** **Distinct colors** gives the channels that are shown colors that can be told apart, also with red-green color
blindness, and adds them up. With tritanopia, which is rare, teal and sky blue look much alike. The ranges stay. It needs two or more that are shown.

![Slab 33 beside its MRI and its photo: as it opens, one stain as fire, and with distinct colors; then one stain alone, before and now](img/channels-colors.jpg)

A stain that no one gave a color is gray alone. Beside others it gets one: pink, green and blue for the first three stains of the
dataset. It is the same one in **Channels** and in views side by side, and the stain keeps it when it is alone again.

### The range beside others

A stain that opens alone has a wide range, from 54 to 8,102. Several stains in this range would add up to nearly white. So where several
are shown, in **Channels** as in views side by side, each one gets the range that the page measured for it, from the whole plane that you
opened. It stays when you go to another plane, and when the stain is alone again. A range that you set stays as you set it. The home page,
links and project files keep the ranges that they carry.

![Slabs 33, 88 and 30 in Channels with three stains, before and now](img/channels-three-stains.jpg)

Slab 88 has hardly any signal on this plane. The measured range is then very narrow and shows the noise of the camera and the edges of the
strips. For YO there was too little to measure, so it keeps the wide range.

### Back to the start

**Original** takes back the colors of all channels and **Add the channels up**. What you showed or hid stays, and so does a range, gamma
or opacity that you set by hand; the panel says so for range and gamma. A range that the page measured goes back with the colors. **Reset** takes those back too, for one channel. It works in the
same way however the slab was opened: in gray, as a scene of the home page in colors of its own, or with stains that you added. The
button is marked while the original colors are on screen. A link to a view with changed colors holds the start too, so **Original** also
works for the person who opens it, and after a reload. For a link made before 27 December 2026, the start is what the link shows.

## Show, Only and blending

The check box hides a channel. **Only** shows one channel alone; the others keep their own check boxes, which come back when you
click **Only** again. Ticking another channel ends it too.

With views side by side, the check boxes and **Only** are about the view that you clicked ([above](#views-side-by-side)).

With **Add the channels up** (the default) Neuroglancer adds the channels' colors: where one stain is green and
another one is magenta, a place that is bright in both is white. With it off, each channel is drawn over the ones before it with its opacity, as
Neuroglancer does for any stack of image layers.

## Auto

**Auto** sets black point, white point and gamma so that the tissue in view uses the range from black to white as evenly as possible. It is
the same rule for every image, and it knows nothing about the dataset or the stain. **Reset** goes back to the stored values.

**When an image opens**, Auto runs once on the whole plane, about a second after the image is there. After that it runs only when you press it:
moving, zooming, and another plane change nothing.

- It never changes what somebody set: a link, a project file, or your own settings. A new link holds what is on your screen.
- When it is not ready 10 seconds after the image is there, for example with a slow connection, the image stays as it opened, and the panel says
  so. Press **Auto** to set it.
- **Several slabs side by side** open without Auto, all with the same range, so that you can compare how bright they are. A stain that Auto set
  before goes back to that range, and gets its own again when its slab is alone.
- Stains or channels that are shown together keep the ranges they open with. Side by side, each picture that stands alone in its view gets it.
- **Images that lie on each other** each get their own, since bright field and dark field have very different ranges.
- **A stack** has one range for each contrast, from the first plane of that contrast on screen. The next section of the same contrast is shown with
  it, so that you can compare how bright they are. Press **Auto** at a plane to set the range of its contrast from that plane.
- A stain that you show alone later, or the other contrast of a stack, gets it when it first comes on screen.
- **Auto for every image** in **Display** switches it on and off, and the browser remembers it. Switched on, it counts at once for what is open, and
  for every image after it. What you set yourself stays, and the panel says so. Switched off, nothing on the screen changes: it counts from the
  next image on.

- **It is about what is in view.** After zooming, press it again: the result is another one. Zoom into the region you care about first.
- **The empty part does not count** where it is clearly apart from the tissue. The line below the buttons says "Set from the tissue in view". Where
  the two are not clearly apart, all that is in view counts, so that faint tissue is not lost, and the line says that.
- **At most 3% of the pixels** become quite black or quite white, together.
- **No tissue in view**: nothing changes, and the line says so.
- **A whole plane with much around the sample**, such as the packing of a HiP-CT scan, is a weak case. Zoom into the tissue and press **Auto**.
- **Several stains together**: each one gets [its range beside others](#the-range-beside-others). With the range that suits it alone, the sum
  would be white. For one stain press **Only**, then **Auto**.

In a gray image, how even the grays are is one number: the range is cut into 16 equal steps, and the number is 1 when each step holds the same share of the
pixels and 1/16 when all are in one step. **Auto** tries black and white points and gamma from 0.4 to 3 and keeps those with the largest number. It
reads at most 512 x 512 pixels of what is in view, and the whole plane, coarser, to find where the tissue begins (`packages/core/src/autolook.ts`).
In a stitched view it reads the stitched slab of that stain at the place in view; counts under 10 are outside the data.

## Color mapping

In a color image (a photo, Nissl, bright or dark field) black point, white point, gamma, brightness and contrast change how light a pixel is, and
its hue stays. Lightness is that of OKLab, a color space made for how people see. **Auto** has a gentler rule for color than for gray images, so that
the colors stay calm:

- **On glass** (Nissl, bright field) the glass becomes white, and the lightness of the tissue is stretched 2.9 times. Tissue that is far from the
  glass already is stretched less, and a very faint stain up to 6 times. Its darkest
  parts are not drawn black. The glass may have a tint, or be gray from a dim lamp.
- **On a dark ground** (dark field) the tissue is lifted until it is clear of the ground. Bright fibers keep their color.
- **The photo** of a slab beside the stains stays as stored, and the panel says so. So does another light image without glass. A photo that
  was opened with **Open**, whose white matter is nearly gray, can be taken for a slide: press **Reset**.
- **Colors** get stronger with the root of the stretch, and with the lightness where a pixel gets brighter. A color that the screen cannot show gets
  weaker, and its hue does not change.

The rule reads only the colors of the image: no name of a file, a stain, or a dataset. Its strength comes from the view of the dark-field section on
the front page, and it was checked on slides of other labs. The formulas are in `packages/core/src/lightness.ts` and `color.ts`. Black
and white point are percent of lightness, so no stored value stands beside them. An image file can name the color space of its colors, but
OME-Zarr has no place for that: colors count as sRGB, the usual one of screens.

## Opened images

An image from another dataset or from your computer has the same controls whatever it is.

- **How an image opens**: a color image as stored, a gray one with nearly all of its values between black and white. Then [**Auto**](#auto) sets it from the tissue. **Reset** shows it as before Auto.
- [**Auto**](#auto) works on them as on the stains. In a color image the controls act on the lightness, so the hue
  stays ([Color mapping](#color-mapping)). Of several gray channels that are shown together it makes 0.5% of the chosen one black and 0.2% white.
- **A stack of color images** can hold several contrasts, such as Nissl, bright field and dark field. What is good for one is wrong for the
  other, so each contrast has its own settings. The panel names the contrast it acts on: that of the image on screen. Side by
  side, each OME-Zarr image has the settings of its contrast. Other files share one set side by side. A stack has four
  sets: a fifth contrast shares the last one.
- **Images that are open together**: the panel is about the first one. **Adjust** in the list **Images** chooses another.
- **Links and saved views** keep the settings.
- They change only what you see. Labels, exports and what a model reads keep the stored values.

The code is `packages/core/src/color.ts` (color images), `packages/core/src/gray.ts` (all others) and `packages/app/site/color-ui.js` (the panel).

## The background

The color around the image is black. The row **Background** changes it for all views, also in 3-D: black, gray, white, or
a color of your choice. It is behind **More**. The tab keeps it for the next image. Links and saved views keep it
too, and a link shows its own.

## Model results

Model results are Neuroglancer segmentation layers. The panel lists them behind **More**, under **Results of models**, with a check box for
visibility and a slider for the opacity of the segments, next to the channels. They are saved in links like the channels.
Your own shapes have a line of their own, **Annotations**, at the end of the panel ([guide](GUIDE.md#4-draw-and-label-regions-annotate)).

![The hierarchical regions model on YO, over the YO + NN composite, listed under Model results](img/channels-overlay.jpg)

## Models and Python use the first channel

Models and Python code run on one stain: the first channel, which is the main stain. To run a model on another stain of the view, choose it under **Stain it reads** in the settings of the model: that stain
becomes the main stain and the first channel, the previous one becomes a channel after it, and the sample and session
stay.

## Links

A shared link (**Copy link to this view**) carries the full Neuroglancer state, so every channel's color, window, gamma,
opacity, blending and visibility come back. It also carries the panel's own state as `ui.ch` (see [Saved state](#saved-state)),
which Neuroglancer does not know: the channel shown alone, which others were shown before, and which ones you made gray. It has the start as well, so **Original** and **Reset** work there. A link
of a single-stain view without channel edits has no `ui.ch` and is the same as before.

## Saved state

The panel's state has one JSON form, used in links now and meant for the project file (issue #22):

```json
{
  "v": 1,
  "blend": "additive",
  "solo": "NN slab (10 strips, stitched)",
  "channels": [
    { "layer": "YO slab (10 strips, stitched)", "stain": "YO", "kind": "channel", "color": "#ff0000", "lut": "color",
      "lo": 4, "hi": 10, "contrast": 1, "brightness": 0, "gamma": 1, "opacity": 1, "visible": true },
    { "layer": "NN slab (10 strips, stitched)", "stain": "NN", "kind": "channel", "color": "#00ff00", "lut": "color",
      "lo": 2.49, "hi": 6.76, "contrast": 1, "brightness": 0, "gamma": 0.6, "opacity": 1, "visible": true }
  ],
  "overlays": [{ "layer": "allineate regions (hierarchical): depth bands / white matter", "visible": true, "opacity": 0.55 }]
}
```

- `channels` are the image layers in layer order; the first is the model input. `layer` is the Neuroglancer layer name.
- `kind` is `channel` (the channel shader: every control applies), `plain` (the single-stain shader: a color or look-up
  table edit turns it into a channel with the same window) or `custom` (a shader someone wrote: only visibility, opacity
  and blending apply).
- `gray` is there when a person made a channel gray: it stays gray beside others.
- `visible` is the channel's own visibility; what is shown also depends on `solo`.
- `lo`, `hi`, `contrast`, `brightness`, `gamma` and `opacity` are numbers rounded to 3 decimals.

Reading the state (`parseChannelState` in `packages/app/src/channels.ts`) rejects anything without `"v": 1` and a
`channels` array, drops entries that are not channels or overlays (or repeat a layer name), clamps numbers to the ranges of
the panel's sliders, accepts `#rgb` and a few color names, ignores unknown keys, and keeps at most 16 channels and 64
overlays. `serializeChannelState` writes it. The Neuroglancer layers stay the source of truth: when a link opens, the panel
reads the layers and takes only solo, the visibility under it, `gray` and `start` (what **Original** goes back to, when something was changed) from `ui.ch`.

## Design: one layer per channel

There are two ways to show several stains in Neuroglancer: one image layer per stain, or one volume with
`num_channels > 1` and a shader that mixes the channels. The viewer uses **one layer per stain**:

- **A hidden channel costs nothing.** Neuroglancer does not fetch the data of a hidden layer. With one multi-channel volume
  every chunk request would carry every stain, so looking at one stain would stream two or three.
- **Each stain keeps its own virtual volume.** The stitched slab of a stain (`virtual/<page token>/slab/<ids>`) has its own strips, seam
  correction and cache, and slabs of two stains of one acquisition can start at different strips (re-imaged or missing
  strips). Separate layers place each slab by its own offset; one volume would need one strip list for all stains.
- **It works without the service worker and in strip mode.** Then the layers are Neuroglancer's own zarr layers, which have
  no way to merge stains into channels.
- **Models and Python stay single-stain.** The models were trained on one stain and read the first image layer; they do not
  change.
- **Neuroglancer's own panels work per channel**: the layer bar toggles a channel, and the layer panel edits its shader
  controls, which the panel follows.

The cost: blending happens in Neuroglancer's layer compositing (additive or over), not in one shader, so a mix that needs
two stains in one expression (for example a ratio) is not possible. Nothing here needs that.

The code is split as the [architecture notes](../dev/ARCHITECTURE.md) describe: the pure part (channel shader, reading a
layer list into channels, their colors, solo and mute, the layer edits that show a state, the JSON form, the automatic window)
is `packages/app/src/channels.ts` with unit tests; the viewer core applies display edits to the live layers
(`ViewerCore.patchLayer` in `packages/core`); the panel is `packages/app/site/color-ui.js`, and `packages/app/site/channels-ui.js` gives it the stains.

## Not built yet

- **Auto** runs by itself only [when an image opens](#auto), not when a channel is added.
- Models and Python read one stain (the first channel); no model uses two stains.
- Look-up tables: a color or fire. No other maps, no inverted look-up tables.
- Stains of different acquisitions (other sessions or samples) cannot be channels of one view: that needs registration.
- Channels cannot be reordered, except by making a stain the model input.
- Adding or removing a channel rebuilds the layer list and reloads the image.
- The project file (issue #22) does not exist yet; the state above is its planned channel section.
- A volume with `num_channels > 1` is not served ([Design](#design-one-layer-per-channel)).

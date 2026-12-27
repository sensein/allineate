# Multi-channel views

Many samples in [DANDI:000108](https://dandiarchive.org/dandiset/000108) were imaged with two or three stains in one
acquisition: for example nuclei (YO) and neurons (NeuN, `NN`) of the same slab. These stains share one voxel grid, so the
viewer can show them on top of each other, each in its own color. This page describes the **Channels** panel that does
this (issue #18). For the rest of the page, see the [README](../../README.md) and the modes design
([`docs/design/UI-MODES.md`](../design/UI-MODES.md)).

The screenshots were taken on 2026-12-16 from branch `issue-18-multichannel` by `demo/test/channels_test.mjs`, in headless
Chromium with software WebGPU (SwiftShader), a 1440 x 900 window and a device scale factor of 2 (the red-green and fire
views are scaled to half size). The data are subject MITU01, sample 90, stains YO and NN, streamed from DANDI; the view is
zoomed into cortex, with **auto** pressed on both channels.

![YO (green) and NN (magenta) of one slab in cortex, blended additively, with the Channels panel](img/channels-composite.jpg)

## Contents

- [Where the panel is](#where-the-panel-is)
- [Open a multi-channel view](#open-a-multi-channel-view)
- [The Channels panel](#the-channels-panel)
- [Presets](#presets)
- [Solo, mute and blending](#solo-mute-and-blending)
- [Automatic window](#automatic-window)
- [Opened images](#opened-images)
- [The background](#the-background)
- [Model results](#model-results)
- [Models and Python use the first channel](#models-and-python-use-the-first-channel)
- [Links](#links)
- [Saved state](#saved-state)
- [Design: one layer per channel](#design-one-layer-per-channel)
- [Not built yet](#not-built-yet)

## Where the panel is

The page is laid out in modes. The Channels panel goes where the mode shows the image:

- **Explore**: beside the view, below the sample's stain boxes, open. When Explore opens a sample, its other stains are
  already in the view, hidden; the boxes show or hide them, and the panel colors them (a preset or a color turns a hidden
  stain into a channel). Opening the sample again keeps one layer per stain.
- **Annotate**: under **Stains** in the bar at the top.
- **Review** does not show it.

Each mode keeps the panel open or folded as you last left it there. The screenshots below show it in the controls of an
earlier sidebar layout; the panel itself is the same.

## Open a multi-channel view

Pick a subject, sample and stain as usual (in Explore), then open **Channels**. The panel
lists the stains imaged in the same acquisition (same subject, sample and session). The main stain (the one
you opened) is ticked and cannot be unticked: it is the first channel. Tick another stain to add it; untick it to remove it. 165 of the 234 acquisitions in
the dataset have more than one stain. When an acquisition has only one, the panel says so.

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

## The Channels panel

<img src="img/channels-panel.png" alt="The Channels panel: stains of the acquisition, presets, one row per channel, model results" width="380">

| Control | What it does |
| --- | --- |
| stain check boxes | add or remove the stains of this acquisition as channels |
| **Original / Gray / Fire / Red-green / Composite** | [presets](#presets) |
| **Add the channels up** | on: the channels add up (composite); off: each channel is drawn over the ones before it |
| color swatch | the channel's color (any color) |
| **S** | solo: show only this channel; click again to end the solo |
| **M** | mute: hide this channel |
| **LUT** | look-up table: `color` (the channel's color times the intensity) or `fire` (black, red, yellow, white) |
| **auto** | window and gamma from the image in view ([automatic window](#automatic-window)) |
| **lo / hi** | the display window, in log(I + 1) units of the 16-bit counts (the same units as the exposure window of the models) |
| **gamma** | gamma of the windowed intensity |
| **opacity** | the channel's weight in the blend |
| **make model input** | make this stain the main stain, so it becomes the first channel ([below](#models-and-python-use-the-first-channel)) |
| **Model results** | one row per model result: visibility and segment opacity ([below](#model-results)) |

Edits go to the open Neuroglancer layers directly: the image is not reloaded, and the view does not move. Adding or removing
a channel rebuilds the layer list, which reloads the image.

Each channel is a Neuroglancer image layer named after its stain (`YO slab (10 strips, stitched)`, `NN slab ...`). Its
controls are the shader controls of that layer, so Neuroglancer's own layer panel (the layer's **Rendering** tab) shows the
same color, window and gamma; edits made there show up in the panel within a second while it is open, and the other way round.

## Presets

A preset sets colors, look-up tables and visibility in one click. It ends a solo and keeps each channel's window, gamma and
opacity. All but **Original** turn **Add the channels up** on.

| Preset | What it shows |
| --- | --- |
| **Original** | what was on screen before you changed colors: the same stains, in the same colors ([below](#back-to-the-start)) |
| **Gray** | the active channel alone, white (the active channel is the soloed one, else the first shown) |
| **Fire** | the active channel alone, fire look-up table |
| **Red-green** | the first two channels, red and green; the others muted |
| **Composite** | every channel, in the palette: green, magenta, cyan, yellow, orange, blue |

The composite palette starts with green and magenta, which stay distinct for people with red-green color blindness.

<img src="img/channels-redgreen.jpg" alt="Red-green preset: YO red, NN green" width="49%">
<img src="img/channels-fire.jpg" alt="Fire preset: YO alone with the fire look-up table" width="49%">

### Back to the start

**Original** takes back presets, colors, look-up tables, **S**, **M** and **Add the channels up**. It works in the same way however the
slab was opened: in gray, as a scene of the home page in colors of its own, or with stains that you added before you changed colors.
A range, gamma or opacity that you set by hand stays, and the panel says so for range and gamma. The button is marked while the
original colors are on screen. A link to a view with changed colors holds the start too, so **Original** also works for the person
who opens it, and after a reload. For a link made before 27 December 2026, the start is what the link shows.

![Slab 98 as the home page opens it, and after Composite and then Original: before, one stain in gray; now, the same picture as at the start](img/channels-original.jpg)

## Solo, mute and blending

**M** hides a channel. **S** shows one channel alone; the others keep their own visibility, which comes back when the solo
ends (click **S** again, or apply a preset). Muting the soloed channel ends the solo. The panel's title shows the channels
and `(solo)` while one is soloed.

With **Add the channels up** (the default) Neuroglancer adds the channels' colors: where YO (green) and NN (magenta) are both
bright, the image is white. With it off, each channel is drawn over the ones before it with its opacity, as
Neuroglancer does for any stack of image layers.

## Automatic window

**auto** sets a channel's window and gamma from the image in view: the displayed plane of that channel over the field of
view, read at the finest resolution level at which this is at most 512 x 512 voxels. The window runs from the 0.5th to the
99.8th percentile of log(I + 1) over the voxels inside the data (counts of 10 or more), and gamma brings the mean of the
windowed intensity to 0.4, the same form as the exposure program of the models. Zoom into the region you care about first,
then press **auto**. In a stitched view it reads the stitched slab of that stain at the place in view (the strip under the
field of view), served by the Neuroglancer page of this tab. A new channel starts with the window 4 to 9; it is not set
automatically yet.

## Opened images

An image from **Open data** has the same controls whatever it is: a color slide, an MRI, an X-ray volume or an image with separate
channels. Nothing changes until you move a slider.

| Control | What it does |
| --- | --- |
| check box | shows or hides it |
| color swatch | the color of a gray image or a channel |
| **Only** | shows this channel alone; click again for all. With several channels |
| **Black point / White point** | what is shown as black and as white. The percent is the place on the slider, from the lowest to the highest value; the stored value stands beside it |
| **Gamma** | darkens or brightens the middle tones |
| **Saturation, Gray, Invert** | color images only. **Gray** shows red, green, blue or luminance alone: in dark field one color can show a tracer best. **Invert** needs **Gray** |
| **Auto** | sets the black and the white point from the part of the image in view, without its empty pixels |
| **Reset** | shows it as the image opened |
| **More** | brightness, contrast, gray or fire, and [the background](#the-background). It stays open once you have opened it |

A number can also be typed in. Click the name of a channel to set that channel.

- **How an image opens**: a color image as stored; a gray one with nearly all of its values between black and white.
- **Auto** makes 0.5% of a gray image black and 0.2% white. Of a color image in bright field the glass becomes nearly white, in dark field
  the background black. The controls act the same on red, green and blue (but saturation), so the hue stays, up to where a color reaches
  its maximum.
- **A dark color image** has a line at its upper edge: **Brighten it** does what **Auto** does. After it the same place offers **Show as stored**.
- **A stack of color images** can hold several contrasts, such as Nissl, bright field and dark field. What is good for one is wrong for the
  other, so each contrast has its own settings. The panel names the contrast it acts on: that of the image on screen. Side by
  side, each OME-Zarr image has the settings of its contrast. Other files share one set side by side. A stack has four
  sets: a fifth contrast shares the last one.
- **Images that are open together**: the panel is about the first one. **Adjust** in the list **Images** chooses another.
- **Links and saved views** keep the settings.
- They change only what you see. Labels, exports and what a model reads keep the stored values.

The code is `packages/core/src/color.ts` (color images), `packages/core/src/gray.ts` (all others) and `demo/color-ui.js` (the panel).

## The background

The color around the image is black. The row **Background** changes it for all views, also in 3-D: black, gray, white, or
a color of your choice. For an opened image it is behind **More**. The tab keeps it for the next image. Links and saved views keep it
too, and a link shows its own.

## Model results

Model results are Neuroglancer segmentation layers. The panel lists them under **Model results**, with a check box for
visibility and a slider for the opacity of the segments, next to the channels. They are saved in links like the channels.

![The hierarchical regions model on YO, over the YO + NN composite, listed under Model results](img/channels-overlay.jpg)

## Models and Python use the first channel

Models and Python code run on one stain: the first channel, which is the main stain. The model's exposure window still
applies to that channel. To run a model on another stain of the view, click **make model input** on its row: that stain
becomes the main stain and the first channel, the previous one becomes a channel after it, and the sample and session
stay.

## Links

A shared link (**Copy link to this view**) carries the full Neuroglancer state, so every channel's color, window, gamma,
opacity, blending and visibility come back. It also carries the panel's own state as `ui.ch` (see [Saved state](#saved-state)),
which Neuroglancer does not know: the soloed channel, each channel's own visibility under a solo, and the last preset. A link
of a single-stain view without channel edits has no `ui.ch` and is the same as before.

## Saved state

The panel's state has one JSON form, used in links now and meant for the project file (issue #22):

```json
{
  "v": 1,
  "blend": "additive",
  "solo": "NN slab (10 strips, stitched)",
  "preset": "red-green",
  "channels": [
    { "layer": "YO slab (10 strips, stitched)", "stain": "YO", "kind": "channel", "color": "#ff0000", "lut": "color",
      "lo": 4, "hi": 10, "contrast": 1, "brightness": 0, "gamma": 1, "opacity": 1, "visible": true },
    { "layer": "NN slab (10 strips, stitched)", "stain": "NN", "kind": "channel", "color": "#00ff00", "lut": "color",
      "lo": 2.49, "hi": 6.76, "contrast": 1, "brightness": 0, "gamma": 0.6, "opacity": 1, "visible": true }
  ],
  "overlays": [{ "layer": "hwseg regions (hierarchical): depth bands / white matter", "visible": true, "opacity": 0.55 }]
}
```

- `channels` are the image layers in layer order; the first is the model input. `layer` is the Neuroglancer layer name.
- `kind` is `channel` (the channel shader: every control applies), `plain` (the single-stain shader: a color or look-up
  table edit turns it into a channel with the same window) or `custom` (a shader someone wrote: only visibility, opacity
  and blending apply).
- `visible` is the channel's own visibility; what is shown also depends on `solo`.
- `lo`, `hi`, `contrast`, `brightness`, `gamma` and `opacity` are numbers rounded to 3 decimals.

Reading the state (`parseChannelState` in `packages/app/src/channels.ts`) rejects anything without `"v": 1` and a
`channels` array, drops entries that are not channels or overlays (or repeat a layer name), clamps numbers to the ranges of
the panel's sliders, accepts `#rgb` and a few color names, ignores unknown keys, and keeps at most 16 channels and 64
overlays. `serializeChannelState` writes it. The Neuroglancer layers stay the source of truth: when a link opens, the panel
reads the layers and takes only solo, the visibility under it, the preset and `start` (what **Original** goes back to, when colors were changed) from `ui.ch`.

## Design: one layer per channel

There are two ways to show several stains in Neuroglancer: one image layer per stain, or one volume with
`num_channels > 1` and a shader that mixes the channels. The viewer uses **one layer per stain**:

- **A muted channel costs nothing.** Neuroglancer does not fetch the data of a hidden layer. With one multi-channel volume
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
two stains in one expression (for example a ratio) is not possible. None of the presets needs that.

The code is split as the [architecture notes](../dev/ARCHITECTURE.md) describe: the pure part (channel shader, reading a
layer list into channels, presets, solo and mute, the layer edits that show a state, the JSON form, the automatic window)
is `packages/app/src/channels.ts` with unit tests; the viewer core applies display edits to the live layers
(`ViewerCore.patchLayer` in `packages/core`); the panel is `demo/channels-ui.js`.

## Not built yet

- The automatic window is not applied when a channel is added (it starts at 4 to 9): press **auto**.
- Models and Python read one stain (the first channel); no model uses two stains.
- Look-up tables: a color or fire. No other maps, no inverted look-up tables.
- Stains of different acquisitions (other sessions or samples) cannot be channels of one view: that needs registration.
- Channels cannot be reordered, except by making a stain the model input.
- Adding or removing a channel rebuilds the layer list and reloads the image.
- The project file (issue #22) does not exist yet; the state above is its planned channel section.
- A volume with `num_channels > 1` is not served ([Design](#design-one-layer-per-channel)).

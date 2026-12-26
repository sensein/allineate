# The Channels panel

The panel sets how an image looks: which channels are shown, in which color, and how bright. It has the same controls for every image,
a slab with its stains, a color slide, an MRI, an X-ray volume or an image with separate channels. It changes only what you see. Labels,
exports and what a model reads keep the stored values.

![YO (green) and NN (magenta) of one slab in cortex, added up, with the Channels panel](img/channels-composite.jpg)

## Contents

- [Where the panel is](#where-the-panel-is)
- [The controls](#the-controls)
- [The stains of a slab](#the-stains-of-a-slab)
- [Presets](#presets)
- [Show, Only and adding up](#show-only-and-adding-up)
- [Auto](#auto)
- [Color images and stacks](#color-images-and-stacks)
- [The background](#the-background)
- [Results of models](#results-of-models)
- [Models and Python use the first channel](#models-and-python-use-the-first-channel)
- [Links](#links)
- [Saved state](#saved-state)
- [Design: one layer per channel](#design-one-layer-per-channel)
- [Not built yet](#not-built-yet)

## Where the panel is

- **Explore**: beside the image, open.
- **Annotate**: under **Brightness**, over the image.
- **Review** does not show it.

Each mode keeps the panel open or folded as you last left it there.

## The controls

<img src="img/channels-panel.png" alt="The Channels panel of a slab, with More open" width="300">

| Control | What it does |
| --- | --- |
| check box | shows or hides the channel. A stain that is not in the view yet is added |
| color swatch | the color of a channel or a gray image |
| **Only** | shows this channel alone; click again for what was shown before. With several channels |
| **Black point / White point** | what is shown as black and as white. The percent is the place on the slider, from the lowest to the highest value; the stored value stands beside it |
| **Gamma** | darkens or brightens the middle tones |
| **Saturation, Gray, Invert** | color images only. **Gray** shows red, green, blue or luminance alone: in dark field one color can show a tracer best. **Invert** needs **Gray** |
| **[Auto](#auto)** | sets the brightness from the part of the image in view |
| **Reset** | shows it as the image opened |
| **More** | brightness, contrast, opacity (stains of a slab), the [colors](#presets), [adding up](#show-only-and-adding-up), [the background](#the-background) and [results of models](#results-of-models). It stays open once you have opened it |

A number can also be typed in. Click the name of a channel to set that channel. What can never work for an image is not there.

**How an image opens**: a color image as stored; a gray one with nearly all of its values between black and white; a stain of a slab
with the same range for all, 54 to 8,102 counts. The sliders of a slab are on a log scale up to the highest 16-bit count, so 54 is at
36.1% and 8,102 at 81.2%.

Edits go to the open layers directly: the image is not reloaded, and the view does not move. Neuroglancer's own panel of a layer
(**Rendering**) shows the same settings, and edits made there show up here within a second.

## The stains of a slab

Many samples in [DANDI:000108](https://dandiarchive.org/dandiset/000108) were imaged with two or three stains in one acquisition, for
example nuclei (YO) and neurons (NeuN, `NN`) of the same slab: 165 of the 234 acquisitions. These stains share one voxel grid, so the
viewer can show them on top of each other, each in its own color. The panel has a line for each stain of the acquisition. Tick one to see
it. A stain alone is gray; when a second one is shown, each gets a color, and they add up.

A link can ask for more stains with `channels=` (comma-separated stain names):

```
index.html?sub=MITU01&stain=YO&sample=98&channels=NN
```

The stains that are switched on stay when you change the sample: the panel adds the ones that the new acquisition has.

When the row above the image shows several [views of the stains](GUIDE.md#stains-of-a-slab-side-by-side), that row says what is shown. The
check boxes, **Only**, the colors and the opacity then wait until you choose **Channels** there.

Only stains of one acquisition can be channels of one view. Each stain is its own slab of strips; the slab of one stain can
start at another strip than the slab of the other (a strip that was re-imaged, or one missing), so the viewer places each
channel on the first channel's grid by its OME-Zarr translation. A stain with another voxel size is refused with a message
in the panel (this does not happen in the dataset: stains of one acquisition were checked to share one grid).

Each stain is shown where the archive states that it is. For some acquisitions these positions differ between stains, by up to
several millimeters or more, and the stains do not line up (for example MITU01 25 and 23). The page then says by how much
while both are shown; it moves nothing (#251).

In strip mode, each channel is the same strip (chunk) of its stain.

## Presets

**Colors**, behind **More**, sets the colors in one click, for a slab and for any image with separate channels. It keeps the brightness of
each channel, and the channels add up.

| Preset | What it shows |
| --- | --- |
| **Gray** | the channel whose settings are open, alone and in white |
| **Fire** | the same channel alone, from black over red and yellow to white |
| **Red-green** | the first two channels, red and green |
| **Composite** | every channel in its color: those of the file, or green, magenta, cyan, yellow, orange, blue |

**Red-green** and **Composite** need two channels in the view.

The colors start with green and magenta, which stay distinct for people with red-green color blindness.

<img src="img/channels-redgreen.jpg" alt="Red-green preset: YO red, NN green" width="49%">
<img src="img/channels-fire.jpg" alt="Fire preset: YO alone with the fire look-up table" width="49%">

## Show, Only and adding up

**Only** shows one channel alone. Click it again and what was shown before comes back. When you tick another channel meanwhile, it is
shown beside that one.

With **Add the channels up** (behind **More**, on at first) the colors of the stains add up: where YO (green) and NN (magenta) are both
bright, the image is white. With it off, each stain is drawn over the ones before it with its opacity.

## Auto

**Auto** reads the part of the plane that is in view, without empty pixels. Zoom into the region you care about first, then press it.

- **Gray images and separate channels**: 0.5% become black and 0.2% white.
- **Stains of a slab**: the same, on the log scale, from counts of 10 on. It also sets gamma, so that the mean is at 0.4, as the
  exposure program of the models does.
- **Color images**: in bright field the glass becomes nearly white, in dark field the background black. The controls act the same on red,
  green and blue (but saturation), so the hue stays, up to where a color reaches its maximum.

Brightness and contrast go back to their middle.

## Color images and stacks

- **A dark color image** has a line at its upper edge: **Brighten it** does what **Auto** does. After it the same place offers **Show as stored**.
- **A stack of color images** can hold several contrasts, such as Nissl, bright field and dark field. What is good for one is wrong for the
  other, so each contrast has its own settings. The panel names the contrast it acts on: that of the image on screen. Side by
  side, each OME-Zarr image has the settings of its contrast. Other files share one set side by side. A stack has four
  sets: a fifth contrast shares the last one.
- **Images that are open together**: the panel is about the first one. **Adjust** in the list **Images** chooses another.

## The background

The color around the image is black. The row **Background** changes it for all views, also in 3-D: black, gray, white, or
a color of your choice. It is behind **More**. The tab keeps it for the next image. Links and saved views keep it
too, and a link shows its own.

## Results of models

The results of models on a slab are listed behind **More**, each with a check box and a slider for its opacity. Links keep them.

![The hierarchical regions model on YO, over the YO + NN composite](img/channels-overlay.jpg)

## Models and Python use the first channel

Models and Python code run on one stain: the first channel, which is the main stain. The model's exposure window still
applies to that channel. To run a model on another stain of the view, choose it under **Stain it reads**, beside the model: that
stain becomes the main stain and the first channel, the previous one becomes a channel after it, and the sample and session stay.

## Links

A shared link (**Share**) carries the full Neuroglancer state, so every channel's color, window, gamma,
opacity, blending and visibility come back. It also carries the panel's own state as `ui.ch` (see [Saved state](#saved-state)),
which Neuroglancer does not know: the channel that **Only** shows, what was shown before it, and the last preset. A link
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
- `visible` is the check box; `solo` is the channel that **Only** shows alone.
- `lo` and `hi` are black and white point as log(I + 1) of the stored counts, the units of the exposure window of the models.
- `lo`, `hi`, `contrast`, `brightness`, `gamma` and `opacity` are numbers rounded to 3 decimals.

Reading the state (`parseChannelState` in `packages/app/src/channels.ts`) rejects anything without `"v": 1` and a
`channels` array, drops entries that are not channels or overlays (or repeat a layer name), clamps numbers to the ranges of
the panel's sliders, accepts `#rgb` and a few color names, ignores unknown keys, and keeps at most 16 channels and 64
overlays. `serializeChannelState` writes it. The Neuroglancer layers stay the source of truth: when a link opens, the panel
reads the layers and takes only solo, the visibility under it and the preset from `ui.ch`.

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
two stains in one expression (for example a ratio) is not possible. None of the presets needs that.

The code is split as the [architecture notes](../dev/ARCHITECTURE.md) describe: the pure part (channel shader, reading a
layer list into channels, presets, show and only, the layer edits that show a state, the JSON form, the automatic window)
is `packages/app/src/channels.ts` with unit tests; the viewer core applies display edits to the live layers
(`ViewerCore.patchLayer` in `packages/core`); `demo/channels-ui.js` adds stains and keeps their state. Opened images have
their settings in the shader of one layer: `packages/core/src/color.ts` (color images) and `packages/core/src/gray.ts` (all others). The
panel of both is `demo/color-ui.js`.

## Not built yet

- A stain that is added opens with the usual range, not with one of its own: press **Auto**.
- Opacity and **Add the channels up** are there for the stains of a slab only.
- Models and Python read one stain (the first channel); no model uses two stains.
- Colors: one color or fire. No other maps.
- Stains of different acquisitions (other sessions or samples) cannot be channels of one view: that needs registration.
- Channels cannot be reordered, except by making a stain the model input.
- Adding a stain that is not in the view yet rebuilds the layer list and reloads the image.
- A volume with `num_channels > 1` is not served ([Design](#design-one-layer-per-channel)).

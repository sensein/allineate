# Design decisions

What the project lead has decided about the page, so that nobody has to look for it in chats, issues or old mockups.
Add a decision here in the same pull request that builds it, or as soon as it is made.

Last changed: 25 December 2026. The mockups to follow are in [`mockups/2026-12/`](mockups/2026-12/).

## The whole page

| Decision | State |
| --- | --- |
| The title is "Allineate: See, Annotate, Train". | live |
| Annotation is the first goal (#152). The compute API (#292), sign-in and shared storage (#309) come after it. | |
| Three modes: **Explore, Annotate, Review**. | Compare and Workbench are still in the top bar |
| **Compare goes away as a mode.** Comparing is done with view sets, in Explore and Annotate. | #326 |
| **Workbench goes away as a mode.** Models and Python both move into Annotate, as one tool called **Run** that makes annotations. | Run is not built; early work is on `annotate-run` |
| **The hand-written programs leave the model menu** (`fable_*`, `hier_*`). The anyzoom model takes their place. | #368 |
| **No backward compatibility before the first release.** Old links, formats and controls are dropped, without redirects or converters. | |
| Data come from DANDI, or from a folder on the person's own computer. Other sources wait. | live |
| Phones are not supported. A small window says so in a message. | live |
| Expert reviewers are invited only after these changes are live. | |

## Looking at images

| Decision | State |
| --- | --- |
| **Even illumination is on by default**, with one switch. It also puts the strips of a slab at their corrected places. | live, except that a link that names a sample opens the stored image unless it says `even=1`; to change in #343 |
| Dark slides open as stored. One click on "Brighten it" brightens them. | live |
| The background is black at first and can be changed. | live |
| Every picture has a scale bar with its length. This holds for figures, documents and cards too. | |
| Stains are named by their letters: YO, NN, LEC. | live |
| View sets for a slab: flip through one view, stains side by side and combined, and MRI with photo and stains. | MRI: live. Side by side: #326. Photo: #343 |
| Opening several images together works for any images, also when they share no space. They can then be aligned by hand. | live |
| The page says how sure a fit is, such as "fitted by software, not checked". It never calls a place or a name checked when no expert has checked it. | live |

## Annotate

The mockup [`annotate.html`](mockups/2026-12/annotate.html) is the target. Compare new work with it control by control, and show
the project lead the built page beside the mockup before a visible change is merged.

| Decision | State |
| --- | --- |
| Annotate opens in **Select**, never in a drawing tool. | live |
| **"Close and fill" is one setting for Freehand and Polygon, off by default.** With it off, a stroke stays an open line. | #338 |
| **No Line tool.** Freehand and Polygon do both things it did. | #338 |
| Only tools that work are shown. | #338 |
| The bars, controls and right panel as built were shown and accepted on 24 December 2026. | #338, #358 |
| Order of work: bars, right panel, file format, editing of loaded shapes (#254), menus, Brush and Erase, Point, Fill, Run. | |
| It works on a 16-inch laptop and on a tablet, held either way, with buttons of at least 44 px for touch. | |

## Front page

| Decision | State |
| --- | --- |
| It shows a few chosen datasets with a picture, and each card opens them. | live |
| Pictures on cards have the letters of the stains and a scale bar. | live |
| The macaque card shows one section in thirds: bright field, Nissl, dark field. | live |
| The human card opens a slab with MRI, photo and stains, with even illumination on. The project lead sees the pictures before it goes live. | #343 |

## Reviews by experts

| Decision | State |
| --- | --- |
| A reviewer judges a structure in the full image, with zoom, never from a crop alone. | #341 |
| Neuroanatomists judge names and outlines. A look by the team or by a model is not such a check. | |
| The first set for reviewers is made again, with the strips at their corrected places, once #341 is live. | open |

## Merging

- Agents may merge when all tests pass on the exact head, the scan for private details is clean, and one reviewer other than the
  author finds nothing that must be fixed.
- A change in what untrusted files, links or code can do always needs that reviewer.

## Proposed, not decided

These come from the design review of 23 December 2026. Ask before building them.

- One short line for each sample in Explore, with the filters behind one button.
- Opening a folder in one step: what was found, the pixel size, "Open".
- The list and the questions of a review in one column.
- Even illumination inside the Brightness menu, instead of a switch in the top bar.
- The same keys in all modes: F next image, J and K next and previous sample, Z whole image.

## Questions

- Should a file marked older than 1.4.0 that holds `rings_um` be read with its rings, or refused? (#357)
- When a typed label is chosen and someone clicks a class in the label menu, should the label change to that class? (#358)

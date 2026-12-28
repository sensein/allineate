# Design decisions

What the project lead has decided about the page, so that nobody has to look for it in chats, issues or old mockups.
Add a decision here in the same pull request that builds it, or as soon as it is made.

Last changed: 28 December 2026. "Live" means that it is on the page now. The mockups are not in the repository (#646): they are in the
shared folder of the project, under `design/`.

## The whole page

| Decision | State |
| --- | --- |
| The title is "Allineate: See, Annotate, Train". | live |
| Annotation is the first goal: the MVP (#152). It includes the Display panel, at least one model, and running Python. The compute API (#292), sign-in and shared storage (#309) come after it. | being built |
| Three modes: **Explore, Annotate, Review**. Comparing is done with **Views**, in Explore and Annotate. | live |
| **Workbench goes away.** Models and Python become one tool in Annotate, called **Run**. | the button is gone; the old mode still opens at `?app=workbench` (#450) |
| **The hand-written programs leave the page** (`fable_*`, `hier_*`). A model from anyzoom takes their place. | out of the menu; their files go with #646; no anyzoom model yet |
| **No backward compatibility before the first release.** Old links, formats and controls are dropped, without redirects or converters. A link that names something that is gone still opens the image and says so. | in force |
| **Neuroglancer first.** We stay as compatible with it as possible, add only small changes that improve it, and offer them to its authors. | in force |
| **Files of one dataset do not belong in the page.** Places, joins and other results are packed with the dataset, and the page reads them from there. | in force for new files; old ones move with #376 |
| New data are OME-Zarr 0.6 or later. The page keeps opening older versions. | in force |
| Rare cases are detected, reported to the person, and written down in an issue. They are not solved at once. | in force |
| Images come from public archives, mostly DANDI, or from the person's own computer. | live |
| Annotate needs room: on a phone or in a small window it says so in a message. Explore works at every size. | live |

## Looking at images

| Decision | State |
| --- | --- |
| **Even illumination is on by default**, with one switch. | live |
| The strips of a slab are shown at their corrected places. A second switch shows them where the files put them. | live |
| Dark slides open as stored. One click on "Brighten it" brightens them. | live |
| **Auto uses one rule for every kind of image** and adjusts to the view that is open. It may set gamma. It does not run by itself. | live; a setting that applies it to every image as it opens is planned (#545) |
| The Display panel is the same in every mode. It follows the view that a person clicks, and moves only when the person moves it. | live |
| The background is black at first and can be changed. | live |
| Every picture has a scale bar with its length. This holds for figures, documents and cards too. | in force |
| Stains are named by their letters: YO, NN, LEC. | live |
| Planes have the numbers of Neuroglancer, which count from 0. | live |
| Views of a slab: one stain at a time, stains side by side, and MRI with photo and stains. | live |
| Several images can be opened together, also when they share no space. They can then be aligned by hand. | live |
| The page says how sure a fit is, such as "fitted by software, not checked". It never calls a place or a name checked when no expert has checked it. | live |
| Hatching of areas that are not certain. | after the MVP |

## Annotate

| Decision | State |
| --- | --- |
| Annotate opens in **Select**, never in a drawing tool. | live |
| **"Close and fill" is one setting for Freehand and Polygon, off by default.** With it off, a stroke stays an open line. | live |
| There is no Line tool. Freehand and Polygon do both things it did. | live |
| Only tools that work are shown. Brush, Erase, Point and Fill are not built. | live |
| The mockup of Annotate is the target. The project lead sees the built page beside it before a visible change is merged. | in force |
| A click on a class replaces a label that was typed. **Undo** brings the typed label back. | live |
| In **Run**, each model says which images and settings it needs, and the person chooses the views that go in. The results are proposals, which a person keeps or removes. | one model and Python are live; the choice of views is not built (#450) |
| Unsaved work that a person deletes stays in the browser for 10 minutes, and the page says so. | live |
| When its writer deletes a comment, its texts go from this copy, and from a colleague's copy once they take in the update. A file that was sent before keeps them. Who deleted it, and when, stay. | live |
| How several people add, delete and review shapes is worked out as one flow. | after the MVP (#24) |
| A record of comments and edits that cannot be changed unseen. | after the MVP (#494) |
| It works on a 16-inch laptop and on a tablet, held either way, with buttons of at least 44 px for touch. | live |

## Front page and Explore

| Decision | State |
| --- | --- |
| The front page shows a few chosen datasets with a picture, and each picture opens the view that it shows. | live |
| Pictures on cards have the letters of the stains and a scale bar. | live |
| The macaque card shows one place in thirds: bright field, Nissl, dark field. | live |
| Explore opens without data, with its controls and a few examples. | live |

## Reviews by experts

| Decision | State |
| --- | --- |
| A reviewer judges a structure in the full image, with zoom, never from a crop alone. | live |
| Neuroanatomists judge names and outlines. A look by the team or by a model is not such a check. | in force |
| Expert reviewers are invited only after the changes above are live. | open (#288) |

## The repository

| Decision | State |
| --- | --- |
| Files that are built from the source are not committed. CI builds the page and sends it to GitHub Pages. | step 4 of #646 |
| Pictures for a preview or a review stay out of the repository. | in force |
| The history is made smaller before others fork the repository. | step 9 of #646, on a day that the project lead agrees to |

## Merging

- Agents may merge when all tests pass on the exact head, the scan for private details is clean, and one reviewer other than the
  author finds nothing that must be fixed.
- A change in what untrusted files, links or code can do always needs that reviewer.
- Changes to workflows, other than adding tests, and pull requests with the label `needs-human-review` wait for a person.

## Proposed, not decided

These come from the design review of 23 December 2026. Ask before building them.

- One short line for each sample in Explore, with the filters behind one button.
- Opening a folder in one step: what was found, the pixel size, "Open".
- The list and the questions of a review in one column.
- The same keys in all modes: F next image, J and K next and previous sample, Z whole image.

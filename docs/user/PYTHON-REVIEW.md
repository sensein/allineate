# Reviewing Python code from links and project files

A shared link or a project file can carry Python code: the code of its Python segmentation layers, and (project files) code
for the Python editor. That code was written by someone else. Nothing in it runs, and nothing is put in your editor, until
you have read it in the review panel and allowed it on the data it reads. This page explains the banner and the panel (issue #67, from the
security review finding M1).

## The banner

When a view carries Python code that has not run, a yellow banner appears under the top bar, above the viewer, and the page
opens the Python pane beside the viewer (even if you had collapsed it; it stays as you left it next time). The banner stays
when you go on to another mode:

> This link carries Python for 2 layers. Nothing has run. **Review**

A project file's code is named after the file ("The project file x.allineate.zip carries Python ..."), also when you load
one into a page whose view already had code approved: a loaded project opens a new view, and its code waits for review.

The same banner and panel also ask about layers with data from other sites, custom shaders or a lot to compute
([SHARING.md](SHARING.md#when-you-open-a-link)). Those are allowed with their own button, not with the one for Python.

It never opens a dialog by itself. Until you decide, those layers stay empty (their volumes answer "waiting for approval"),
and your editor keeps your own code.

## The panel

**Review** opens the panel. It covers every piece of Python code in the view in one review:

- Each piece of code is shown in full, read-only, with line numbers as Python counts them (a lone carriage return ends a
  line for Python, so it does here too, and is marked).
- Above it: the number of lines, the size in bytes, its SHA-256, and which layers it builds. Layers whose parameters carry
  the same code and read the same data are listed under one piece of code, however the link encodes them.
- Below that, the data the layers read: the image volume (or the strips of a stitched slab), the pyramid level, the planes and
  the box, with the size in voxels, for example "Reads the volume 1764d98c-..., level 2: planes 21–29, y 94–417,
  x 5799–6610 (9 × 324 × 812 voxels)". The same code reading other data is listed again, as "the same code as code 1, on
  other data".
- Characters that can make code read differently than it runs are made visible and listed above the code:
  - bidirectional controls (RLO, LRI, PDI and the others) and zero-width or other invisible characters, shown as red
    markers such as `RLO` or `ZWSP` instead of the character itself;
  - control characters, unusual spaces, and line or paragraph separators;
  - lines longer than 160 characters (wrapped in the panel and flagged in the margin) and wide runs of spaces that could
    push code out of view;
  - other non-ASCII characters are underlined: a letter that looks like an ASCII one can hide a different name.

  The code is always shown in its logical order, left to right, so right-to-left text cannot reorder it.
- Of very long code, the first 3,000 lines have numbers and the first 3,000 marked characters have markers. What comes after is
  shown in full too, as plain text with a ▯ for each hidden character, and a note below it says how much that is.

Then choose:

| Button | What it does |
| --- | --- |
| **Allow on this data until reload** | Approves the code shown, by its SHA-256, on the data listed with it, for this page until you reload it or open another view. The layers are computed. A layer added later in the same page with exactly the same code on that data, or on part of it, runs too. The same code on another volume, another level, a larger box, more planes, another displayed plane or another scale is asked about again, and any other code is reviewed again. Nothing is remembered: reloading the page or opening the link again asks again. |
| **Ignore** | Declines the code. Your editor is left as it was. The layers are renamed `... (not approved)`, stay empty, and are not asked about again in this page. **Regenerate segmentations** does not run them. **Review again** in the banner opens the panel if you change your mind. |
| **Close** | Decides nothing; the banner stays. |

For code a project file offers for the Python editor, the panel has **Put in the editor (does not run it)** and
**Discard**. Putting it in the editor replaces the code there and shows it: in Annotate in the drawer of the **Run** tab, else in the Python pane. You still run it yourself with
**Run Python on this view**.

While the panel is open, it does not change under your pointer. If more code arrives meanwhile (for example a layer added to
the view), a note below the buttons says so, but the new code is not shown and **Allow on this data until reload** does
not approve it. **Show the update** shows it; the allow button then waits a second before it takes a click, so a click meant
for what was there before lands on nothing.

A layer whose "code" is not text (a number, a list, an object) is refused outright: it is never shown for review and never
runs. The panel could only show something other than what Python would be given. The layer is marked `(not approved)`,
stays empty, and is left out of copied links.

Half of a character pair (a lone surrogate) is marked in the panel. It has the same SHA-256 as the replacement character
U+FFFD, but Python refuses text that holds one, so such code never runs.

## What an approval covers

An approval covers a piece of code (its SHA-256) on a data scope: the image source (volume ids, or the strips of a
stitched slab), the pyramid level, the box and the planes its layers read (review of PR #87). When the page regenerates a
Python layer, `ng.read()` returns exactly that crop, so this is the data the approved code is given.

- The same code on the same data, or on part of it (a smaller box, fewer planes, same source and level), runs without
  another review in this page load.
- `ng.read()` gives the code nothing else from the saved view. It also gives the plane that was displayed and the scale, which the panel shows and
  the approval covers. The stain comes from this site's own list, and a link with any other text there is refused.
- The same code on another volume, another level, a box that is larger or moved, or more planes waits for a new
  decision. The panel lists it again with the new data.
- Code you ignored is not asked about again in this page load, also on other data; you can still approve it from
  **Review again**.
- A layer whose view cannot be read as a data scope is approved for that layer only.
- Nothing is kept: a reload, or opening the link or the project file again, asks again.

The data scope is what the layers ask the page to read. It does not limit the code: approved code runs in the page with the
page's access and could fetch other data itself. Only the sandbox of issue #66 takes that away. The bounds and size of the
view parameters themselves are checked by the shared-state checks of issue #69 (a separate pull request).

## Copied links

**Copy link** (in the top bar) leaves out Python layers whose code was not approved in this page (waiting, ignored or refused),
so a link never passes on code you did not run. The banner log names the layers it left out. To keep them anyway, tick
**Also include** in the notice that **Copy link** shows (the only control for this; see [SHARING.md](SHARING.md)); whoever
opens that link reviews the code again, and sees the `(not approved)` mark in the layer name.

## When allineate is shown inside another site

If the page is framed by a page of another origin, the panel refuses to approve or to put code in the editor, and says
which site frames it: a framing page can cover parts of the panel and make you click without meaning to. Open allineate in
a tab of its own (the panel has a link) to review and run the code.

## What this does not do

- Approved code runs in the page itself, with the page's full access (it can read what the page shows and send it
  anywhere). Running link code in an isolated sandbox is planned separately (security review F1, issue #66).
- The panel shows what the code is, not what it does: read it, and run only code you trust.
- A Neuroglancer page opened on its own (`ng/index.html#!...`, without the page around it) shows the same banner and panel,
  without the editor or copied links.

# What a shared link, a label file and a project file contain

allineate keeps your work in three kinds of things you can pass on: a copied link, an exported label file and a project
file. Each can reveal more than the picture on the screen. This page says what each one carries, and what the page tells you
before you share it (issue #76, from the security review findings L6 and M2 and its privacy section).

## A copied link

**Copy link** (in the top bar, in every mode) puts the whole view into the link, after `#s=`. It is packed there, which makes
the link less than half as long. It is not secret: anybody who has the link can unpack it. It holds:

- the view: position, zoom, layout, panel orientation, layer settings (opacity, shader controls), the data and model choices
  (subject, stain, sample, model, depth) and the mode the page shows;
- the image layers (from the DANDI archive);
- for an image opened by a link, a number, or from a list of files: the dandiset and the files, in their order, with the pixel size and what is known about each plane.
  One image is named by its path and asset id; a stack by the paths of its files, written short, so that a link to hundreds
  of slides stays a few thousand characters long. The page that opens the link asks the archive for the files again and checks that they are the same. When an
  OME-Zarr was changed on DANDI in the meantime, it still opens, and the page says so: check your outlines then. An image
  from your computer cannot be in a link: the page says so and offers a project file, which names the files and their folder;
- every model layer with its run parameters (model, pyramid level, box, z planes, image ids), so that whoever
  opens the link recomputes it in their own browser;
- **Python segmentation layers with their full code** (and the view the code ran on);
- Python annotation layers with every point;
- traced outlines with their label set, class and mode (the labels are filled again from them), and the **names that somebody typed** for
  single shapes. They are free text: **Share** says so first, once for each name, and you can cancel.

It does not carry your name, the time, labels loaded from a file, or the hidden `allineate detections` layer.

When the view has Python layers (code layers, or annotation layers made by Python), **Copy link** first shows what the link
carries, naming each Python code layer with the number of lines of its code and each Python annotation layer with its number
of points, and offers:

| Button | What it copies |
| --- | --- |
| **Copy without Python layers** | The view without its Python layers: no code and no Python annotation points. This button has the focus, so Enter picks it. |
| **Copy with Python layers** | The full view, Python code and points included. |
| **Cancel** | Nothing. |

A Python layer whose code was not approved on this page (it came with a link or a project file and is waiting in the review
panel, you chose **Ignore** there, or it was refused) is left out even with **Copy with Python layers**, so you never pass on
code you did not run, unless you tick **Also include** in that notice. That box is the only control for it; the review panel
has none. Whoever opens such a link reviews the code again before it runs.

**A link that is not complete.** A chat or an email program may cut a long link off, or change it. The page still opens and
says what it could not read, for example "The link could not be read: it is not complete, or not a link of this page." The
message is over the image, in every mode; **OK** closes it. You then see the slab the page starts with, or the one the link
names, and can go on from there. Ask for the link again, or for a project file. A link holds up to about 1 MB of text
(2 MB as an address). A larger view is not copied, and the page says so: save the project and send the file, which has no such limit.

**Where the link goes.** Browsers never send the part after `#` to a server: the site (GitHub Pages) and DANDI do not see it.
But the whole link stays wherever you paste it: chat logs, email, browser history, bookmarks, link shorteners. Treat a link
like the code and the view it contains.

## When you open a link

The view opens at once, and the page asks nothing with a browser prompt. Three kinds of layers wait for your approval:

| What the layer asks for | Until you allow it | Why the page asks |
| --- | --- | --- |
| data from another site | it is left out | loading it sends that site your IP address and the time |
| a custom shader | it shows the default shader | a shader can hide or change what a layer shows |
| more to compute than a link starts by itself (three layers), model weights to download, or many outlines | it stays empty | it can take long |

A banner under the top bar names what waits. **Review** opens a panel that lists each layer with the site and its full address,
or the full code of its shader. Characters that hide or reorder text are marked there, as they are for Python code
([PYTHON-REVIEW.md](PYTHON-REVIEW.md)). Tick the layers you want, then choose:

| Button | What it does |
| --- | --- |
| **Allow ticked layers** | Adds the ticked layers to the view on screen. The other layers in the list are not allowed. |
| **Ignore** | Allows none of them. |
| **Close** | Decides nothing; the banner stays. |

- **Review again** in the banner lets you allow a layer later. Nothing is kept: a reload, or opening the link again, asks again.
- What you did not allow is also missing from links you copy and projects you save from this view.
- The page connects only to the sites on its own list. When a layer's data is on another site, the panel says so: that layer
  stays empty even if you allow it.
- A link to images of the archive, one or several together, opens them without asking: it can name only files on DANDI. If it also
  has an image of another site, that image is always left out, and the page says so. Its other layers wait as above.
- When another site shows allineate inside its own page, the panel does not let you allow anything. Open allineate in a tab of
  its own.
- A project file is checked in the same way.

## An exported label file

**Export labels (JSON)** first shows what the file records:

- the labels: the label sets with their chunks, and the outlines with their positions in the volume;
- for your labels, the **annotator name** you gave (it stands in the menu ▾ beside **Save**) and the **export time**;
- for labels loaded from a file, the provenance that came with them (the names and times recorded by whoever made them);
- version history authors, if the document has any;
- how many shapes have a **name that somebody typed**. It is free text and goes with the file as written, also with **Omit my current name**. The same holds for links and project files, so do not name a shape after a person;
- every name that stays in the file if you omit yours, with the field it is in (see below).

Then choose **Export as "your name"**, **Omit my current name** or **Cancel**. The file name carries the export time as well.

**Omit my current name** writes `anonymous` instead of the name you gave, in the records this export adds
(your labels: their provenance, the author of each shape you drew under that name, and who edited or deleted a loaded shape, also in an earlier session, issues #254 and #451), and changes nothing else. It is not an anonymous or de-identified export. Records that came with labels
loaded from a file pass through untouched, with every name in them. The notice lists each name still in the file, read from
the very file **Omit my current name** writes, with its field. The fields are those a project saved without names changes
([../project/SCHEMA.md](../project/SCHEMA.md), "Names"):

- `provenance[].annotator`: who made each loaded record (for a merged record, the author's pseudonymous id);
- `provenance[].params.identity.display_name` and `.annotator`: the display name and the original annotator that a merge
  (`allineate.merge`, issue #63) records;
- `provenance[].params.exported_annotator`: where earlier merge drafts put the original annotator;
- `version.author` and `history[].author`: the authors of the document's versions;
- `annotations[].author`: who drew each shape (a loaded file's shapes, and shapes drawn in this tab under another name);
- `annotations[].properties.records[].by` and `records[].by`: who edited or deleted a shape (issue #451), unless it is your current name, and of an
  edit `author` and `from.annotator`: who drew the shape, and who made what the edit replaced;
- `annotations[].properties.edited_by`: who edited a loaded shape last, in a file from before (issue #254), unless it is your current name;
- and, as free text that can hold a name, `provenance[].notes`.

It also says what else is kept as written: version messages (not the one a project saved without names records), the
pseudonymous author ids of a merged file, and signing records. These ids are in the names of its label sets (`<task>__<id>`) and in
the ids of its shapes (`<id>/<shape>`), and so also in a link that you copy while the file is open. For a shape that you draw in a
merged file, the page makes the id from your name, unless you omit it.

For example: you load a file by Alice that holds a merged record, trace as Bob, and omit your name. The file then has
`anonymous` for your records, and still names Alice, her author id, her display name and her original annotator name. An
export that removes every name (a separate file, with imported records marked explicitly) is not built yet: issues #121
and #129.

## A project file

**Save project** lists what the file contains before it is shared, and lets you leave out Python code and names. See
[PROJECT-FILE.md](PROJECT-FILE.md).

## Not done yet

- The notice does not show the code itself. A link's or a file's code is shown in full in the review panel of the person
  who opens it (issue #67).
- A link cannot leave out traced outlines; remove that layer first if it should not travel.

## A Neuroglancer link opened by itself

The viewer in the page is Neuroglancer. It also opens by itself, at `https://sensein.github.io/allineate/ng/index.html`, with a
Neuroglancer state after `#!`. The page checks such a link before anything in it loads. It cannot ask you about single layers
there: layers with data from another site are left out, and a custom shader is replaced by the default one. The box at the
bottom left says what was left out. **Copy link** makes links to the full page, which can ask.

| After `#!` | What happens |
|---|---|
| a state as JSON (`{"layers":[...],...}`) | it opens |
| a state in Neuroglancer's URL-safe form (`{'layers':[...]_...}`, with `'` for `"` and `_` for the comma) | it opens |
| the address of a stored state (`https://...`) | it is not fetched. The box says "the link names a state stored at ...: not loaded". Open the state in Neuroglancer yourself, and copy the link that holds all of it |
| anything else, for example a state written as Python (`True`, `(1, 2)`) | it is not loaded. The box says "the link was not loaded: the state is neither JSON nor Neuroglancer's URL-safe form of it" |

The view appears a moment after the page, once it is checked. If the page cannot check a link, it loads nothing and says so.

## Links to a dandiset or one of its images

For a dataset's own page. These links name only a public dandiset and an image in it:

| Address | What it does |
|---|---|
| `https://sensein.github.io/allineate/?data=001278` | lists the images of the dandiset |
| `...?data=001278/<path>` | opens that image, or lists the folder when the path is one |
| `...?data=001278/<version>/<path>` | the same in one version, such as `draft` or `0.250521.2344` |

Write the path as the archive shows it. Encode `&`, `#`, `%` and spaces (`%26`, `%23`, `%25`, `%20`). A plus can stay as it is. Without
a version, the latest published one is used, else the draft. Nothing else in such an address changes what is opened. The page opens in Explore, with the
list of that dandiset, and loads nothing of other datasets.

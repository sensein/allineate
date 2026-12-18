# What a shared link, a label file and a project file contain

allineate keeps your work in three kinds of things you can pass on: a copied link, an exported label file and a project
file. Each can reveal more than the picture on the screen. This page says what each one carries, and what the page tells you
before you share it (issue #76, from the security review findings L6 and M2 and its privacy section).

## A copied link

**Copy link to this view** puts the whole view into the link, after `#s=`:

- the view: position, zoom, layout, panel orientation, layer settings (opacity, shader controls) and the sidebar choices
  (subject, stain, sample, model, depth);
- the image layers (DANDI 000108 sources);
- every model layer with its run parameters (model, pyramid level, box, z planes, exposure window, image ids), so that whoever
  opens the link recomputes it in their own browser;
- **Python segmentation layers with their full code** (and the view the code ran on);
- Python annotation layers with every point;
- traced outlines with their label set, class and mode (the labels are filled again from them).

It does not carry your name, the time, labels loaded from a file, or the hidden `hwseg detections` layer.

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

**Where the link goes.** Browsers never send the part after `#` to a server: the site (GitHub Pages) and DANDI do not see it.
But the whole link stays wherever you paste it: chat logs, email, browser history, bookmarks, link shorteners. Treat a link
like the code and the view it contains.

## An exported label file

**Export labels (JSON)** first shows what the file records:

- the labels: the label sets with their chunks, and the outlines with their positions in the volume;
- for your labels, the **annotator name** typed in the tracing panel and the **export time**;
- for labels loaded from a file, the provenance that came with them (the names and times recorded by whoever made them);
- version history authors, if the document has any.

Then choose **Export as "your name"**, **Export as anonymous** (your labels are recorded with the annotator `anonymous`) or
**Cancel**. Provenance of loaded labels is kept as it was. The file name carries the export time as well.

The annotator name is kept for this browser tab only. It is no longer stored in the browser's `localStorage`, which other
sites on the same web origin can read until allineate has an origin of its own (security review M2, issue #68). A name
stored there by an earlier version is moved into the tab's session the next time you open the page.

## A project file

**Save project** lists what the file contains before it is shared, and lets you leave out Python code and names. See
[PROJECT-FILE.md](PROJECT-FILE.md).

## Not done yet

- The notice does not show the code itself. A link's or a file's code is shown in full in the review panel of the person
  who opens it (issue #67).
- A link cannot leave out traced outlines; remove that layer first if it should not travel.

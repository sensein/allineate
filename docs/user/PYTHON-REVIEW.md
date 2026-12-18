# Reviewing Python code from links and project files

A shared link or a project file can carry Python code: the code of its Python segmentation layers, and (project files) code
for the Python editor. That code was written by someone else. Nothing in it runs, and nothing is put in your editor, until
you have read it in the review panel and chosen to run it. This page explains the banner and the panel (issue #67, from the
security review finding M1).

## The banner

When a view carries Python code that has not run, a yellow banner appears above the sidebar and the viewer:

> This link carries Python for 2 layers. Nothing has run. **Review**

It never opens a dialog by itself. Until you decide, those layers stay empty (their volumes answer "waiting for approval"),
and your editor keeps your own code.

## The panel

**Review** opens the panel. It covers every piece of Python code in the view in one review:

- Each piece of code is shown in full, read-only, with line numbers as Python counts them (a lone carriage return ends a
  line for Python, so it does here too, and is marked).
- Above it: the number of lines, the size in bytes, its SHA-256, and which layers it builds. Layers whose parameters carry
  the same code are listed under one piece of code, however the link encodes them.
- Characters that can make code read differently than it runs are made visible and listed above the code:
  - bidirectional controls (RLO, LRI, PDI and the others) and zero-width or other invisible characters, shown as red
    markers such as `RLO` or `ZWSP` instead of the character itself;
  - control characters, unusual spaces, and line or paragraph separators;
  - lines longer than 160 characters (wrapped in the panel and flagged in the margin) and wide runs of spaces that could
    push code out of view;
  - other non-ASCII characters are underlined: a letter that looks like an ASCII one can hide a different name.

  The code is always shown in its logical order, left to right, so right-to-left text cannot reorder it.

Then choose:

| Button | What it does |
| --- | --- |
| **Run once** | Approves the code shown, by its SHA-256, for this page until you reload it or open another view. The layers are computed. A layer added later in the same page with exactly the same code runs too; any other code is reviewed again. Nothing is remembered: opening the link again asks again. |
| **Ignore** | Declines the code. Your editor is left as it was. The layers are renamed `... (not approved)`, stay empty, and are not asked about again in this page. **Regenerate segmentations** does not run them. **Review again** in the banner opens the panel if you change your mind. |
| **Close** | Decides nothing; the banner stays. |

For code a project file offers for the Python editor, the panel has **Put in the editor (does not run it)** and
**Discard**. Putting it in the editor replaces the code there. You still run it yourself with **Run Python on this view**.

While the panel is open, it does not change under your pointer. If more code arrives meanwhile (for example a layer added to
the view), a note below the buttons says so, but the new code is not shown and **Run once** does not approve it. **Show the
update** shows it; **Run once** then waits a second before it takes a click, so a click meant for what was there before
lands on nothing.

A layer whose "code" is not text (a number, a list, an object) is refused outright: it is never shown for review and never
runs. The panel could only show something other than what Python would be given. The layer is marked `(not approved)`,
stays empty, and is left out of copied links.

## What an approval covers

**Run once** approves a piece of code by its SHA-256, and nothing else. Each layer also carries view parameters (the
pyramid level, the box and the z range it reads). They are not part of the approval and the panel does not show them. So,
in the same page load, a layer added later with the same code but other view parameters runs without another review.
The reasoning: the code is what can do harm, and the view parameters only choose which image data the approved code
reads. Their bounds and size are checked by the shared-state checks of issue #69 (a separate pull request), not here.

Approving the code together with its view parameters would show and ask about each new region. This is an open decision
for the maintainers (review of PR #87). Until it is made, approval stays keyed on the code alone.

## Copied links

**Copy link to this view** leaves out Python layers whose code was not approved in this page (waiting or ignored), so a link
never passes on code you did not run. The banner log names the layers it left out. To keep them anyway, tick **Keep layers
whose code I did not approve in copied links** in the panel; whoever opens that link is asked again, and sees the
`(not approved)` mark in the layer name.

## When allineate is shown inside another site

If the page is framed by a page of another origin, the panel refuses to approve or to put code in the editor, and says
which site frames it: a framing page can cover parts of the panel and make you click without meaning to. Open allineate in
a tab of its own (the panel has a link) to review and run the code.

## What this does not do

- Approved code runs in the page itself, with the page's full access (it can read what the page shows and send it
  anywhere). Running link code in an isolated sandbox is planned separately (security review F1, issue #66).
- The panel shows what the code is, not what it does: read it, and run only code you trust.
- A Neuroglancer page opened on its own (`ng/index.html#!...`, without the sidebar) shows the same banner and panel, without
  the editor or copied links.

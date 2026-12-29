# Review sets and answers (`allineate.review-set` 1.0)

A review set holds labeled structures for a person to judge in the full image (issue
[#288](https://github.com/sensein/allineate/issues/288)). The page writes the answers to a second file. Both are JSON. How to
use the page is in the [user guide](../user/GUIDE.md#8-review).

| | |
|---|---|
| Reader, all checks, answers | `packages/app/src/structures/set.ts` |
| Check a file | `node scripts/check_review_set.mjs FILE` (the checks of the page; names each problem with its place) |
| Example | [packages/app/site/reviews/example.json](../../packages/app/site/reviews/example.json) |

## The set

Nobody changes a set after it was sent: the answers name the SHA-256 of its file. A new version is a new file with a higher
`set_version`.

```json
{ "schema": "allineate.review-set", "schema_version": "1.0.0",
  "id": "pilot-8", "set_version": 1, "title": "Eight places in four slabs", "created": "2026-12-23T00:00:00Z",
  "license": "CC-BY-4.0", "note": "shown on the first screen",
  "makers": { "m1": { "kind": "software", "name": "labeling program", "version": "0.1.0", "note": "" } },
  "images": {
    "slab105": { "kind": "slab", "title": "Slab 105", "dandiset": "000108", "subject": "MITU01", "session": "20211109h17m54s46",
                 "sample": "105", "stains": { "YO": ["<zarr id of each strip>"], "NN": ["..."] }, "unit": "um",
                 "voxel": [2.563, 3.625, 2.563], "strip_places": "corrected 3.4" } },
  "places": [ { "id": "4", "title": "Place 4", "image": "slab105", "stain": "YO", "axis": "z", "position": 2834.7,
                "center": [16253, 81147], "field": [8700, 15100], "windows": { "YO": [55, 8100] }, "look_at": "neutral text" } ],
  "structures": [ { "id": "4-9", "place": "4",
      "label": { "source": "ontology", "text": "dentate gyrus granule cell layer", "term": "UBERON:0005381",
                 "iri": "http://purl.obolibrary.org/obo/UBERON_0005381", "ontology": "uberon", "version": "2026-11-05" },
      "maker": "m1", "origin": "drawn", "coverage": "whole", "color": "#ff6a4d",
      "versions": [ { "version": 1, "made": "2026-12-22T00:00:00Z", "made_with": "",
          "shapes": [ { "axis": "z", "position": 2834.7, "shown": [2424.6, 3244.8], "closed": true,
                        "rings": [[[13000, 78000], [13100, 78200], [13300, 78100]]] } ] } ] } ],
  "hidden": { "4-9": { "confidence": 0.6, "evidence": "why", "doubts": "what else", "other_names": ["CA3"] } } }
```

- **Numbers** are in the `unit` of the image: `um`, or `pixel` when its size is not known. They count from the corner of the first
  voxel of level 0 (of the joined slab, for a slab). Axes are in the order z, y, x.
- **`images`** have a `kind`:
  - `slab`: a slab of DANDI:000108, by the zarr ids of its strips per stain. `strip_places` says where the strips lay when the outlines
    were made: `stated` (by the archive; also when it is missing), or `corrected` and the version (`places` in `packages/app/site/joins.json`, see
    [STRIPS.md](../models/STRIPS.md)).
  - `files`: an image of a public dandiset or a folder. `spec` is what a copied allineate link holds in `ui.image`. A section has
    `null` as the first `voxel` size when the distance between sections is not known.
  - `zarr`: an OME-Zarr of a dandiset (`dandiset`, `path`, `zarr`). It is listed, and the page can not show it yet (#242).
- **`places`** look along one `axis`. `center` and `field` (the size of the view) are the two other axes, in the order z, y, x. The
  depth is a `position`, or for sections the number of a `plane`, from 0. `windows` give black and white per stain, in the values of
  the image. `up` (`"+z"` or `"-z"` for a cut across y, else `"+y"` or `"-y"`) says which end of the upright axis is up; without it
  the axis grows downward.
- **`shapes`** lie on one plane. `rings` follow the even-odd rule, so a structure can have holes. An open line has `"closed": false`
  and one ring. `shown` is the range of depths in which the outline may be shown, dashed, beside its own plane.
- **`versions`** go up. The last one is shown.
- **`label`** is a [label record](../labels/SCHEMA.md). **`origin`** is `drawn`, `tool`, `atlas` or `model`, and the page says it.
- **`coverage`** is `whole`, or `sample` when only some of many are outlined (cells). The page then asks if the outlined ones are right.
- **`hidden`** is what the maker thought. The page shows it only after both answers for that structure. Keep `title`, `look_at` and
  `note` neutral: they are shown at once.
- **Unknown keys** are ignored.

**The slab must be the one of the set.** When a slab opens, the page compares dandiset, subject, session, sample, voxel size (within 0.5%)
and the strips of each stain. Strips that the archive lists and the page leaves out may stand in the set. If something differs, the page
says what, and the structures of that slab can not be answered: the outlines count from the corner of the joined slab, so they would lie
in the wrong place.

**So must be the places of its strips.** They differ by up to 1 mm. When they are not those of `strip_places`, the page hides the outlines,
takes no answers, and says why: even illumination has to be switched on or off, or the set has to be made again for the version that the
page has.

**What is checked.** A set comes from somebody else. All of it is shown as text. Images are named by ids of the archive, so a set
can not make the page read another site. Limits: 25 MB, 2,000 structures, 200,000 points per structure, 1,000,000 in all.

**Ways to give a set**
- a file, opened in **Review** or dropped on the page;
- a link, `#r=` and the packed set, when it is small (**More**, **Copy a link to this set**);
- a file in `packages/app/site/reviews/`, for sets that belong to the site: `?review=example`.

## The answers

```json
{ "schema": "allineate.review-answers", "schema_version": "1.0.0",
  "set": { "id": "pilot-8", "set_version": 1, "title": "...", "sha256": "..." },
  "reviewer": "name typed by the person", "started": "...", "saved": "...", "app": "allineate <commit>",
  "images": { "slab105": { "strips": { "YO": ["<zarr id>"] }, "voxel": [2.563, 3.625, 2.563] } },
  "answers": [ { "structure": "4-9", "name": "right", "outline": "off", "correct_label": null, "comment": "too far medial",
      "shown": { "version": 1, "label": { "source": "ontology", "text": "..." } }, "at": "2026-12-23T10:00:00Z",
      "judged": "2026-12-23T10:00:00Z", "commented": "2026-12-23T10:01:00Z", "changed": "2026-12-23T10:01:00Z", "seconds": 34,
      "view": { "image": "slab105", "axis": "z", "position": 2834.7, "center": [16253, 81147], "unit_per_pixel": 12, "stains": ["YO"],
                "values": "even", "strip_places": "corrected 3.4", "loaded": true, "picture_voxel": 10.25, "outlines": true },
      "earlier": [] } ],
  "open": ["ids without an answer"], "notes_seen": { "4-9": "2026-12-23T10:02:00Z" } }
```

- **`name`** is `right`, `some`, `wrong`, `not there` or `can't tell`. **`outline`** is `right`, `some`, `off`, `can't tell`, or null
  after "not there". `some` is for structures with `coverage` `sample`: some of the outlined ones. They are two questions: a person can be sure of one and not of the other.
- **`correct_label`** is a term from a list, with the version of the list, or free text. It can stand with `wrong` and `not there`.
- **`view`** and **`at`** belong to the last answer about name or outline. A comment or a name typed later does not change them. `loaded`
  is false when the picture was still getting sharper. `picture_voxel` says how sharp it was: the voxel size, in the unit of the image, of
  the finest level that was there all around the structure, or all over the view when the structure was not in it (null: none yet). `outlines` is false when they were hidden.
- **`images`** says what each image consisted of on the screen, and **`app`** which version of the page it was.
- **`judged`** is the last change of the judgment (name, outline, right name), **`commented`** of the comment, and `changed` the later of
  the two. Two copies of the answers, from two windows or a file, are joined with them: the later judgment and the later comment, each for
  itself. A change is always later than the one it replaces, also when the clock of another computer was ahead, so `judged` can be a
  little later than `at`, the time on the clock.
- **`earlier`** keeps every judgment that was replaced, or that lost when two copies were joined. A comment that
  was finished and that another window wrote over stands there as an entry with a comment and no judgment. An answer given after the
  person had opened the maker's notes has `after_notes`. `notes_seen` says when they were opened.
- **`from`** and **`comment_from`** name another person: their file was added to the answers of `reviewer`, and this judgment or this
  comment is theirs. **`comment_in`** says which window of the page wrote the comment, and **`comment_since`** since when no other window has changed it: what the window replaced
  itself in that time is not kept. **`comment_open`** marks a comment that was still being typed. Such a half comment does not go into
  `earlier`, unless it stood for two minutes: then its window was closed. Of both kinds, judgments and comments, `earlier` holds the last 50. Answers of one person never go under the name of
  another without a question: the page asks when a name is changed and when the file of somebody else is loaded, and it keeps the answers
  of each person apart.
- **`seconds`** counts while the structure was on the screen and the tab was in front. It says how long a review takes, not how good
  it is.
- The maker's notes are not in this file. The name of the person is as typed, and not checked.

Two people who answer the same set agree or not. That is agreement, never accuracy ([QA.md](../labels/QA.md)).

## Lists of terms

The search for a name uses lists of [HOMBA](https://brain-map.org/consortia/hmba/hmba-release-basal-ganglia) (Allen Institute, CC BY
4.0) and of the nervous-system part of [Uberon](https://uberon.github.io) (CC BY 3.0). They are not in this repository:
`scripts/build_terms.py` fetches the published files that `scripts/terms.lock.json` names by version and SHA-256, and writes
`terms/*.json` into the assembled site. Without the network the site has no lists, and the page takes free text.

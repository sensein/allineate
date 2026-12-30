# allineate

*allineate* (from the Italian *allineare*, to align) is a page in your browser for looking at brain images of any scale together, from
whole-brain MRI to cells, and for labeling them. It runs at **<https://sensein.group/allineate/>**: nothing to install, and no account.

- **See:** open light-sheet slabs, photos of slabs, thin sections, X-ray scans and MRI, side by side or in one place, with the same
  controls for color and brightness.
- **Annotate:** outline structures and name them from atlases and ontologies, run a model or your own Python on what you see, comment, save,
  and export labels in an [open format](docs/labels/SCHEMA.md).
- **Share:** a link opens the same view for someone else, and an expert can review the structures you labeled. Your work stays on your
  computer until you send it.

[![The front page](docs/user/img/front-page.jpg)](https://sensein.group/allineate/)

*The front page. Above: one slab of a human brain, from the whole slab down to cells. Below: the featured datasets, which are human brain
slabs, human hemispheres in X-ray, slabs on the MRI of the same brain, and macaque brain sections.*

![Slab 33 in Annotate after Auto: gray matter is brighter than white matter, brain regions are outlined in color, with the Display panel open and a 10 mm scale bar](docs/user/img/annotate-regions.jpg)

*Annotate, with slab 33 of DANDI:000108 (stain NN, after Auto). The colored outlines are brain regions found by software (brainchop) on the
MRI of this brain. No anatomist has checked them.*

The images are read piece by piece from public archives, mostly [DANDI](https://dandiarchive.org). The viewer is
[Neuroglancer](https://github.com/google/neuroglancer).

**For scientists:** [what you can do](#for-scientists) · **For developers:** [run it, test it, find your way](#for-developers)

**Status (December 2026).** Still in development: before the first release, links and saved files can stop working when formats change. No
model and no automatic label has been checked against labels made by experts. Working together in one room is planned, not built.

## For scientists

**Try it:** open <https://sensein.group/allineate/>, choose a dataset on the front page, and click **Annotate**.

| You want to | How |
|---|---|
| Look at a public dataset | choose a card on the front page, or press **Open** in any mode |
| Look at your own images | **Open**, then choose a folder or files on your computer; they are not uploaded ([guide](docs/user/GUIDE.md#open-images-on-your-computer)) |
| Compare a slab with its photo, its MRI or other stains | choose what is shown with **Views** |
| Outline a structure and name it | **Annotate**: draw, then choose a name from a list, an ontology or your own words |
| Run a model or Python on what you see | the **Run** tab in Annotate |
| Put two images of the same tissue on each other | **Align two images**, under the image, by software or by hand ([guide](docs/user/GUIDE.md#align-them-by-hand)) |
| Ask an expert to check labels | make a set of structures and send the link; it opens in **Review** ([format](docs/review/REVIEW-SET.md)) |
| Keep your work, or hand it on | **Save** gives a project file, **Export labels** a label file, **Share** a link |

**Datasets on the front page**

| Dataset | What it is |
|---|---|
| [DANDI:000108](https://dandiarchive.org/dandiset/000108) | slabs of a human brain in light-sheet microscopy, alone and on the MRI of the same brain |
| [DANDI:001278](https://dandiarchive.org/dandiset/001278) | human hemispheres in X-ray |
| [DANDI:001762](https://dandiarchive.org/dandiset/001762) | sections of a macaque brain |

**How far to trust it.** Outlines and names that come with a dataset were made by software unless the page says otherwise. Placing one image on
another is approximate; the page says how far off it is where that was measured.

The [user guide](docs/user/GUIDE.md) has every step with pictures. A problem or a wish? [Open an issue](https://github.com/sensein/allineate/issues/new).

**Models.** The **Run** tab in Annotate offers two models today: one outlines tissue, and one finds cell nuclei on a single plane. Both are
experimental, so check every result. You can also run your own Python there. Better models are being trained in
[anyzoom](https://github.com/sensein/anyzoom), which also has the image samples and the checks of models; none of its models is in the page yet.

## For developers

The page is static: TypeScript and WebGPU in the browser, with our build of Neuroglancer. There is no server; images come straight from public archives.

### Run it

```bash
npm ci --ignore-scripts                       # the build tools
bash scripts/build_neuroglancer.sh            # our Neuroglancer build (Node 22.18 or newer), once
bash scripts/assemble_pages.sh /tmp/site      # builds the page
python -m http.server -d /tmp/site 8000       # then open http://localhost:8000
```

Tests:

```bash
npm run build && npm run typecheck && npm run lint && npm test
uv sync --extra dev && uv run pytest -q
npx playwright install chromium && scripts/e2e.sh --only smoke,link_restore      # without --only: all browser tests
```

More in the [developer guide](docs/dev/GUIDE.md) and [E2E.md](docs/dev/E2E.md).

### Find your way

| Folder | What |
|---|---|
| `packages/` | the source of the page, in TypeScript, in seven parts. `packages/app/site/` has the rest of the page: HTML, styles, older JavaScript, and the list of models |
| `datasets/` | one file for each dataset on the front page, and small data files that belong to a dataset, such as light corrections |
| `src/allineate/` | the Python package: labels, merging, project files, placing slabs, light correction, level sets |
| `scripts/`, `settings/`, `pipelines/` | build, checks, deploy, and the steps that prepare data, with their settings |
| `tests/` | the Python tests, and the browser tests in `tests/browser/` |
| `types/` | type declarations for the older JavaScript |
| `docs/` | guides, label format, model cards, design decisions |

Built files are not in the repository. After a change on `main`, CI builds the site and publishes it on GitHub Pages; each pull request gets a preview.

**Good places to start**

- [ARCHITECTURE.md](docs/dev/ARCHITECTURE.md): the parts of the page and how they fit together
- [SCHEMA.md](docs/labels/SCHEMA.md): the label format, with a Python library to read and write it
- [docs/pipelines](docs/pipelines/README.md): from raw images to registered and labeled OME-Zarr
- [Roadmap](https://github.com/sensein/allineate/issues/478): what comes next, and the open issues by area

### Models in the code

The list of models is [registry.json](packages/app/site/models/registry.json); a test compares this table with it. Annotate offers both, under **Run**. Both are
experimental: neither passed every automatic check ([STATUS.md](docs/models/STATUS.md)).

| Model | Status | Task | Notes |
|---|---|---|---|
| `unet3d_tissue` | experimental | tissue (all 15 stains) | 3-D U-Net trained on rule-made labels, run with ONNX Runtime Web. A draft: it agrees with rule-made labels, not with human truth. Gates not run. Weights from Hugging Face, hash-checked. |
| `synth_det2d` | experimental | nuclei (YO, NN), single planes | Detector trained on synthetic data only (#157), run with ONNX Runtime Web, each plane on its own. On public labeled light-sheet data it finds cells, but its masks are too small; read it as detections. By eye, it marks most of the bright cells at two places of slab 99 (NN), but only a small part of the nuclei in an area of slab 33 (YO). The number it finds depends on how the area is cut into tiles, so it is not a cell count ([#688](https://github.com/sensein/allineate/issues/688)). Gates not run. |

### Contribute

[CONTRIBUTING.md](CONTRIBUTING.md) is for people and agents. Changes go through pull requests with tests and a review. Rebase the branch, or use
"Update branch", right before merging, so that the tests ran on what goes in ([DEPLOY.md](docs/dev/DEPLOY.md)).

## License, credits and citation

The code is under the [Apache License 2.0](LICENSE). Images, atlases and models have their own licenses. The **About** button on the page lists
all of them, with the people, the papers and the software ([credits.json](packages/app/site/credits.json)). To cite allineate, use
[CITATION.cff](CITATION.cff).

This work was supported by the National Institutes of Health awards R24MH117295 (DANDI), UM1MH134812 (BICAN), UM1NS132358
(LINC), and U24MH136628 (BBQS).

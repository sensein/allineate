# End-to-end tests: where they run and how to run them

Issue #5. The end-to-end tests are the `demo/test/*_test.mjs` scripts: each drives the assembled site in headless Chromium
through Playwright, with software WebGPU (SwiftShader), and exits nonzero on a failure. They run in four places.

| Where | What runs | Command |
| ----- | --------- | ------- |
| CI, every PR and push to `main` | the tests named in the `e2e_shards` jobs of `.github/workflows/ci.yml`, in parallel shards (plus the node-only ones in the `js` job) | automatic |
| Slurm or a workstation | every test, CI and Slurm-only, in a fixed order with a summary | `scripts/e2e.sh`, `sbatch scripts/slurm/e2e.sbatch` |
| Nightly, against the deployed site | the tests that support a live URL (today `smoke`, `archive_lists` and `ontology_answers`) | `.github/workflows/live-check.yml` |
| An ORCD GPU node | timings with hardware WebGPU | `sbatch scripts/slurm/gpu_bench.sbatch` |

## Set up once

```bash
npm ci --ignore-scripts && npx playwright install chromium   # Node 22; on a cluster see "Dev loop" in ARCHITECTURE.md
bash scripts/build_neuroglancer.sh                           # the pinned Neuroglancer build in build/ng-dist (or reuse one: NG_DIST=...)
```

On ORCD, install the npm packages in a directory outside the checkout and link `node_modules` (ARCHITECTURE.md, "Dev
loop"), keep the Playwright browsers in a shared directory (`PLAYWRIGHT_BROWSERS_PATH`), and point `NG_DIST` at an existing
Neuroglancer build instead of building one per checkout. Run suites in batch jobs, not on a login node.

## `scripts/e2e.sh`

```bash
scripts/e2e.sh                      # assemble the site, run every test (smoke first, then by name), summary, exit 1 on a failure
scripts/e2e.sh --list               # name, where it runs (ci | slurm-only), its shard of CI, live support, reason
scripts/e2e.sh --shard 5            # the tests of one shard of CI, with the settings they have there
scripts/e2e.sh --only smoke,trace   # a subset, in the same fixed order
scripts/e2e.sh --all                # also the manual diagnostics (see below)
scripts/e2e.sh --live https://sensein.github.io/allineate/   # the live-capable tests against a deployed site; builds nothing
scripts/e2e.sh --live local         # the same against the local tree, assembled and served on 127.0.0.1
scripts/e2e.sh --serve              # assemble and serve the local tree to look at it in a browser
sbatch scripts/slurm/e2e.sbatch [same options]   # on a CPU node; E2E_LOG_DIR (default $HWSEG_WORK/logs) holds the results
```

Options: `--site DIR` (an assembled tree, skips assembly), `--ng-dist DIR` (default `$NG_DIST`, else `build/ng-dist`,
built from the pinned commit if missing), `--out DIR` (default: a new directory under `$TMPDIR`; never inside the
checkout), `--timeout SEC` per test (default 2400), `--keep-site`.

In CI each test step has a time limit of its own (issue #95): every e2e shard preloads `demo/test/watchdog.mjs` into every
node process (`NODE_OPTIONS=--import=...`), which stops a `demo/test/*_test.mjs` still running after `E2E_TEST_MINUTES`
(default 20, 12 for the runtime test; 0 turns it off) with exit status 124 and a line naming the test. A test that hangs
late in its shard is stopped earlier, 28 minutes after the shard began (`E2E_JOB_ENDS`): the job itself ends after 30, and
would not say which test it was. With `scripts/e2e.sh --shard`, `E2E_TEST_MINUTES` set by hand wins over the value in `ci.yml`.
To use it outside CI:
`NODE_OPTIONS=--import=$PWD/demo/test/watchdog.mjs node demo/test/smoke_test.mjs`. The `js` job runs its self-test,
`demo/test/watchdog_test.mjs` (no browser, seconds).

The same preload puts a time limit on every Playwright call (`demo/test/guard.mjs`, issue #184): `page.evaluate`,
`frame.evaluate`, clicks, mouse and keyboard, screenshots, `waitForFunction` and the rest, and closing a page, context or
browser. `E2E_CALL_TIMEOUT_S` (default 90) is the limit; a call with a `timeout` option of its own keeps it plus 10 s.
Calls that legitimately take minutes (Python and model runs, Pyodide / onnxruntime first loads, dynamic `import()`; the
`SLOW` pattern in `guard.mjs`, matched on the code of the call) get `E2E_SLOW_CALL_TIMEOUT_S` (default 1800, the 30 min the tests allow a model run) instead.
`E2E_CALL_TIMEOUT_S=0` turns the limit off; a value that is not a number stops the test at start. Locator `evaluate`,
`evaluateAll` and `boundingBox`, `waitForEvent` and element handles are covered; `launchPersistentContext`, `connect` and
`connectOverCDP` are not, and a test that uses them gets a warning. `browser.close()` and `context.close()` are different: headless Chromium sometimes stalls in teardown after every check has passed, so
`E2E_CLOSE_TIMEOUT_S` (default 20) bounds them, and on expiry the guard prints a `WARN`, kills that browser's own processes (recorded at launch; another browser of the test is left alone) and
goes on (no failure, no retry). Messages show selectors and the URL origin, never what
is filled or typed. A call that has not settled by then rejects with `E2E-TIMEOUT page.evaluate(...) did not return within 90 s ...; last
check: PASS <name>`, so the step is named instead of the job hanging until the watchdog. The first time a page hangs,
the last check, the browser console tail and a screenshot (`hang-*.png` in `SHOT_DIR`, if the page still answers) are
printed; later calls on that page fail at once. When the watchdog's `E2E_TEST_MINUTES` expires, or `timeout` sends SIGTERM,
the same report is printed before the exit. `scripts/e2e.sh` preloads the watchdog itself, and runs a test once more when
its log names an `E2E-TIMEOUT` and no check failed for another reason (a `RETRIED` line, in the summary and in
`$GITHUB_STEP_SUMMARY`, a `retried` column in `summary.tsv` and the final count). Never retried: a check that failed for another
reason, exit 124 / 137, a `STOPPED` line (the watchdog), a timeout that was swallowed and then followed by another error.
`E2E_RETRY=0` turns the retry off; `live-check.yml` sets it, so a hang on the deployed site is reported as it is. Self-tests: the `js` job's
`watchdog_test.mjs` (a stand-in class) and, with a real Chromium, `node demo/test/guard_selftest.mjs`.

The output directory holds `<test>.log`, `<test>/` (screenshots), `<test>.json` (check results, for tests that write one)
and `summary.tsv` (test, PASS / FAIL / TIMEOUT, exit code, seconds, class). Tests are found by glob, so a new test runs
without editing the script. Each test gets these variables, and the rest of the environment is passed through (so
`STAINS=YO PS=150 scripts/e2e.sh --only py_demos` narrows the Python demos):

| Variable | Value |
| -------- | ----- |
| `SITE` | the assembled tree (not set in `--live URL` mode) |
| `LIVE` | the site URL, in `--live` mode only |
| `PORT` | a port for the test's own server, distinct per test and per Slurm job |
| `SHOT_DIR` | the test's screenshot directory |
| `RESULT_JSON` | where to write `{"checks": [{"name": ..., "ok": ...}]}`: check names and results only, never page output |
| `DEMO_ROOT` | `demo/` of the checkout (for tests that serve the modules directly) |

## Adding a test

1. Name it `demo/test/<name>_test.mjs`; read `SITE` and `PORT`, write screenshots to `SHOT_DIR`, exit nonzero on a failure.
2. Either add a step to the `e2e_shards` job in `.github/workflows/ci.yml` (`run: node demo/test/<name>_test.mjs`, with
   `if: matrix.shard == <k>`: pick the shard that took the least time in a recent run), or add a line
   `<name> <reason>` to `demo/test/slurm-only.txt` (too slow for CI, needs a GPU, needs network access CI lacks, ...). A
   reason that starts with `manual:` marks a diagnostic without a pass/fail verdict: `scripts/e2e.sh` runs it only with
   `--all` or `--only`.
3. `tests/test_e2e_coverage.py` (in the Python CI job) fails until the test is in exactly one of the two places, and checks
   that `scripts/e2e.sh --list` agrees.
4. The bare address shows the front page (issue #289), which does not start the app: open `?app=explore` for Explore.
5. To have the nightly check run it against the deployed site too, read `LIVE` (load pages only; never write to the site)
   and write `RESULT_JSON`, so a failure issue can name the failing checks.

The tests listed as manual today are the pilot diagnostics (`ng_auto`, `ng_bridge`, `py_bridge`, `shell`, `shell_link`: they
print results for a person to read), `nd_bridge` (a retired Neurodesk model whose weights fetch from Hugging Face fails
in headless Chromium on ORCD with HTTP 405) and `onnx_parity` (the U-Net export against PyTorch, issue #15: the weights
are on Hugging Face, but the PyTorch references are not hosted). The reasons are in `demo/test/slurm-only.txt`. `ng_link`,
whose pilot `viewer.html` was gone, was deleted with the pilot archive (#7). `onnx_csp` runs in CI since #109, against a
small committed reference (`demo/test/onnx_csp/`); it gets the U-Net's weights from `WEIGHTS` (a directory holding the
registry's files; CI restores it from its cache, keyed by the file's SHA-256), and without it downloads them once into
`build/weights-cache` (`WEIGHTS_CACHE`) with Node, checked by size and SHA-256 (`scripts/fetch_weights.mjs`), so it also
runs where headless Chromium cannot reach the Hub.

## Answers from a record

Issue #414. Small answers of other services come from a record in the browser tests, so that a busy service fails no test. `watchCsp` sees
to it, on every context a test opens. Image data and what describes them still come from the archive.

| What the page asks | Answer in the tests |
| ------------------ | ------------------- |
| The data archive: a list of files for each strip, for the note on missing parts | `demo/test/archive_lists.json` (`archive_lists.mjs`; a test without `watchCsp` calls `recordedLists(browser)`) |
| The ontology service: terms for a label, and the release of each ontology | `demo/test/ontology_answers.json` (`ontology_stub.mjs`) |
| The DANDI API: the files of a dandiset | an empty list (`dandi_api_stub.mjs`) |

- **A test opens a strip that is not in the record:** the archive is asked, and the last lines of the test (`LISTS ...`) name the strip and
  the command that records it.
- **Every night** `archive_lists_test.mjs` and `ontology_answers_test.mjs` compare the records with the real services. If one finds a difference,
  look at the service first. Write the record again only when a person agrees that the service has changed: the same script with `--write`.

## Shards

Issue #182. CI runs the tests in twelve parallel jobs, `End-to-end shard <k>/12` (job `e2e_shards`, a matrix). Each shard
downloads the build job's site artifact, installs Playwright (about 20 s) and runs the test steps whose
`if: matrix.shard == <k>` names it. `ci.yml` is the only list of them, and this prints it:

```bash
scripts/e2e.sh --list              # every test with its shard
scripts/e2e.sh --list --shard 5    # the tests of one shard
```

The job page of a run shows how long each step took. The longest shard sets the length of a run.
`fail-fast` is off, so every shard reports and one run shows every failing test. Screenshots are uploaded per shard
(`e2e-screenshots-<k>`). The job `e2e`, `End-to-end (Playwright, software WebGPU)`, sums the shards up under the old
check name. It fails if any shard failed, was cancelled or did not run. `tests/test_ci_workflows.py` checks that every
CI test is in exactly one shard and that every shard has tests. When a shard grows past the others, move a test.

### When they are skipped

- **In a pull request that touches nothing the page is made of or tested with** (issue #414). `scripts/ci_browser_tests.py` names
  the files that are safe: texts and pictures in `docs/`, the sketches in `docs/design/`, `README.md`, `CONTRIBUTING.md`, the tests in
  Python, and the Python in `src/hwseg/` that the site does not use. Everything else, a new kind of file too, runs every test.
  - The site is still built, and the Python and JavaScript jobs run.
  - `main` runs every test before it publishes such a change: the run that skipped them does not count as passed in full.
  - To run them all the same: **Run workflow** (CI) on the branch.
  - The list is checked by every other run: it deletes these files before it builds the site and before it tests it. A test
    that needs one of them fails there. Then take the file off the list.
- **On `main`, when the merged tree already passed in full** on its pull request run (docs/dev/DEPLOY.md, "Skipping a tree that already
  passed"), with the Python and JavaScript jobs. That is why to rebase right before merging.

## The nightly live check

`.github/workflows/live-check.yml` runs at 05:17 UTC and on demand: `scripts/e2e.sh --live https://sensein.github.io/allineate/`.
Today that is the smoke test, and `archive_lists` and `ontology_answers` ("Answers from a record" above). The smoke test: the page
loads, the service worker controls it, the Neuroglancer hook is ready, the sidebar has choices and an image layer, the Python
self-test passes, the hello demo and the blob demo (`03_blobs.py`, through the Python panel as a visitor runs it) finish on the
default view, a link that names the retired model `hier_regions` opens with it and runs it on a small view, and no page error or
failed request appears. It only reads: it loads pages and runs models in the browser.

If a check fails, the job fails and opens an issue titled "Nightly live-site check is failing", or comments on the open one.
The text comes from `scripts/live_check_issue.py`: the run link and the names of the failing tests and checks, reduced to
plain words. It never quotes logs or page output, so text the page can influence cannot add Markdown, links or @-mentions
(security review #26, L4 / F10; `tests/test_live_check_issue.py`). The logs and screenshots are in the run's `live-check`
artifact. The project-file round trip named in issue #5 is checked in CI (`project_test.mjs`), not by the live check.

## Real-GPU recipe (ORCD)

```bash
export HWSEG_ALLOC_GUARD=~/.orcd-jobs/orcd_alloc_guard.py NG_DIST=... PLAYWRIGHT_BROWSERS_PATH=... E2E_LOG_DIR=...
sbatch scripts/slurm/gpu_bench.sbatch                                         # an RTX PRO 6000 (mit_preemptable)
sbatch -p mit_normal_gpu --gres=gpu:h100:1 scripts/slurm/gpu_bench.sbatch     # another GPU type
```

The job runs the allocation guard first and stops if it refuses (some nodes lack device confinement or a working driver:
resubmit with another GPU type or `--exclude` that node; never bypass the guard). In December 2026 the guard refused the L40S
nodes it was tried on and passed on RTX PRO 6000 nodes. Then, in headless Chromium with hardware WebGPU (Dawn over
Vulkan), it measures:

1. `gpu_time.json`, from `scripts/model_gates/gpu_time.mjs hw` (the time gate of issue #6): GPU compute and readback per view
   of each menu model with a gate report, at every zoom of its band, on synthetic data with the gate's standard view
   (1600 x 900 px panel, 9 planes). Not included: streaming chunks, the exposure program, labeling, drawing.
2. `hier_gputest.log`, from `demo/test/hier_gputest.mjs hw`: the hierarchical programs on the GPU against the Python golden
   (pass / fail) and the milliseconds of each program on its golden crop.
3. `e2e/smoke.json`, from the smoke test with `WEBGPU=hw`: the whole page as a visitor uses it, with the wall time of the
   blob demo (Pyodide on the CPU) and of the `hier_regions` run on the small view (streaming from DANDI included), and the
   adapter the page got; a check fails if it is not a hardware adapter.

The summary at the end of `gpu-bench-<job>.log` lists the slowest view per model, the program times and the smoke timings.

Measured on 2026-12-17, NVIDIA RTX PRO 6000 Blackwell Server Edition (driver 620.70), Playwright 1.49.1 (Chromium 1148):

- `gpu_time`, slowest view per model (seconds, at um per screen px): fable_blobs_v2 3.5 (12), fable_vessels_v2 5.4 (12),
  regions 0.06 (64), hier_cells 81 (6), hier_vessels 74 (6), hier_regions 3.2 (4). One failure: hier_vessels at 2 um/px,
  "Array buffer allocation failed" in the page.
- `hier_gputest`: pass; hier_cells 103 ms, hier_vessels 56 ms, hier_regions 292 ms.
- Smoke test with `WEBGPU=hw`: 11 of 11 checks, 23 s in all; blob demo 1.4 s; hier_regions on the small view 4.1 s
  (SwiftShader on a CPU node: 7 to 9 s).

The `gpu_time` views take about twice as long as the H100 numbers in `docs/models/gates/gpu_time.json` (Chromium 1255), so on
this GPU hier_cells and hier_vessels exceed the 60 s per-view budget of issue #6 at 6 um/px.

## Limits

- `hier_gputest.mjs`, `hier_seg_test.mjs` and `gputest.mjs` listen on fixed ports (8124, 8125, 8123): two jobs running them on
  the same node at the same moment collide.
- `--live` runs only tests that read `LIVE`; the other tests need the local tree.
- A Neuroglancer build given with `--ng-dist` or `NG_DIST` is trusted to be the pinned commit; nothing checks it.

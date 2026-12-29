# Pinned build inputs, and how to bump them

Issue #75 (security review #26, `docs/security/REVIEW.md` L4 and L5). What CI runs and builds is fixed by commit SHAs,
lock files and checksums, so a moved tag or a new upstream release cannot change it silently. `tests/test_ci_pins.py`
checks the forms below.

- **GitHub Actions**: `uses: owner/repo@<40-character commit SHA> # vX.Y.Z` in `.github/workflows/*.yml`. Dependabot
  (`github-actions`, weekly) bumps them and updates the SHA and the comment.
- **npm packages of the workspace**: `package-lock.json`, installed with `npm ci --ignore-scripts`. Dependabot (`npm`,
  weekly).
- **Python packages**: `uv.lock`, installed with `uv sync --locked`, which fails if the lock is stale. Dependabot (`uv`,
  weekly); by hand `uv lock --upgrade-package <name>`.
- **uv itself**: the `version:` of `astral-sh/setup-uv` in `ci.yml`, checked against the SHA-256 that setup-uv ships.
  Bumped by hand, together with setup-uv.
- **Neuroglancer**: `NG_COMMIT` in `scripts/build_neuroglancer.sh`, a full commit SHA, set nowhere else. Bumped by hand,
  on a schedule (below).

All Dependabot updates wait 7 days after a release (`cooldown`), and CI runs on each of their pull requests.

## GitHub Actions

To pin an action by hand, look the tag up with plain git (no API call):

```bash
git ls-remote https://github.com/actions/checkout 'refs/tags/v4.4.0*'
```

A line ending in `^{}` means the tag is annotated: pin the SHA on that line, which is the commit. Without one, the tag
points at the commit directly. Write the version after the SHA: `uses: actions/checkout@<sha> # v4.4.0`.

### actions/checkout and the job token

Every checkout sets `persist-credentials: false` (`tests/test_ci_workflows.py`), so no later step (npm install scripts,
build tools) finds the job's token. Checked against v7.0.1 for #104, the version Dependabot's #139 moves to. From v6
on, checkout no longer writes a persisted token into `.git/config`: it writes it to
`$RUNNER_TEMP/git-credentials-<uuid>.config` and points `.git/config` at that file with an `includeIf` entry. With
`persist-credentials: false` it still uses the token for the fetch, then removes the entry, the HTTP extra header and
the file in a `finally` block (`removeToken` in `src/git-auth-helper.ts`, called from `src/git-source-provider.ts`), so
the setting keeps working as before. Since a persisted token would now sit in `RUNNER_TEMP`, where several jobs collect
files for their artifacts, no upload takes the whole of `RUNNER_TEMP` (`tests/test_ci_pins.py`).

v7.0.0 also refuses to check out fork pull request code in `workflow_run` and `pull_request_target` runs unless
`allow-unsafe-pr-checkout: true` is set. `pr-preview.yml` (a `workflow_run` workflow) checks out `ref: main` only and
acts only on runs of this repository's branches, so the check does not stop it. No checkout sets the opt-in, and a test
keeps it that way.

## Python

`uv sync --locked --extra dev --group onnx --no-install-project` installs the exact versions and hashes in `uv.lock`;
torch comes from the PyTorch CPU index named in `pyproject.toml` (`[tool.uv.sources]`), as `torch==<version>+cpu` for
Linux. The `onnx` dependency group (onnx, onnxruntime, onnxscript, exact versions in `pyproject.toml`) is for the ONNX
export parity test (#12), which CI runs with `ALLINEATE_REQUIRE_ONNX=1` so that it fails instead of skipping without them.
The package itself is not built in CI, because its build backend (hatchling) is not in the lock; the tests import it
from `src/` (`PYTHONPATH`). After changing dependencies in `pyproject.toml`, run `uv lock` and commit `uv.lock`.

setup-uv checks the uv download against checksums it ships with (`require-checksums: true`). It only knows uv versions
released before it, so bump setup-uv first (or pass the release's SHA-256 as `checksum:`) when moving to a newer uv.

setup-uv's Actions cache is off (`enable-cache: false`, #104). By default (`auto`) setup-uv restores and saves uv's
download cache on GitHub-hosted runners, under a key made of the runner, the Python version and a hash of the lock file:
all of it predictable. Any job of a run on `main` can write a cache entry (review of #82), so without this setting the
Python job of a run that deploys would install whatever an earlier job had saved under that key. Every run now
downloads the locked distributions afresh (about 300 MB, most of it CPU torch) and uv checks each against the hashes in
`uv.lock`. The other caches:

- setup-python caches nothing (no `cache:` input).
- setup-node keeps its npm cache in the `js`, e2e and live-check jobs. npm checks each package against the integrity
  hash in `package-lock.json`, also when it comes from the cache. The `build` job, whose site is deployed, restores no
  npm cache.
- The Neuroglancer build cache is restored in pull request runs only (`docs/dev/DEPLOY.md`).
- If the real-weights CSP test's weights cache lands (#109), it is keyed by the SHA-256 the registry pins, and
  `fetch_weights.mjs` checks the size and SHA-256 of whatever the cache restored, downloading again on a
  mismatch. An entry another job wrote can cost a download, but it is never used. No other `actions/cache` entry is
  allowed.

`tests/test_ci_pins.py` checks these settings.

## Neuroglancer

`scripts/build_neuroglancer.sh` fetches exactly the pinned commit and checks it out over the build checkout
(`checkout --force`, then `git clean`, so an earlier run's patches and untracked files go). It checks
`git rev-parse HEAD` against the full SHA and that no tracked file is modified, and only then patches, installs and
builds: `annotation-to-json.patch`, `no-eval.patch`, `zarr3-jpegxl.patch`, `scale-bar.patch`,
`server-error-retry.patch` and `dropped-requests.patch` to the source, `npm ci --ignore-scripts`,
`numcodecs-no-eval.patch` to the installed numcodecs, `no_eval_test.mjs`, `npm run build`, `check_ng_eval.mjs`
(`docs/dev/ARCHITECTURE.md`, "Neuroglancer without code from strings"). It refuses a short SHA, a tag or a branch name.
`--fetch-only` stops after the checks; the CI `build` job uses it to key the build cache on the commit, Neuroglancer's
`package-lock.json`, the build script and `scripts/neuroglancer/` (and restores that cache in pull request runs only,
`docs/dev/DEPLOY.md`).

**Bump the pin regularly**: Neuroglancer parses untrusted state from shared links (REVIEW.md M3), so upstream fixes
matter. Dependabot cannot see this pin. Check once a month, and soon after a Neuroglancer release that fixes a security
or state-parsing bug:

```bash
git ls-remote https://github.com/google/neuroglancer refs/heads/master     # the newest commit
NG_COMMIT=<full sha> NG_SRC=/tmp/ng-src bash scripts/build_neuroglancer.sh  # build it (NG_COMMIT overrides the pin)
scripts/e2e.sh --ng-dist build/ng-dist                                     # every end-to-end test against it
```

The build stops if a patch in `scripts/neuroglancer/` does not apply to the new commit: move each one there
(`git apply -3`, resolve, and write `git diff <pin>` back under the note at the top of the patch). If the build and the
tests pass, change the one `NG_COMMIT=` line in the script and open a pull request; CI rebuilds, since the key
changes.

### Weekly test

`.github/workflows/upstream.yml` does this once a week (Monday, 03:23 UTC) with Neuroglancer's newest commit, and by hand
(**Actions**, **Newest Neuroglancer**, **Run workflow**). It applies the patches, runs the byte checks, builds the site and runs every
browser test of CI against it. The live site is not touched, and nothing is written to Neuroglancer's repository.

- **Something fails:** the issue "Weekly test: allineate with the newest Neuroglancer" says which patch, check or browser test, and
  links the Neuroglancer commits since the last good run. There is one such issue. It gets a new text each week, and is closed when
  all is well.
- **All is well:** a pull request from the branch `neuroglancer-pin` proposes the new pin. Close and reopen it to start CI, read what
  is new in Neuroglancer, then merge it. The workflow never merges. Once somebody has pushed to that branch, the workflow leaves it alone.
- **An upstream pull request we depend on:** run it by hand with `pull/<number>`, and name our patch that does the same under "Patches to
  leave out", for example `pull/1082` and `zarr3-jpegxl.patch`. The result is in the summary of the run only.

The jobs that build and test run code nobody here has read yet. They have a read-only token, no secrets and no cache, and run no install
scripts. The job that writes the issue only reads their results: names of steps it knows, and test names reduced to plain words. The job
that proposes the pin is the only one in this repository that may write to it. It checks out nothing.

What that unread code leaves behind can not reach the live site, for two reasons. Keep both:

- The job on main that builds the live site builds Neuroglancer afresh. It never takes the build from a cache.
- The model weights are checked against their SHA-256, wherever they come from.

A green result comes from jobs that run the unread code, so it is a hint and no proof. Whoever merges the new pin reads what is new first.

A new patch in `scripts/neuroglancer/` needs a line here on its state upstream: a link, or the reason it stays with us.

| Patch | State upstream |
| --- | --- |
| `annotation-to-json.patch` | not proposed yet (#311) |
| `no-eval.patch` | not proposed yet (#311) |
| `numcodecs-no-eval.patch` | not proposed yet; it belongs to numcodecs.js, not to Neuroglancer (#108) |
| `zarr3-jpegxl.patch` | the codec itself is in [pull request 1082](https://github.com/google/neuroglancer/pull/1082); the checks of damaged and wrong images are ours |
| `scale-bar.patch` | not proposed yet (#311); upstream can have a light background too |
| `server-error-retry.patch` | not proposed yet; the branch `fix/retry-server-errors` of our fork is ready (#458). The rule that leaves out the page's own site stays with us |
| `dropped-requests.patch` | ours: it tells this site's own service worker which requests are not needed any more (#279) |

Our fork is [sensein/neuroglancer](https://github.com/sensein/neuroglancer), with one branch for each fix. Nothing is sent to Neuroglancer before the
project lead has said yes to it ([#458](https://github.com/sensein/allineate/issues/458)). The build does not use the fork yet: it takes the pinned commit and the patches above.

### What an unchanged Neuroglancer does not do

Tried or read in the code in December 2026. Look again when the pin moves.

| Limit | What we do |
| --- | --- |
| It does not read the `scene` of OME-Zarr 0.6 | Neuroglancer scenes, with the place of each image as a matrix ([#412](https://github.com/sensein/allineate/issues/412#issuecomment-8099675795)) |
| It takes no names or colors from OME-Zarr label images | Colors go into the scene. Names go into a `segment_properties` source ([#419](https://github.com/sensein/allineate/issues/419#issuecomment-8124039371)) |
| It does not show JPEG photos | A small Zarr copy ([#412](https://github.com/sensein/allineate/issues/412#issuecomment-8099675795)) |
| It does not read JPEG XL in Zarr v3, which the sections of DANDI:001762 use | `zarr3-jpegxl.patch` |
| It cannot apply a light correction. As a layer on top it is fine for NN, but YO gets dark patches | The page applies it ([#412](https://github.com/sensein/allineate/issues/412#issuecomment-8099675795)) |
| It drops fields that it does not know when it saves a scene | The file in the dataset stays the original ([#412](https://github.com/sensein/allineate/issues/412#issuecomment-8099675795)) |
| It asks for each chunk by itself, and for the index of each shard | Shards lower the number of objects, not of requests. Deeper chunks lower the requests |

### Building without install scripts

`npm ci --ignore-scripts` gives the same Neuroglancer. Tried on the pinned commit for issue #75: built twice at the same
path, once with install scripts and once without, the outputs were byte-identical, source maps included. A second build
without scripts was identical too, so the build is deterministic at a fixed path. (Builds made in different directories
differ only in the content hashes of the chunk file names.) The CI end-to-end tests pass on the build without scripts,
and so does the patched build (#94, #95), whose checks run after the install.

Seven packages in Neuroglancer's dependency tree have install scripts. None of them matters for the client build:

- `@playwright/browser-chromium` (dev): downloads a Chromium for Neuroglancer's own tests.
- `esbuild` and `unrs-resolver` (dev): check their native binaries, which come as optional platform packages anyway.
- `msgpackr-extract` (optional): a native speed-up for msgpackr, which falls back to JavaScript without it.
- `msw` (dev): copies its mock service worker into a configured directory.
- `core-js`: prints a funding banner.
- `fsevents` (optional): macOS only.
- The root package's `prepare` script does nothing at the top level (`--if-not-toplevel`).

So `scripts/build_neuroglancer.sh` uses `--ignore-scripts`. Third-party code still runs: `npm run build` runs
Neuroglancer's build tools and their dependencies. That is why the build belongs in a job without a write token (#72).

## Runner image and Python interpreter: a decision for the maintainer

#104 asks whether to pin these two. Neither is pinned today, and this section records the choice rather than making it.
In the CI runs of December 21, 2026, `runs-on: ubuntu-latest` gave the `ubuntu-26.04` image in every job, and
`python-version: "3.12"` gave CPython 3.12.16 (both are printed at the top of each job's log).

- **Runner image.** Option: name the image (`runs-on: ubuntu-26.04`, which is what `ubuntu-latest` runs now) in every
  job of the three workflows, and bump it by hand; a test would check that the jobs agree and that none says `-latest`.
  - For: a move of `ubuntu-latest` to the next Ubuntu release then happens in a pull request of its own. That move
    changes the system libraries that the locked Playwright's Chromium uses, and the software WebGPU renderer the e2e
    tests use.
  - Against: one more pin, which Dependabot does not bump. GitHub retires old images on a published schedule, and a
    pinned job then fails with a clear message. The image's own packages still change weekly either way.
- **Python.** Option: keep `"3.12"` (the newest patch).
  - For: 3.12 receives security fixes only, so a new patch changes little and brings those fixes. Every package comes
    from `uv.lock`, and the log names the patch. (3.12.1 is known to fail the `hwseg.train` CLI test, see the comment in
    `ci.yml`.)
  - Against: pinning an exact patch (`"3.12.16"`) would make the interpreter reproducible, but it needs a hand bump for
    each security release, because Dependabot does not update `python-version`.

Recommendation: name the image, and keep the Python patch floating. Either change is a one-line edit per job.

## Not pinned here

- The runner image (`ubuntu-latest`) and its system libraries, which Chromium uses (see the decision above).
- The Python interpreter: `actions/setup-python` gives the newest 3.12 patch release (see the decision above).
- The Chromium that Playwright downloads: its version follows the locked `playwright` package, from Microsoft's CDN.
- A Neuroglancer build passed to `scripts/e2e.sh` with `--ng-dist` / `NG_DIST` is trusted to be the pinned commit.

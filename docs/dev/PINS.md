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

## Python

`uv sync --locked --extra dev --group onnx --no-install-project` installs the exact versions and hashes in `uv.lock`;
torch comes from the PyTorch CPU index named in `pyproject.toml` (`[tool.uv.sources]`), as `torch==<version>+cpu` for
Linux. The `onnx` dependency group (onnx, onnxruntime, onnxscript, exact versions in `pyproject.toml`) is for the ONNX
export parity test (#12), which CI runs with `HWSEG_REQUIRE_ONNX=1` so that it fails instead of skipping without them.
The package itself is not built in CI, because its build backend (hatchling) is not in the lock; the tests import it
from `src/` (`PYTHONPATH`). After changing dependencies in `pyproject.toml`, run `uv lock` and commit `uv.lock`.

setup-uv checks the uv download against checksums it ships with (`require-checksums: true`). It only knows uv versions
released before it, so bump setup-uv first (or pass the release's SHA-256 as `checksum:`) when moving to a newer uv.

## Neuroglancer

`scripts/build_neuroglancer.sh` fetches exactly the pinned commit and checks it out over the build checkout
(`checkout --force`, then `git clean`, so an earlier run's patches and untracked files go). It checks
`git rev-parse HEAD` against the full SHA and that no tracked file is modified, and only then patches, installs and
builds: `annotation-to-json.patch` and `no-eval.patch` to the source, `npm ci --ignore-scripts`,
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

## Not pinned here

- The runner image (`ubuntu-latest`) and the apt packages that `npx playwright install --with-deps` installs.
- The Python interpreter: `actions/setup-python` gives the newest 3.12 patch release.
- The Chromium that Playwright downloads: its version follows the locked `playwright` package, from Microsoft's CDN.
- A Neuroglancer build passed to `scripts/e2e.sh` with `--ng-dist` / `NG_DIST` is trusted to be the pinned commit.

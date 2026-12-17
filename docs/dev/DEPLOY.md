# Building and deploying the site

The live site, https://sensein.github.io/allineate/, is deployed by GitHub Actions (`.github/workflows/ci.yml`) from `main`.
Nothing pushes a `gh-pages` branch any more.

## One-time setting (needs a person with admin rights)

When this change reaches `main`, a repository admin must switch the Pages source:

1. **Settings > Pages > Build and deployment > Source: "GitHub Actions"** (it was "Deploy from a branch", `gh-pages`).
2. **Settings > Environments > github-pages > Deployment branches and tags**: check that `main` is the only branch allowed.
   GitHub normally sets this rule for the default branch when the source becomes "GitHub Actions"; if the environment
   still allows only `gh-pages` (left from the branch deployment), replace it with `main`, or the deploy job is refused
   ("not allowed to deploy to github-pages due to environment protection rules").
3. Re-run the CI workflow on `main` (Actions > CI > Run workflow, branch `main`) or push to `main`, then check that the
   deploy job succeeded and that the nightly live check (`live-check.yml`, or Run workflow by hand) passes.

Until step 1 is done, expect the deploy job to fail: with a branch source, Pages accepts deployments only from that branch
unless the environment's rules say otherwise. The site then keeps serving the last `gh-pages` commit. After the switch,
the `gh-pages` branch is no longer served and can be deleted.

## What CI does

- **`build`** (`contents: read`): builds Neuroglancer at the pinned commit (`scripts/build_neuroglancer.sh`, which runs
  `npm ci` with install scripts, i.e. third-party code), assembles the site (`scripts/assemble_pages.sh`), uploads it as
  the `github-pages` artifact with `actions/upload-pages-artifact`, and prints the artifact's SHA-256.
- **`e2e`** (`contents: read`): downloads that artifact, prints the same SHA-256, unpacks it and runs the Playwright tests
  against it.
- **`deploy`** (`pages: write`, `id-token: write`): only on `main` (push or Run workflow), after `python`, `js`, `build`
  and `e2e` pass, in the `github-pages` environment. It downloads the artifact to print the same SHA-256, then publishes
  it with `actions/deploy-pages`. It checks nothing out and runs no repository code, npm or build.

So no job that runs `npm ci` or the Neuroglancer build holds a write token or a secret, and the deployed `ng/` is the
one the `build` job of the same run built and the `e2e` job tested: the line
`<sha256>  site artifact (github-pages/artifact.tar)` is the same in the three jobs' logs.

Neuroglancer is built once per run, in `build`. A cache (`build/ng-dist`, key `ng-dist-build-job-<commit>-<hash of the
build script>`) can skip the build; only the `build` job reads or writes it. The key differs from the one the `e2e` job
used to write, so a cache written by a test job is never published. `tests/test_ci_workflows.py` checks this structure.

The artifact is kept for one day (the `upload-pages-artifact` default). Re-running only a failed `e2e` or `deploy` job
later than that fails; re-run all jobs instead.

## Deploying by hand

`scripts/deploy_pages.sh` (which force-pushed `gh-pages` with a token) is retired: once the source is "GitHub Actions" a
`gh-pages` branch is not served, and a deploy from a laptop would skip the tests. To redeploy, run the CI workflow on
`main` (Actions > CI > Run workflow). To roll back, revert the change on `main`.

To look at the site as it will be deployed, build and assemble it locally:

```bash
bash scripts/build_neuroglancer.sh                      # once per Neuroglancer pin; writes build/ng-dist
bash scripts/assemble_pages.sh /tmp/site && python -m http.server -d /tmp/site 8000
```

`assemble_pages.sh` also writes `.nojekyll`, which only mattered for branch deployments; `upload-pages-artifact` leaves
hidden files out of the artifact, and Actions deployments do not run Jekyll.

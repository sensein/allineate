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

## https

The page works only at a secure address: https, or `http://localhost` on the computer itself. Everywhere else browsers leave out
`crypto.subtle` and service workers (#405). **Settings > Pages > Enforce HTTPS** sends people on before anything is loaded; keep it
on. The first script of the page (`packages/app/src/front/secure.ts`) does the same for copies that are served elsewhere:

- An `http://` address without a port goes to the same address with `https://`. The path, the query and the part after `#` stay.
  A server without https then cannot be reached; the page could not work there either.
- An address with a port, such as `http://some-computer:8000`, stays: it is somebody's own server, and https has another port there,
  if any. The page then says that it needs a secure address, and starts nothing. So does a page inside a frame of a page without https.
- `localhost`, `127.0.0.1` and `[::1]` stay and work.

## What CI does

- **`build`** (`contents: read`): builds Neuroglancer at the pinned commit (`scripts/build_neuroglancer.sh`, which runs
  third-party code: Neuroglancer's build tools and dependencies, installed with `npm ci --ignore-scripts`), installs the
  root workspace from `package-lock.json` (`npm ci --ignore-scripts`: the runner is fresh, and the Neuroglancer build fills
  only its own checkout), assembles the site (`scripts/assemble_pages.sh`), uploads it as the artifact `site` with
  `actions/upload-pages-artifact`, and prints the artifact's SHA-256. The name matters: GitHub seems to keep only about 50
  artifacts named `github-pages`, the usual name, so on a busy day a copy is gone within hours (#377, Dec 2026). Last,
  `scripts/check_site_artifact.mjs` reads that tar and fails the job unless it holds every onnxruntime-web build the site
  loads (`ORT_PAIRS`: the JS files and the WebAssembly they load, each with its pinned size and SHA-256, and the license
  notice next to them), so `e2e` and `deploy` never start on an artifact without them. A second runtime version is one more
  entry in `ORT_PAIRS`.
- **`e2e_shards`** (`contents: read`): 24 parallel jobs, `End-to-end shard <k>/24`. Each downloads that artifact,
  prints the same SHA-256, unpacks it and runs its share of the Playwright tests against it (docs/dev/E2E.md, "Shards").
  **`e2e`**, `End-to-end (Playwright, software WebGPU)`, is the one check that sums them up: it passes only when every
  shard passed (or, on `main`, when the suites were skipped for a tree that already passed, below).
- **`previews`** (`contents: read`, `actions: read`, `pull-requests: read`): only on `main`, after the tests. It adds the PR
  previews to the site that was tested ("PR previews" below) and uploads the result as `site-with-previews-<attempt>`, kept for
  one day.
- **`deploy`** (`pages: write`, `id-token: write`): only on `main` (push or Run workflow), after `tree`, `python`, `js`,
  `build` and `e2e` pass, in the `github-pages` environment. It publishes the artifact of `previews`, or `site` if that job has
  none to give, with `actions/deploy-pages`, and prints its SHA-256 first. It checks nothing out and runs no repository code, npm
  or build.

So no job that runs `npm ci` or the Neuroglancer build holds a write token or a secret, and the deployed `ng/` is the one the
`build` job of the same run built. The line `<sha256>  site artifact (site/artifact.tar)` is the same in the logs of `build`,
of the shards when they run, and of `previews`. That job then checks that every file of the tested site is still in the site
with the previews, unchanged, and that only the previews, the sandbox and their list are added. It prints the SHA-256 of that
one, which is again in the log of `deploy`. When the
`tree` job vouched for the tree (below), the shards do not run: the deployed site is a fresh build of the tested tree that no
e2e run has tested itself.

Neuroglancer is built once per run, in `build`. A cache (`build/ng-dist`, key `ng-dist-build-job-<commit>-<hash of
Neuroglancer's package-lock.json, the build script and scripts/neuroglancer/>`, the commit as `build_neuroglancer.sh
--fetch-only` checked it out) can skip the build, but only in runs of pull requests and on `staging`, whose
site is tested and never the live one. A run on `main` (push or Run workflow, the only runs that deploy) does not restore it and builds
Neuroglancer afresh: every job of a run on `main` holds a token that can write cache entries, and the key is
predictable, so a cache entry could have been written by any of them, including third-party code in a read-only job.
The fresh build is then saved under the key for pull request runs to restore. Only the `build` job reads or writes the
cache. `tests/test_ci_workflows.py` checks this structure.

A run on `main` is never cancelled once started (`cancel-in-progress` is false there), so a newer push cannot stop a
deploy halfway; it waits for the running one. So on `staging`. In a pull request a newer push still cancels the older run.

The artifact is kept for 90 days (`retention-days`), because the PR preview workflow deploys from these artifacts (below).

## Skipping a tree that already passed (rebase right before merging)

Issue #182. A full CI run takes about 13 minutes on a pull request, most of it the end-to-end shards. A merge to `main` used
to run everything again. Runs on `main` are never cancelled and run one at a time, so back-to-back merges queued behind
each other. Now the first job, **`tree`** (`contents: read`, `actions: read`), records the tree of the commit the run
checked out (`git rev-parse HEAD^{tree}`):

- in a pull request run, it uploads a marker artifact `tested-tree-<tree>` (the tree of the pull request merged into its base);
- on a push to `main`, `scripts/ci_vouch.py` looks the marker up. It vouches for the tree only if the run that uploaded it
  is a `pull_request` run of `ci.yml` from a branch of this repository (never a fork), it completed with `success`, the
  pull request head has the same tree, and `Python tests`, `JavaScript checks`, the aggregate `End-to-end` check and all
  e2e shards passed in its latest attempt (as many as `E2E_SHARDS` in `ci.yml` says, 24 today).

If it vouches, `python`, `js` and the e2e shards are skipped, the aggregate check passes, and the job summary names the
pull request run. `build` and `deploy` still run: the production site is always built afresh from `main`, never taken
from a pull request's artifact. Otherwise, or on any doubt (no marker, an API error, a failed lookup), everything runs
as before. Run workflow on `main` always runs everything. If the `tree` job itself fails (for example its checkout),
every suite still runs, but `deploy` requires `tree` to pass, so that run does not deploy: **Re-run failed jobs**
(or Run workflow). After "Re-run all jobs" the run has two copies named `site`, and `deploy-pages` may stop at that when there
are no previews to add; the live site then stays as it is. The copy with the previews lasts a day: later, use Run workflow.

The trade-off: on a vouched run, the deployed site is built afresh from `main` (production never takes a pull request's
artifact), and that build is not e2e-tested itself. What was tested is the same tree, built in the pull request's run.
The Neuroglancer pin, the lock files and the build scripts are part of the tree, so the two builds come from the same
inputs, but a difference that is not in the tree (a changed npm registry response, a runner image update) would reach
production untested. The `build` job's own checks (`vendor_runtime.mjs --check`, `check_site_artifact.mjs`) still run,
and the nightly live check runs the smoke test against the deployed site.

CI runs on pull requests into any branch, so stacked pull requests are tested too, but `ci_vouch.py` trusts only a run
whose pull request is based on `main` of this repository. A pull request into another branch takes its workflow from the
merge with that base, which anyone with write access could push with a `ci.yml` that fakes job names and markers, so its
markers never vouch for a push to `main`.

Why this is safe: identical trees hold the same code, tests, lock files and `ci.yml`, so the pull request run tested
exactly what `main` now holds, with the same workflow. Requiring the head's tree to match too means the workflow that
ran was the pull request's own, the one now on `main`. `deploy` checks every result by name. `python` and `js` may be
`skipped` only when `tree` vouched. A failed or cancelled job never deploys (`tests/test_ci_workflows.py` checks every
combination). A pull request run that skipped the browser tests (docs/dev/E2E.md, "When they are skipped") leaves no marker, and
`ci_vouch.py` misses its shards: `main` then runs everything.

**Rebase right before merging.** The tree on `main` matches the tested one only when the pull request was up to date with
`main` when its CI ran. So, right before merging: rebase the branch onto `main` (or "Update branch"), push, wait for CI
to pass, then squash-merge. The squash commit then has the tested tree, and `main` only builds and deploys (about 2
minutes instead of 8). Agents merging pull requests follow the same order. Merging a pull request that is behind `main`
still works; `main` then runs the full suite.

## The sandbox

`https://sensein.github.io/allineate/staging/` shows the branch `staging`, where changes are merged and tried together before
they go to `main` (#377). There is a sandbox as long as that branch exists. Without it, deployments are as before.

- A merge into `staging` runs CI with every test (`ci.yml`; a started run is not cancelled, and of the ones that wait only the
  newest runs). When it passes, `pr-preview.yml` puts the sandbox online, about half an hour after the merge. When it fails,
  the sandbox stays as it was.
- It is collected and placed as the previews are (below): from the `site` artifact of the newest successful run on `staging`
  whose commit is still on the branch, without the runtimes that the live site has too. It gets its space before the previews.
- When its newest copy is missing, the one before is used, up to five. When none is left, the rest is published without the
  sandbox, and the run shows a warning. **Run workflow** (CI, branch `staging`) makes a new one.
- **Nothing from `staging` goes live by itself.** Only runs on `main` deploy, `ci_vouch.py` trusts only pull requests into
  `main`, and the copy goes into the folder `staging/` only, which is left out when the live site is read back.
- To remove the sandbox, delete the branch. The next deployment has none.

## PR previews

Each open pull request from a branch of this repository gets a preview at `https://sensein.github.io/allineate/pr-<n>/`
(`.github/workflows/pr-preview.yml`, `scripts/pr_previews.py`). The pull request shows it as a deployment (**View
deployment**), and one comment, edited in place, gives the link too. The summary of each "PR previews" run lists all previews, and
why a pull request has none. The preview is updated after each push that passes CI, and removed once the pull request closes:
when `main`'s CI completes after a merge, or at the next deployment (at the latest the daily run) otherwise. Pull requests from forks and from Dependabot get no preview, nor do those that change only `docs/` and
Markdown files at the top (README.md, CONTRIBUTING.md), because none of that is on the site.

**How it works.** Pages serves one artifact per deployment, so every deployment holds the production site at the root
and every live preview under `pr-<n>/`. Nothing stores the previews. Each deployment collects them again: the
`site` artifact of the newest CI run on `main` that published and whose commit is on `main`'s history (the compare
API; a tag named `main` does not count), without the `staging/` and `pr-<n>/` folders it carried, plus the sandbox, if there
is one, and, for each open pull request, the `site` artifact of its newest successful CI run. That run builds the pull request
merged into its base. When a `main` run is run again, its new artifact is used only once that attempt has published it, so
no build goes online before its tests end. A closed pull request drops out at the next deployment, and no workflow writes to the repository.
The site lists what a deployment holds in `pr-previews.json`.

**What a preview does not hold.** The runtimes (`vendor/<name>/<version>/`: Pyodide, ONNX Runtime) are 81 of a site's 105 MB
(Dec 2026). `pr_previews.py place` compares each of them, byte for byte, with the live site of the same deployment. If all
its files are the same, the preview has no copy and loads the live site's. If anything differs, the preview keeps its own,
whole. So a preview never uses parts of two versions, and nothing from a pull request gets into the live site's files.
- **How the page knows.** All addresses of runtimes come from `runtimeDir()` and `runtimeUrl()` in `packages/app/site/vendor/runtime.js`.
  In such a preview that file is renamed to `runtime.own.js`, and a small `runtime.js` before it gives the live site's
  address for what is shared. The versions, sizes and hashes the page checks stay the preview's own.
- **When `main` changes a runtime,** the comparison is with the new live site in that very deployment, so every preview
  built before gets its own copy back. It is smaller again after its next CI run with `main` merged in. A preview that was
  open or in the browser's cache (10 minutes) at that moment may report a runtime file as not found; a reload helps.
- **By itself.** The `site` artifact of a pull request's CI run is a whole site and runs alone. Only the copy in a
  deployment needs the live site above it.

- **While `main` publishes.** A deployment from `main` replaces the whole site, so it must hold the previews too (#443). The job
  `previews` of `ci.yml` collects them after the tests, right before `deploy`, and compares them with the `pr-previews.json` of the
  live site. When one is missing there, or older than the live one, it collects all again, up to three times in all, and then goes on
  with what it has and a warning. A preview that is gone on purpose is not missing: its pull request is closed, changes only
  texts, or had no space. When GitHub's list of open pull requests lacks one that is online, the job asks for that one alone.
  When the live site's list cannot be read, nothing is compared, and a warning says so.
  - **The gap that stays.** A preview published after the comparison goes offline when `main` publishes. That takes about a
    minute (it was the length of `main`'s tests before), and the workflow brings the preview back a few minutes later.
  - **When it fails.** `main` is published without previews, its run stays green, and the workflow adds them. Collecting
    stops after 10 minutes.
- **When.** The workflow runs when CI completes successfully for a pull request from this repository, for `main` or for
  `staging`. After a `main` deployment it deploys again, for the previews that were published in the gap or held back
  meanwhile. A merged pull request drops out when `main`'s CI completes, since that run triggers a deployment. A pull request
  closed without merging drops out at the next deployment of any kind, at the latest the daily run, which also catches a
  missed event. It also runs by hand (Actions > PR previews > Run workflow on `main`).
- **Jobs.** `assemble` (read-only: main's script, the API, CI's artifacts) checks each artifact's sizes before
  extracting it. It extracts only regular files and directories with relative paths, no `..`, no name used twice and no name
that is both a file and a directory. A malformed or failed artifact skips only its own pull request. It uploads the
  combined site. `deploy` (`pages: write`, `id-token: write`) only runs the check below and `actions/deploy-pages`. `comment`
  (`pull-requests: write`) writes the comments. They name numbers, commit hashes and links only, never a title or a
  branch. Pull requests closed in the last two weeks get "removed". `deployments` (`deployments: write`) writes the deployments
  and the list in the summary.
- **Deployments** (#505). Once the site is online, each preview gets a GitHub deployment for the head commit that its CI run
  built, in the one environment `preview`. Its `task` is `preview:pr-<n>`; the script takes the pull request from there. The link
  (`environment_url`) is the preview, and the log (`log_url`) is the run that put it online.
  - While the commit stays the same, nothing new is written, also when CI ran again for it.
  - A deployment becomes inactive when a newer commit of its pull request is online, when the pull request is closed, or when its
    preview is not online for another reason (no space, say). They are marked as transient, so GitHub calls the old ones "destroyed".
  - GitHub ends older deployments of an environment by itself (`auto_inactive`). That is off, because the others belong to
    other pull requests.
  - Those that ended more than 30 days ago are deleted, the oldest first and at most 50 in a run.
  - If GitHub refuses a call, the run warns and stays green. The next run tries again.
  - Running this job again on an old run shows that run's older commits as online, until the next run of "PR previews" corrects it.
- **Concurrency.** The two Pages deployers never deploy at the same moment: CI's `deploy` job and this workflow's
  `deploy` job share the job-level group `pages` (`cancel-in-progress: false`). A group keeps one running and one pending
  job, and a newer pending job replaces the older one. That could cancel a pending production deployment, so each
  workflow also runs one at a time:
  - preview runs share the workflow-level group `pr-previews`;
  - CI on `main` already runs one at a time (`ci-refs/heads/main`, never cancelled). CI on `staging` does too, but never deploys.
  
  So `pages` holds at most one deploy job from each workflow, and no pending job is ever replaced. Within `pr-previews`, a
  pending run replaced by a newer one loses nothing, because each run deploys the whole current state. Runs that will not
  deploy get a group of their own.
- **Never back to an older live site.** A preview run can assemble before a `main` deployment and get its turn after it.
  So both `deploy` jobs look right before they publish: if a newer CI run on `main` has published, they publish nothing,
  stay green, and say in the log and the run's summary what was held back. The preview run that follows `main`'s CI then
  publishes the newest site with every preview. The same check holds back an older `main` run that is run again (not
  one from before 25 December 2026, which runs again with the workflow of its time). To go back to an earlier version,
  revert the change on `main`. If GitHub does not answer the check, a preview deployment fails and publishes nothing,
  while `main` publishes as before.
- **Size.** Pages publishes at most 1 GB. The live site is 105 MB and a preview 24 MB, or 105 MB with runtimes of its own
  (Dec 2026). Previews are included until the site reaches 950 MB, with 200 MB kept for production: room for about 30.
  The sandbox comes first, then pull requests marked ready, then drafts, each the most recently built first. Pull requests
  left out get a "not deployed" comment and come back as space frees up.
- **When a copy is missing.** The `site` artifacts last 90 days. A pull request without one has no preview until its next
  push. Without `main`'s, the workflow publishes nothing: the live site stays as it is, the run fails and its log says why.
  **Run workflow** (CI, branch `main`) makes a new one.

**Base path.** The site uses relative URLs only (service worker, `ng/`, `virtual/`, `models/`, `vendor/`,
`collections/`), so it works under `/allineate/pr-<n>/`. The CSP names origins, not paths. Each preview registers its
own service worker, with scope `/allineate/pr-<n>/`. The production worker's scope `/allineate/` also covers the
previews, so it leaves `pr-<n>/` alone (`scopedPath` in `packages/core/src/volumes.ts`): no fetch handling, no claim
requests to preview pages. Each worker routes virtual volumes only to Neuroglancer pages of its own site. A preview
page first loaded under the production worker counts as not controlled (`registerVolumeWorker`), so a shared preview
link reloads once into its own worker. `tests/browser/preview_path_test.mjs` (in CI's e2e shards) serves a site at
`/allineate/` and `/allineate/pr-1/` and checks both in one browser profile. `preview_runtimes_test.mjs` runs
Python and a network in a preview that shares the runtimes and in one that changed Pyodide. Both put the previews in
with the script that deploys.

**Trust model.** Only branches of this repository get previews, so only people with write access can publish one. A
preview is served on the production origin, `https://sensein.group`, by decision for now. Its code could read what the live
site keeps in the browser, and can register a worker under `/allineate/pr-<n>/`. Moving previews
(and the site) to an origin of their own is #68 (docs/security/REVIEW.md, M2).

**What the browser keeps.** A browser has one storage for the whole origin. So a preview, and the sandbox at
`/allineate/staging/`, put their name in front of everything they keep (`packages/core/src/nested-site.ts`, called by the first
script of each page). Drafts and settings on the live site are neither shown nor changed there, and keep the names they always
had. A site served by itself, such as the artifact of a CI run, uses the plain names too.

| Kind | What the page keeps there | In a preview or the sandbox |
| --- | --- | --- |
| `localStorage` | Python code, reviewer's name, recent labels, ontology terms, sizes of panels, notes of a review | its own entries, `pr-<n>/...` or `staging/...` |
| `sessionStorage` (one tab) | annotator's name, the open review, the background, lists from DANDI | its own entries, likewise |
| IndexedDB | review sets with their answers, folders opened before, and a copy of the list of files from DANDI's manifest (`allineate-files`) | its own databases, `staging/allineate-reviews` and so on |
| Messages between tabs (`BroadcastChannel`) | "this review is open in another tab" | its own channel |
| Web Locks | the random id of a tab's unsaved work, while that tab is open | shared with the live site; as the ids are random, nothing is mixed up |
| Service worker | nothing; it passes on the volumes that the page computes | its own, see "Base path" |
| The browser's cache of files | files by address | its own addresses |
| Cookies, Cache storage | not used; `packages/core/test/nested-site.test.ts` fails when code starts to | |

- It prevents mix-ups and is no protection against harmful code, which needs #68. The permission to read a folder and the
  space for `localStorage` (about 5 MB) still belong to the whole origin.
- A preview built before this was on `main` shares the live site's storage until its next CI run with `main` merged in. What a
  person kept in such a preview is still there, on the live site.

**The label.** Above the front page, and below the app in every mode, a preview says "Preview of pull request <n>", and the
sandbox "Sandbox" with its commit (`version.json`), with a link to the live site (`packages/app/src/front/site-label.ts`). Both
go by the address of the page and of its scripts, so nothing is set when a site is built or deployed. `tests/browser/sandbox_test.mjs`
checks the storage, the label, links and project files with one site at all three addresses.

**Settings.** GitHub makes the environment `preview` at the first deployment. It needs no rules: no job runs in it. The previews need no settings beyond those above: the Pages source is "GitHub Actions", and the `github-pages`
environment admits `main`. All preview deployments run on `main`. `workflow_run` workflows run from the default
branch's copy of the file, so previews start once `pr-preview.yml` is on `main`.

For the sandbox, a person with admin rights sets this up once (#377, step 4):

1. Create the branch `staging` from `main`.
2. Protect `main` and `staging`: changes through pull requests only, CI must pass, no force-push, no deletion. Without the last
   one, the button "Delete branch" after a merge of `staging` into `main` removes the sandbox.
3. Keep `main` as the default branch: GitHub takes the workflow that publishes the previews and the sandbox from there.
4. Only `main` may publish: keep it the only branch in **Settings > Environments > github-pages**.
5. Make no tag with the name of a branch (`main`, `staging`): GitHub could take it for the branch.

To try a preview locally, serve an assembled site under both paths:
`SITE=/tmp/site node tests/browser/preview_path_test.mjs`, or `PREVIEW_SITE=<other tree>` for a different preview.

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

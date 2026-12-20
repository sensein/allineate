"""GitHub Actions hardening from the security review (issue #26, docs/security/REVIEW.md M6; F7 = #72).

- actions/checkout stores the job's token in .git/config unless `persist-credentials: false` is set, and every later step
  (npm install scripts included) can then read it. No checkout keeps it.
- Building Neuroglancer runs third-party code (its build tools and dependencies; `npm ci --ignore-scripts` keeps their
  install scripts from running, test_ci_pins.py). Only the `build` job does that, with a read-only token and no secrets.
  It uploads the assembled site as the `github-pages` artifact.
- e2e tests that artifact and deploy publishes it with actions/deploy-pages (`pages: write`, `id-token: write`, the
  `github-pages` environment). Deploy checks nothing out and runs no repository code, npm or build, so no job that runs
  third-party code holds a write token, and the deployed site is the one this run built and tested.
- Any job of a run on main can write cache entries, and the Neuroglancer cache key is predictable, so a run on main (the
  only runs that deploy) never restores the build from the cache: it builds afresh. Pull request runs restore it.
- A run on main is never cancelled by a newer push (it may be deploying).
- The build job installs the locked root workspace before it assembles the site (a fresh runner has none), and checks the
  artifact tar for the onnxruntime-web builds the site loads before e2e and deploy can start (review of #86, #135).
- Nothing pushes `gh-pages` any more: scripts/deploy_pages.sh is retired (docs/dev/DEPLOY.md).
- Pull request previews (pr-preview.yml, docs/dev/DEPLOY.md "PR previews"): only CI runs of this repository's own branches
  deploy, never a fork's; no job that can deploy, comment or start a run checks out or runs pull request code; the
  deploy job runs no repository code; deployments share one concurrency group and are never cancelled; each job holds
  only the permissions it needs, and nothing writes to the repository. On main, ci.yml carries the previews into its
  deployment from a read-only job; a failure there never stops the production deployment."""
import pathlib
import re

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
WORKFLOWS = sorted((ROOT / ".github/workflows").glob("*.yml"))
CI = ROOT / ".github/workflows/ci.yml"
PREVIEW = ROOT / ".github/workflows/pr-preview.yml"
PAGES_ARTIFACT = "github-pages"   # the default name of upload-pages-artifact, download-artifact here and deploy-pages
SITE = "${{ runner.temp }}/site"
# commands that run code from packages (npm install scripts, build tools, Playwright, pip) or build Neuroglancer
THIRD_PARTY = re.compile(r"\bnpm (ci|install|i|run|exec|test)\b|\bnpx\b|\bnode\b|build_neuroglancer\.sh|assemble_pages\.sh|pip install|uv (sync|pip)")


def _load(path):
    return yaml.safe_load(path.read_text())


def _on(wf):
    """The workflow's triggers (YAML 1.1 reads the key `on` as True)."""
    return wf.get(True) or wf.get("on") or {}


def _jobs(path=CI):
    return _load(path)["jobs"]


def _uses(step, action):
    return str(step.get("uses", "")).split("@")[0] == action


def _steps_using(job, action):
    return [s for s in job.get("steps", []) if _uses(s, action)]


def _ng_cache_steps(job):
    """Steps of actions/cache, actions/cache/restore or actions/cache/save that hold the Neuroglancer build."""
    return [s for s in job.get("steps", []) if re.fullmatch(r"actions/cache(/restore|/save)?", str(s.get("uses", "")).split("@")[0])
            and "ng-dist" in str((s.get("with") or {}).get("path", ""))]


def _runs(job):
    return "\n".join(str(s.get("run", "")) for s in job.get("steps", []))


def _permissions(workflow, job):
    """The job's token permissions: its own block if it has one (it then replaces the workflow default), else the default."""
    perms = job.get("permissions", workflow.get("permissions"))
    if isinstance(perms, str):   # read-all / write-all
        return {"*": perms.split("-")[0]}
    return perms or {}


def _mentions_a_token(job):
    text = yaml.safe_dump(job)
    return [t for t in ("secrets.", "github.token", "GITHUB_TOKEN", "GH_TOKEN", "x-access-token") if t in text]


def test_workflows_are_found():
    names = {p.name for p in WORKFLOWS}
    assert {"ci.yml", "live-check.yml", "pr-preview.yml"} <= names, names


def test_every_checkout_drops_the_token():
    kept = []
    for path in WORKFLOWS:
        for job_id, job in _load(path)["jobs"].items():
            for step in _steps_using(job, "actions/checkout"):
                if (step.get("with") or {}).get("persist-credentials") is not False:
                    kept.append(f"{path.name}:{job_id}")
    assert not kept, f"actions/checkout keeps the job token in .git/config (set persist-credentials: false): {kept}"


def test_default_permissions_are_read_only_and_no_job_writes_contents():
    for path in WORKFLOWS:
        wf = _load(path)
        assert wf["permissions"] == {"contents": "read"}, f"{path.name}: default permissions must be contents: read"
        if path != PREVIEW:   # pr-preview.yml's closed job is the one exception, checked in test_preview_close_job_*
            assert "pull_request_target" not in _on(wf), f"{path.name} runs on pull_request_target"
        for job_id, job in wf["jobs"].items():
            perms = _permissions(wf, job)
            assert perms.get("contents", "read") == "read" and "*" not in perms, f"{path.name}:{job_id} asks for {perms}"


def test_only_the_deploy_job_holds_pages_or_id_token_write():
    wf = _load(CI)
    for job_id, job in wf["jobs"].items():
        perms = _permissions(wf, job)
        if job_id == "deploy":
            assert perms == {"pages": "write", "id-token": "write"}, perms
        else:
            assert all(v != "write" for v in perms.values()), f"ci.yml:{job_id} asks for {perms}"


def test_no_job_that_runs_third_party_code_holds_a_write_token():
    """npm installs, the Neuroglancer build, Playwright: none of it may run next to a write token."""
    wf = _load(CI)
    builders = []
    for job_id, job in wf["jobs"].items():
        if not THIRD_PARTY.search(_runs(job)):
            continue
        builders.append(job_id)
        perms = _permissions(wf, job)
        assert all(v != "write" for v in perms.values()), f"ci.yml:{job_id} runs npm / the build and asks for {perms}"
        assert not _mentions_a_token(job), f"ci.yml:{job_id} runs npm / the build and gets a token: {_mentions_a_token(job)}"
    assert {"js", "build", "e2e"} <= set(builders), builders   # the check really looked at the jobs that build


def test_neuroglancer_is_built_once_in_the_build_job_only():
    jobs = _jobs()
    built = [j for j, job in jobs.items() if "build_neuroglancer.sh" in _runs(job)]
    assert built == ["build"], f"Neuroglancer must be built by the build job only, found in {built}"
    assert _permissions(_load(CI), jobs["build"]) == {"contents": "read"}
    # its cache is written and read by the build job alone
    cached = sorted({j for j, job in jobs.items() if _ng_cache_steps(job)})
    assert cached == ["build"], cached
    for step in _ng_cache_steps(jobs["build"]):
        key = step["with"]["key"]
        assert key.startswith("ng-dist-build-job-"), f"keep the key apart from the old one the e2e job wrote: {key}"


def test_a_run_on_main_builds_neuroglancer_afresh():
    """Any job of a run on main holds a token that can write cache entries, and the key is predictable: a run that can
    deploy must not restore the build from the cache (review of #82). Pull request runs restore it; a fresh build is saved."""
    jobs = _jobs()
    deploy_if = jobs["deploy"]["if"]
    assert deploy_if.startswith("github.ref == 'refs/heads/main' && "), f"deploy must run on main only: {deploy_if}"
    steps = jobs["build"]["steps"]
    caches = _ng_cache_steps(jobs["build"])
    kinds = [str(s["uses"]).split("@")[0] for s in caches]
    assert kinds == ["actions/cache/restore", "actions/cache/save"], f"no plain actions/cache (it restores on main too): {kinds}"
    restore, save = caches
    assert restore["if"] == "github.ref != 'refs/heads/main'", restore.get("if")
    assert restore["id"] == "ngcache" and save["if"] == "steps.ngcache.outputs.cache-hit != 'true'", (restore, save)
    assert restore["with"] == save["with"], "the save writes the key the restore reads"
    build = [s for s in steps if str(s.get("run", "")).strip() == "bash scripts/build_neuroglancer.sh"]
    assert len(build) == 1 and build[0]["if"] == "steps.ngcache.outputs.cache-hit != 'true'", build
    # the fetch of the pinned source, whose lock file the key covers, runs on main too (the save step needs the key)
    fetch = [s for s in steps if s.get("id") == "ngsrc"]
    assert len(fetch) == 1 and "if" not in fetch[0], fetch
    # in order: fetch, restore, build, save, then the assembly that puts the build in the site
    order = [steps.index(fetch[0]), steps.index(restore), steps.index(build[0]), steps.index(save)]
    assembly = [i for i, s in enumerate(steps) if "assemble_pages.sh" in str(s.get("run", ""))]
    assert order == sorted(order) and assembly and assembly[0] > order[-1], (order, assembly)


def test_a_run_on_main_is_never_cancelled():
    """A newer push cancels the older run of a pull request, never a run on main, which may be deploying (review of #82)."""
    conc = _load(CI)["concurrency"]
    assert conc["group"] == "ci-${{ github.ref }}", conc
    assert conc["cancel-in-progress"] == "${{ github.ref != 'refs/heads/main' }}", conc


def test_build_job_assembles_and_uploads_the_site():
    build = _jobs()["build"]
    assert re.search(r'assemble_pages\.sh "\$RUNNER_TEMP/site"', _runs(build))
    uploads = _steps_using(build, "actions/upload-pages-artifact")
    assert len(uploads) == 1 and uploads[0]["with"]["path"] == SITE, uploads
    assert uploads[0]["with"].get("name", PAGES_ARTIFACT) == PAGES_ARTIFACT
    assert 'sha256sum "$RUNNER_TEMP/artifact.tar"' in _runs(build), "the build job prints the artifact digest"


def test_e2e_tests_the_build_artifact():
    e2e = _jobs()["e2e"]
    assert "build" in ([e2e["needs"]] if isinstance(e2e["needs"], str) else e2e["needs"])
    runs = _runs(e2e)
    assert "build_neuroglancer.sh" not in runs and "assemble_pages.sh" not in runs, "e2e must not build its own site"
    downloads = _steps_using(e2e, "actions/download-artifact")
    assert len(downloads) == 1 and downloads[0]["with"]["name"] == PAGES_ARTIFACT, downloads
    tar = downloads[0]["with"]["path"].replace("${{ runner.temp }}", "$RUNNER_TEMP") + "/artifact.tar"
    assert f'sha256sum "{tar}"' in runs, "e2e prints the digest of the artifact it tests"
    assert f'tar -xf "{tar}" -C "$RUNNER_TEMP/site"' in runs, "e2e unpacks the artifact where the tests read the site"
    sites = {s["env"]["SITE"] for s in e2e["steps"] if "SITE" in (s.get("env") or {})}
    assert sites == {SITE}, sites
    # the unpacking happens before the first test reads the site
    order = [i for i, s in enumerate(e2e["steps"]) if "tar -xf" in str(s.get("run", "")) or "SITE" in (s.get("env") or {})]
    assert "tar -xf" in str(e2e["steps"][order[0]].get("run", ""))


def test_deploy_publishes_the_build_artifact_and_runs_no_repository_code():
    jobs = _jobs()
    deploy = jobs["deploy"]
    assert {"build", "e2e", "python", "js"} <= set(deploy["needs"]), deploy["needs"]
    assert "refs/heads/main" in deploy["if"] and "pull_request" not in deploy["if"], deploy["if"]
    assert deploy["environment"]["name"] == "github-pages"
    assert deploy["environment"]["url"] == "${{ steps.deployment.outputs.page_url }}"
    actions = [str(s["uses"]).split("@")[0] for s in deploy["steps"] if "uses" in s]
    assert actions == ["actions/download-artifact", "actions/deploy-pages"], actions
    deploys = _steps_using(deploy, "actions/deploy-pages")
    assert (deploys[0].get("with") or {}).get("artifact_name", PAGES_ARTIFACT) == PAGES_ARTIFACT
    assert deploys[0]["id"] == "deployment"
    assert _steps_using(deploy, "actions/download-artifact")[0]["with"]["name"] == PAGES_ARTIFACT
    runs = [str(s["run"]) for s in deploy["steps"] if "run" in s]
    assert runs == ['sha256sum "$RUNNER_TEMP/pages/artifact.tar" | sed \'s#  .*#  site artifact (github-pages/artifact.tar)#\''], runs
    assert not _mentions_a_token(deploy), "deploy-pages takes github.token by default; nothing else may pass one"


def test_the_three_jobs_print_the_same_digest_line():
    jobs = _jobs()
    label = "| sed 's#  .*#  site artifact (github-pages/artifact.tar)#'"
    for job_id in ("build", "e2e", "deploy"):
        assert label in _runs(jobs[job_id]), job_id


def test_nothing_pushes_gh_pages_any_more():
    assert not (ROOT / "scripts/deploy_pages.sh").exists(), "deploy_pages.sh is retired: the site deploys through Actions only"
    for path in WORKFLOWS:
        text = path.read_text()
        for word in ("gh-pages", "deploy_pages.sh", "contents: write", "x-access-token", "git push"):
            assert word not in text, f"{path.name} still mentions {word!r}"


def test_deploy_doc_names_the_settings_switch():
    doc = (ROOT / "docs/dev/DEPLOY.md").read_text()
    assert '"GitHub Actions"' in doc and "Settings" in doc and "github-pages" in doc


def test_every_neuroglancer_cache_key_covers_the_patches():
    """build_neuroglancer.sh patches the source (scripts/neuroglancer/*.patch, issue #95): a key without the patches would
    reuse a build made before a patch changed, i.e. an unpatched Neuroglancer, without a word."""
    keys = [(job_id, s["with"]["key"]) for job_id, job in _jobs().items() for s in _ng_cache_steps(job)]
    assert keys, "no Neuroglancer build cache found"
    for job_id, key in keys:
        assert re.search(r"hashFiles\([^)]*'scripts/build_neuroglancer\.sh'[^)]*'scripts/neuroglancer/\*\*'", key), f"{job_id}: {key}"
    assert any((ROOT / "scripts/neuroglancer").glob("*.patch")), "the patches the key covers"


def _step_index(steps, pattern):
    hits = [i for i, s in enumerate(steps) if re.search(pattern, str(s.get("run", "")).strip())]
    assert len(hits) == 1, f"expected one step running {pattern!r}, found {hits}"
    return hits[0]


def test_build_job_installs_the_root_workspace_before_assembly():
    """The build job starts on a fresh runner: the Neuroglancer build installs only build/ng-src, and the js job's install is
    on another runner. The assembly gets the locked root workspace (a step that copies a locked npm package into the site needs
    it), on both cache paths, and the install comes after the Neuroglancer build so that build cannot resolve a root package."""
    steps = _jobs()["build"]["steps"]
    install = _step_index(steps, r"^npm ci --ignore-scripts$")
    assert _step_index(steps, r"build_neuroglancer\.sh$") < install < _step_index(steps, r"assemble_pages\.sh")
    assert "if" not in steps[install], "a restored build and a fresh one both need the install"
    assert not [s for s in steps[:install] if re.search(r"\bnpm (ci|install|i)\b", str(s.get("run", "")))], "one root install"


def test_build_job_checks_the_artifact_before_e2e_and_deploy():
    """The tar upload-pages-artifact leaves in RUNNER_TEMP is what e2e tests and deploy publishes: the build job checks it for
    every onnxruntime-web JS/WASM pair in scripts/check_site_artifact.mjs (ORT_PAIRS) before either job can start."""
    jobs = _jobs()
    steps = jobs["build"]["steps"]
    upload = steps.index(_steps_using(jobs["build"], "actions/upload-pages-artifact")[0])
    check = _step_index(steps, r'^node scripts/check_site_artifact\.mjs "\$RUNNER_TEMP/artifact\.tar"$')
    assert check > upload and "if" not in steps[check] and "continue-on-error" not in steps[check], steps[check]
    for job_id in ("e2e", "deploy"):
        needs = jobs[job_id]["needs"]
        assert "build" in ([needs] if isinstance(needs, str) else needs), job_id
    assert (ROOT / "scripts/check_site_artifact.mjs").exists()


# ---- pull request previews (pr-preview.yml; the previews job of ci.yml)

FORK_CHECK = "github.event.workflow_run.head_repository.full_name == github.repository"


def _preview():
    return _load(PREVIEW)


def test_preview_triggers():
    on = _on(_preview())
    assert on["workflow_run"] == {"workflows": ["CI"], "types": ["completed"]}, on
    assert on["pull_request_target"] == {"types": ["closed"]}, on
    assert "schedule" in on and "workflow_dispatch" in on, on
    assert "pull_request" not in on and "push" not in on, on


def test_preview_deploys_only_successful_ci_runs_of_this_repository_from_main():
    """A CI run of a fork (its head repository is another one) or a failed run never assembles or deploys a preview, and
    every job that can deploy or comment runs on main only (workflow_run, schedule and Run workflow on main)."""
    jobs = _preview()["jobs"]
    cond = " ".join(jobs["assemble"]["if"].split())
    assert cond.startswith("github.ref == 'refs/heads/main' && "), cond
    assert FORK_CHECK in cond and "github.event.workflow_run.conclusion == 'success'" in cond, cond
    assert "github.actor != 'dependabot[bot]'" in cond, cond
    assert "pull_request_target" not in cond, "a closed pull request only starts a run on main"
    for job_id in ("deploy", "comment"):
        assert "github.ref == 'refs/heads/main'" in jobs[job_id]["if"], job_id
        needs = jobs[job_id]["needs"]
        assert "assemble" in ([needs] if isinstance(needs, str) else needs), job_id
    assert jobs["closed"]["if"] == ("github.event_name == 'pull_request_target' && "
                                    "github.event.pull_request.head.repo.full_name == github.repository")


def test_preview_close_job_runs_no_pull_request_code():
    """pull_request_target runs with the base repository's token: the job only starts this workflow on main."""
    closed = _preview()["jobs"]["closed"]
    assert _permissions(_preview(), closed) == {"actions": "write"}
    assert not [s for s in closed["steps"] if "uses" in s], "no actions, no checkout"
    assert [str(s["run"]).strip() for s in closed["steps"]] == ["gh workflow run pr-preview.yml --ref main"]
    assert "github.event.pull_request.head" not in yaml.safe_dump(closed["steps"]), "nothing from the pull request reaches a step"


def test_preview_jobs_check_out_main_only_and_never_pull_request_code():
    # no step names a pull request's head, branch or merge ref (the job conditions may compare repositories)
    jobs = {f"pr-preview.yml:{j}": job for j, job in _preview()["jobs"].items()} | {"ci.yml:previews": _jobs()["previews"]}
    for where, job in jobs.items():
        text = yaml.safe_dump(job.get("steps", []))
        for ref in ("github.event.pull_request", "github.event.workflow_run", "refs/pull/", "github.head_ref"):
            assert ref not in text, f"{where}: a step uses {ref}"
    jobs = _preview()["jobs"]
    for job_id, job in jobs.items():
        for step in _steps_using(job, "actions/checkout"):
            assert step["with"] == {"persist-credentials": False, "ref": "main"}, f"pr-preview.yml:{job_id}: {step['with']}"
    # no job that holds a write permission runs npm, a build or a package manager
    for job_id, job in jobs.items():
        assert not THIRD_PARTY.search(_runs(job)), f"pr-preview.yml:{job_id} runs third-party code"


def test_preview_permissions_are_least_privilege_per_job():
    wf = _preview()
    perms = {j: _permissions(wf, job) for j, job in wf["jobs"].items()}
    assert perms == {
        "closed": {"actions": "write"},
        "assemble": {"contents": "read", "actions": "read", "pull-requests": "read"},
        "deploy": {"pages": "write", "id-token": "write"},
        "comment": {"contents": "read", "pull-requests": "write"},
    }, perms
    assert all(p.get("contents", "read") == "read" for p in perms.values()), "nothing writes to the repository"


def test_preview_deploy_job_runs_no_repository_code():
    deploy = _preview()["jobs"]["deploy"]
    assert deploy["environment"]["name"] == "github-pages"
    assert [str(s["uses"]).split("@")[0] for s in deploy["steps"]] == ["actions/deploy-pages"]
    assert not [s for s in deploy["steps"] if "run" in s]
    assert not _mentions_a_token(deploy)
    assemble = _preview()["jobs"]["assemble"]
    uploads = _steps_using(assemble, "actions/upload-pages-artifact")
    assert len(uploads) == 1 and uploads[0]["with"]["path"] == SITE, uploads


def test_preview_deployments_share_one_concurrency_group_and_are_never_cancelled():
    """Preview runs go one at a time (group pr-previews): each deploys the whole current state, so a pending run replaced by
    a newer one loses nothing, and a run that will not deploy (failed or fork CI run, closed pull request) never takes the
    group. Both Pages deployers' deploy jobs share the group pages, so they never deploy at the same moment; as each
    workflow runs one at a time (pr-previews; ci-refs/heads/main on main), pages holds at most one deploy job of each and
    never has a pending job replaced."""
    for job in (_preview()["jobs"]["deploy"], _jobs()["deploy"]):
        assert job["concurrency"] == {"group": "pages", "cancel-in-progress": False}, job.get("concurrency")
    assert [j for j, job in _preview()["jobs"].items() if "concurrency" in job] == ["deploy"]
    assert [j for j, job in _jobs().items() if "concurrency" in job] == ["deploy"]
    conc = _preview()["concurrency"]
    assert conc["cancel-in-progress"] is False, conc
    group = " ".join(conc["group"].split())
    assert "&& 'pr-previews' ||" in group and "format('pr-preview-{0}', github.run_id)" in group, group
    assert FORK_CHECK in group and "github.event.workflow_run.conclusion == 'success'" in group, group
    assert "pull_request_target" not in group, group


def test_ci_carries_the_previews_into_main_deployments_without_a_token_in_build():
    jobs = _jobs()
    prev = jobs["previews"]
    assert _permissions(_load(CI), prev) == {"contents": "read", "actions": "read", "pull-requests": "read"}
    assert "if" not in prev, "the job always runs: a skipped job would skip build, e2e and deploy after it"
    main_only = "github.ref == 'refs/heads/main' && github.event_name != 'pull_request'"
    collect = [s for s in prev["steps"] if s.get("id") == "collect"]
    assert len(collect) == 1 and collect[0]["if"] == main_only and collect[0]["continue-on-error"] is True, collect
    assert all(s.get("if") in (main_only, "steps.collect.outcome == 'success'") for s in prev["steps"]), prev["steps"]
    # no previews (none open, or none with a site) must not fail anything: the folder always holds the manifest, and the
    # upload neither errors on an empty folder nor fails the job
    upload = _steps_using(prev, "actions/upload-artifact")
    assert len(upload) == 1 and upload[0]["id"] == "upload" and upload[0]["continue-on-error"] is True, upload
    assert upload[0]["with"]["if-no-files-found"] == "ignore", upload[0]["with"]
    assert prev["outputs"]["ok"] == "${{ steps.upload.outcome == 'success' }}"
    assert not THIRD_PARTY.search(_runs(prev)), "our script only: no npm, no build"
    build = jobs["build"]
    assert build["needs"] == "previews" and build["if"] == "${{ !cancelled() && needs.previews.result != 'cancelled' }}", build.get("if")
    # a failed previews job, upstream of build, must not skip e2e or deploy: their conditions name the jobs they need
    assert jobs["e2e"]["if"] == "${{ !cancelled() && needs.build.result == 'success' }}", jobs["e2e"].get("if")
    deploy_if = " ".join(jobs["deploy"]["if"].split())
    assert "!cancelled()" in deploy_if and "always()" not in deploy_if, deploy_if
    for need in jobs["deploy"]["needs"]:
        assert f"needs.{need}.result == 'success'" in deploy_if, need
    steps = build["steps"]
    dl = _steps_using(build, "actions/download-artifact")
    assert len(dl) == 1 and dl[0]["if"] == "needs.previews.outputs.ok == 'true'" and dl[0]["with"]["name"] == "pr-previews"
    assert dl[0]["continue-on-error"] is True, "a missing previews artifact leaves out the previews, never the site"
    i = steps.index(dl[0])
    assert _step_index(steps, r"assemble_pages\.sh") < i < steps.index(_steps_using(build, "actions/upload-pages-artifact")[0])
    assert not _mentions_a_token(build), "same-run artifacts need no token"


def test_site_artifacts_outlive_the_previews_that_use_them():
    """pr-preview.yml deploys each open pull request's latest site and main's latest site from CI's artifacts."""
    upload = _steps_using(_jobs()["build"], "actions/upload-pages-artifact")[0]
    assert upload["with"]["retention-days"] == 90, upload


def test_deploy_doc_explains_the_previews():
    doc = (ROOT / "docs/dev/DEPLOY.md").read_text()
    assert "## PR previews" in doc and "pr-<n>/" in doc and "#68" in doc

"""GitHub Actions hardening from the security review (issue #26, docs/security/REVIEW.md M6; F7 = #72).

- actions/checkout stores the job's token in .git/config unless `persist-credentials: false` is set, and every later step
  (npm install scripts included) can then read it. No checkout keeps it.
- Building Neuroglancer runs third-party code (its build tools and dependencies; `npm ci --ignore-scripts` keeps their
  install scripts from running, test_ci_pins.py). Only the `build` job does that, with a read-only token and no secrets.
  It uploads the assembled site as the artifact `site`.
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
  deploy, never a fork's; no job that can deploy, comment, write a deployment or start a run checks out or runs pull request code; the
  deploy job runs no repository code; deployments share one concurrency group and are never cancelled; each job holds
  only the permissions it needs, and nothing writes to the repository. On main, a read-only job of ci.yml adds the previews
  to the tested site, after the tests and right before the deployment (issue #443); a failure there never stops it.
- Both deploy jobs look, right before they publish, whether a newer live site is online (issue #377); what that step decides
  is tested in test_deploy_newest.py. It only reads, and is the only step that is given the job's token.
- The e2e tests run in parallel shards (issue #182), each test in exactly one shard, behind one aggregate check with the old
  name. On a push to main whose tree already passed in full on its own pull request run (scripts/ci_vouch.py), the
  Python, JavaScript and e2e suites are skipped and build and deploy still run; deploy checks every result by name, so a
  failed or cancelled job never deploys, and only a vouched tree lets python and js be skipped."""
import pathlib
import re

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
WORKFLOWS = sorted((ROOT / ".github/workflows").glob("*.yml"))
CI = ROOT / ".github/workflows/ci.yml"
PREVIEW = ROOT / ".github/workflows/pr-preview.yml"
SITE_ARTIFACT = "site"   # what CI calls its copy of the site; not github-pages, of which GitHub keeps only about 50 (issue #377)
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
    assert {"ci.yml", "live-check.yml", "pr-preview.yml", "upstream.yml"} <= names, names


def test_every_checkout_drops_the_token():
    kept = []
    for path in WORKFLOWS:
        for job_id, job in _load(path)["jobs"].items():
            for step in _steps_using(job, "actions/checkout"):
                if (step.get("with") or {}).get("persist-credentials") is not False:
                    kept.append(f"{path.name}:{job_id}")
    assert not kept, f"actions/checkout keeps the job token in .git/config (set persist-credentials: false): {kept}"


def test_default_permissions_are_read_only_and_only_the_pin_proposal_writes_contents():
    for path in WORKFLOWS:
        wf = _load(path)
        assert wf["permissions"] == {"contents": "read"}, f"{path.name}: default permissions must be contents: read"
        assert "pull_request_target" not in _on(wf), f"{path.name} runs on pull_request_target"
        for job_id, job in wf["jobs"].items():
            perms = _permissions(wf, job)
            if (path.name, job_id) == ("upstream.yml", "propose"):
                continue   # proposes the new Neuroglancer pin; checks out nothing (tests/test_upstream.py, issue #311)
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
    assert {"js", "build", "e2e_shards"} <= set(builders), builders   # the check really looked at the jobs that build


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


def test_a_run_on_main_or_staging_is_never_cancelled():
    """A newer push cancels the older run of a pull request, never a run on main, which may be deploying (review of #82), nor
    one on staging: with many merges no run would end, and the sandbox would stay as it is (#377)."""
    conc = _load(CI)["concurrency"]
    assert conc["group"] == "ci-${{ github.ref }}", conc
    assert conc["cancel-in-progress"] == "${{ github.ref != 'refs/heads/main' && github.ref != 'refs/heads/staging' }}", conc


def test_build_job_assembles_and_uploads_the_site():
    build = _jobs()["build"]
    assert re.search(r'assemble_pages\.sh "\$RUNNER_TEMP/site"', _runs(build))
    uploads = _steps_using(build, "actions/upload-pages-artifact")
    assert len(uploads) == 1 and uploads[0]["with"]["path"] == SITE, uploads
    assert uploads[0]["with"].get("name") == SITE_ARTIFACT and uploads[0]["with"]["retention-days"] == 90
    assert 'sha256sum "$RUNNER_TEMP/artifact.tar"' in _runs(build), "the build job prints the artifact digest"


def test_e2e_tests_the_build_artifact():
    e2e = _jobs()["e2e_shards"]
    assert "build" in ([e2e["needs"]] if isinstance(e2e["needs"], str) else e2e["needs"])
    runs = _runs(e2e)
    assert "build_neuroglancer.sh" not in runs and "assemble_pages.sh" not in runs, "e2e must not build its own site"
    downloads = _steps_using(e2e, "actions/download-artifact")
    assert len(downloads) == 1 and downloads[0]["with"]["name"] == SITE_ARTIFACT, downloads
    tar = downloads[0]["with"]["path"].replace("${{ runner.temp }}", "$RUNNER_TEMP") + "/artifact.tar"
    assert f'sha256sum "{tar}"' in runs, "e2e prints the digest of the artifact it tests"
    assert f'tar -xf "{tar}" -C "$RUNNER_TEMP/site"' in runs, "e2e unpacks the artifact where the tests read the site"
    sites = {s["env"]["SITE"] for s in e2e["steps"] if "SITE" in (s.get("env") or {})}
    assert sites == {SITE}, sites
    # the unpacking happens before the first test reads the site
    order = [i for i, s in enumerate(e2e["steps"]) if "tar -xf" in str(s.get("run", "")) or "SITE" in (s.get("env") or {})]
    assert "tar -xf" in str(e2e["steps"][order[0]].get("run", ""))


def _newest_check(deploy, publish_name="Deploy the github-pages artifact"):
    """The step that looks for a newer live site: right before the step that publishes, which runs only if it found none."""
    i = next(i for i, s in enumerate(deploy["steps"]) if s.get("id") == "newest")
    publish = deploy["steps"][i + 1]
    assert _uses(publish, "actions/deploy-pages") and publish["name"] == publish_name
    assert publish["if"] == "steps.newest.outputs.newer == ''" and i + 2 == len(deploy["steps"])
    return deploy["steps"][i]


def test_both_deploy_jobs_look_for_a_newer_live_site_right_before_they_publish():
    """The same step in both workflows, except for which run's site the job holds, and what happens when GitHub does not
    answer: a preview deployment fails, main's own goes on. The names it and pr_previews.py look for are those of ci.yml."""
    main, preview = _newest_check(_jobs()["deploy"]), _newest_check(_preview()["jobs"]["deploy"])
    assert main["run"] == preview["run"] and main["shell"] == preview["shell"] == "bash"
    assert main["env"].pop("RUN") == "${{ github.run_id }}"
    assert preview["env"].pop("RUN") == "${{ needs.assemble.outputs.main_run }}"
    assert main["env"] == preview["env"] == {"GH_TOKEN": "${{ github.token }}", "GH_REPO": "${{ github.repository }}"}
    assert main["continue-on-error"] is True and "continue-on-error" not in preview
    assert "${{" not in main["run"], "values reach the shell through env only"
    assert not re.search(r"-X|--method|--input|-[fF] |\bcurl\b", main["run"]), "it only reads"
    for name in (_jobs()["deploy"]["name"], "Deploy the github-pages artifact"):
        assert f'.name == "{name}"' in main["run"] and f'"{name}"' in (ROOT / "scripts/pr_previews.py").read_text(), name
    assemble = _preview()["jobs"]["assemble"]
    assert assemble["outputs"]["main_run"] == "${{ steps.production.outputs.main_run }}"
    assert "pr_previews.py production" in next(s for s in assemble["steps"] if s.get("id") == "production")["run"]


def test_no_comment_or_deployment_says_live_when_nothing_was_published():
    jobs = _preview()["jobs"]
    assert jobs["deploy"]["outputs"]["published"] == "${{ steps.deployment.outcome == 'success' }}"
    for job_id in ("comment", "deployments"):
        assert " ".join(jobs[job_id]["if"].split()).endswith("&& needs.deploy.outputs.published == 'true'"), job_id


def test_deploy_publishes_the_build_artifact_and_runs_no_repository_code():
    jobs = _jobs()
    deploy = jobs["deploy"]
    assert {"build", "e2e", "python", "js", "previews"} <= set(deploy["needs"]), deploy["needs"]
    assert "refs/heads/main" in deploy["if"] and "pull_request" not in deploy["if"], deploy["if"]
    assert deploy["environment"]["name"] == "github-pages"
    assert deploy["environment"]["url"] == "${{ steps.deployment.outputs.page_url }}"
    actions = [str(s["uses"]).split("@")[0] for s in deploy["steps"] if "uses" in s]
    assert actions == ["actions/download-artifact", "actions/deploy-pages"], actions
    deploys = _steps_using(deploy, "actions/deploy-pages")
    assert deploy["env"] == {"ARTIFACT": f"${{{{ needs.previews.outputs.artifact || '{SITE_ARTIFACT}' }}}}"}, "without previews, the copy that was tested"
    assert deploys[0]["with"] == {"artifact_name": "${{ env.ARTIFACT }}"} and deploys[0]["id"] == "deployment"
    assert _steps_using(deploy, "actions/download-artifact")[0]["with"]["name"] == "${{ env.ARTIFACT }}"
    check = _newest_check(deploy)
    runs = [str(s["run"]) for s in deploy["steps"] if "run" in s and s is not check]
    assert runs == ['sha256sum "$RUNNER_TEMP/pages/artifact.tar" | sed "s#  .*#  site artifact ($ARTIFACT/artifact.tar)#"'], runs
    deploy["steps"].remove(check)
    assert not _mentions_a_token(deploy), "deploy-pages takes github.token by default; only the check may be given it"


def test_the_previews_come_from_the_artifact_that_ci_uploads():
    """pr_previews.py looks for CI's copy by its name. No other upload has that name, and none that has to last is called
    github-pages: only the site with every preview, which its own run publishes at once."""
    names = re.findall(r'^(?:OLD_)?ARTIFACT = "(.+?)"', (ROOT / "scripts/pr_previews.py").read_text(), re.MULTILINE)
    assert names == [SITE_ARTIFACT, "github-pages"], "the new name, then the old one"
    uploads = {}
    for path in WORKFLOWS:
        for job in _load(path)["jobs"].values():
            for s in job.get("steps", []):
                if _uses(s, "actions/upload-pages-artifact") or _uses(s, "actions/upload-artifact"):
                    default = "github-pages" if _uses(s, "actions/upload-pages-artifact") else "artifact"
                    uploads.setdefault(s["with"].get("name", default), []).append((path.name, s["with"].get("retention-days")))
    assert uploads[SITE_ARTIFACT] == [("ci.yml", 90)], uploads
    assert uploads["github-pages"] == [("pr-preview.yml", 1)], uploads
    publish = _steps_using(_preview()["jobs"]["deploy"], "actions/deploy-pages")
    assert [s.get("with") for s in publish] == [None], "it publishes the artifact with the default name, its own run's"


def test_the_jobs_print_the_same_digest_line_for_the_same_artifact():
    """The tested site in build, the shards and previews; the one with the previews in previews and deploy."""
    jobs = _jobs()
    label = "| sed 's#  .*#  site artifact (site/artifact.tar)#'"
    for job_id in ("build", "e2e_shards", "previews"):
        assert label in _runs(jobs[job_id]), job_id
    assert '| sed "s#  .*#  site artifact (site-with-previews-$GITHUB_RUN_ATTEMPT/artifact.tar)#"' in _runs(jobs["previews"])


def test_nothing_pushes_gh_pages_any_more():
    assert not (ROOT / "scripts/deploy_pages.sh").exists(), "deploy_pages.sh is retired: the site deploys through Actions only"
    for path in WORKFLOWS:
        text = path.read_text()
        if path.name == "upstream.yml":   # its one job that may write proposes a pin on a branch of its own (tests/test_upstream.py)
            assert text.count("contents: write") == 1
            text = text.replace("contents: write", "")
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
    for job_id in ("e2e_shards", "deploy"):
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
    # of the runs that are not a pull request's, those on main and on staging (the sandbox, #377)
    run = "github.event.workflow_run"
    assert cond.endswith(f"({run}.event == 'pull_request' || {run}.head_branch == 'main' || {run}.head_branch == 'staging')))"), cond
    for job_id in ("deploy", "comment", "deployments"):
        assert "github.ref == 'refs/heads/main'" in jobs[job_id]["if"], job_id
        needs = jobs[job_id]["needs"]
        assert "assemble" in ([needs] if isinstance(needs, str) else needs), job_id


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
        "assemble": {"contents": "read", "actions": "read", "pull-requests": "read"},
        "deploy": {"pages": "write", "id-token": "write"},
        "comment": {"contents": "read", "pull-requests": "write"},
        "deployments": {"contents": "read", "deployments": "write"},
    }, perms
    assert all(p.get("contents", "read") == "read" for p in perms.values()), "nothing writes to the repository"


def test_only_one_job_of_all_workflows_may_write_deployments():
    """It runs main's script and gets what the API said through the environment, never as part of a command (#505)."""
    may = [(path.name, j) for path in sorted(PREVIEW.parent.glob("*.yml")) for j, job in _load(path)["jobs"].items()
           if (_permissions(_load(path), job) or {}).get("deployments") == "write"]
    assert may == [("pr-preview.yml", "deployments")], may
    job = _preview()["jobs"]["deployments"]
    assert job["continue-on-error"] is True, "the site is online by then"
    assert job["env"] == {
        "GH_TOKEN": "${{ github.token }}",
        "GH_REPO": "${{ github.repository }}",
        "MANIFEST": "${{ needs.assemble.outputs.manifest }}",
        "PAGE_URL": "${{ needs.deploy.outputs.page_url || format('https://{0}.github.io/{1}/', github.repository_owner, github.event.repository.name) }}",
    }, "nothing of a pull request but the manifest"
    checkout, write = job["steps"]
    assert str(checkout["uses"]).startswith("actions/checkout@")
    assert set(write) == {"name", "run"} and write["run"].splitlines() == [
        """printf '%s' "$MANIFEST" > "$RUNNER_TEMP/manifest.json\"""",
        'python3 scripts/pr_previews.py deployments --manifest "$RUNNER_TEMP/manifest.json" --url "$PAGE_URL"',
    ], write


def test_preview_deploy_job_runs_no_repository_code():
    deploy = _preview()["jobs"]["deploy"]
    assert deploy["environment"]["name"] == "github-pages"
    deploy["steps"].remove(_newest_check(deploy))
    assert [str(s["uses"]).split("@")[0] for s in deploy["steps"]] == ["actions/deploy-pages"]
    assert not [s for s in deploy["steps"] if "run" in s]
    assert not _mentions_a_token(deploy)
    assemble = _preview()["jobs"]["assemble"]
    uploads = _steps_using(assemble, "actions/upload-pages-artifact")
    assert len(uploads) == 1 and uploads[0]["with"]["path"] == SITE, uploads


def test_preview_deployments_share_one_concurrency_group_and_are_never_cancelled():
    """Preview runs go one at a time (group pr-previews): each deploys the whole current state, so a pending run replaced by
    a newer one loses nothing, and a run that will not deploy (failed or fork CI run) never takes the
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


def _previews_steps():
    """The steps of ci.yml's previews job, by what they do."""
    steps = _jobs()["previews"]["steps"]
    kinds = {"checkout": lambda s: _uses(s, "actions/checkout"), "tested": lambda s: _uses(s, "actions/download-artifact"),
             "unpack": lambda s: "tar -xpf" in str(s.get("run")), "collect": lambda s: "pr_previews.py previews " in str(s.get("run")),
             "place": lambda s: "pr_previews.py place " in str(s.get("run")), "same": lambda s: "tar -df" in str(s.get("run")),
             "upload": lambda s: _uses(s, "actions/upload-pages-artifact"), "digest": lambda s: "GITHUB_RUN_ATTEMPT" in str(s.get("run"))}
    found = [[k for k, is_it in kinds.items() if is_it(s)] for s in steps]
    assert found == [[k] for k in kinds], f"each step once, in this order: {found}"
    return dict(zip(kinds, steps))


def test_main_collects_the_previews_after_its_tests_right_before_it_publishes():
    """Issue #443: collected at the start of the run, a preview published during the tests went offline when main published. Only
    this job knows previews: what is built and tested is the site alone, and pr-preview.yml reads that copy."""
    jobs = _jobs()
    needs = {j: {job["needs"]} if isinstance(job.get("needs"), str) else set(job.get("needs", [])) for j, job in jobs.items()}
    assert needs["previews"] == {"python", "js", "build", "e2e"} and [j for j in jobs if "previews" in needs[j]] == ["deploy"]
    assert "needs" not in jobs["build"] and "if" not in jobs["build"], "the build waits for nothing"
    assert [j for j, job in jobs.items() if "pr_previews.py" in _runs(job)] == ["previews"]
    cond = jobs["previews"]["if"]
    for e2e in RESULTS:
        for ref in ("refs/heads/main", "refs/heads/staging", "refs/pull/n/merge"):
            for event in ("push", "workflow_dispatch", "pull_request"):
                runs = _expr(cond, {"e2e": e2e}, "", ref=ref, event=event)
                assert runs == (e2e == "success" and ref == "refs/heads/main" and event != "pull_request"), (e2e, ref, event)
    # python and js may be skipped (a vouched tree): the condition asks for no result that would skip the previews then
    assert re.findall(r"needs\.(\w+)", cond) == ["e2e"] and "!cancelled()" in cond


def test_main_adds_the_previews_as_data_with_a_token_that_only_reads():
    prev, steps = _jobs()["previews"], _previews_steps()
    assert _permissions(_load(CI), prev) == {"contents": "read", "actions": "read", "pull-requests": "read"}
    assert "environment" not in prev and not _steps_using(prev, "actions/deploy-pages"), "it publishes nothing"
    assert not THIRD_PARTY.search(_runs(prev)), "our script only: no npm, no build"
    assert [k for k, s in steps.items() if _mentions_a_token(s)] == ["collect"]
    assert "env" not in prev and not _mentions_a_token({"env": _load(CI).get("env")}), "no step has the token without naming it"
    assert "${{" not in _runs(prev), "what GitHub fills in reaches a script only through its environment, never as code"
    assert steps["checkout"]["with"] == {"persist-credentials": False}, "main's own commit, not another ref"
    assert steps["tested"]["with"] == {"name": SITE_ARTIFACT, "path": "${{ runner.temp }}/tested"}
    assert '--site "$RUNNER_TEMP/site"' in steps["place"]["run"] and steps["upload"]["with"]["path"] == SITE
    # compared with the live site's own list, at the address pr-preview.yml links to when Pages names none
    live = "https://${{ github.repository_owner }}.github.io/${{ github.event.repository.name }}/"
    assert steps["collect"]["env"]["LIVE"] == live and '--live "$LIVE"' in steps["collect"]["run"]


def test_main_publishes_what_was_tested_and_nothing_else_beside_the_previews(tmp_path):
    """The step that compares, run on a tar like the one of the build job."""
    import os
    import shutil
    import subprocess

    site = tmp_path / "site"
    for f in ("index.html", "ng/main.js", "vendor/it's a [name].js"):
        (site / f).parent.mkdir(parents=True, exist_ok=True)
        (site / f).write_text(f)
    (tmp_path / "tested").mkdir()
    subprocess.run(["tar", "--directory", site, "-cf", tmp_path / "tested/artifact.tar", "."], check=True)   # as upload-pages-artifact does
    for f in ("pr-12/index.html", "staging/index.html", "pr-previews.json"):
        (site / f).parent.mkdir(exist_ok=True)
        (site / f).write_text("added")

    def passes(change=None):
        now = tmp_path / "now"
        shutil.rmtree(now, ignore_errors=True)
        shutil.copytree(tmp_path, now, ignore=shutil.ignore_patterns("now"))
        if change:
            change(now / "site")
        return subprocess.run(["bash", "-e", "-c", _previews_steps()["same"]["run"]], env=os.environ | {"RUNNER_TEMP": str(now)}, capture_output=True).returncode == 0

    assert passes()
    for name in ("new.js", "ng/new.js", "pr-12.html", "pr-x", "ng/pr-12", "ng/pr-previews.json"):
        assert not passes(lambda s: (s / name).write_text("added")), name
    assert not passes(lambda s: (s / "index.html").write_text("index.htmL")), "changed"
    assert not passes(lambda s: (s / "ng/main.js").unlink()), "missing"


def test_previews_that_cannot_be_had_never_stop_main():
    """The job may fail anywhere: it hands over a name only for a whole upload, deploy asks for nothing else of it, and the run
    stays green, because pr-preview.yml, which brings the previews back, runs only after a run that passed. A slow step ends
    well before its job does, and counts as failed."""
    jobs, steps = _jobs(), _previews_steps()
    prev, deploy = jobs["previews"], jobs["deploy"]
    assert prev["continue-on-error"] is True and not any("continue-on-error" in s or "if" in s for s in steps.values())
    name = "site-with-previews-{0}"
    assert prev["outputs"] == {"artifact": f"${{{{ steps.upload.outcome == 'success' && format('{name}', github.run_attempt) || '' }}}}"}
    assert steps["upload"]["with"]["name"] == name.replace("{0}", "${{ github.run_attempt }}") and steps["upload"]["id"] == "upload"
    assert steps["upload"]["with"]["retention-days"] == 1
    assert "previews" not in deploy["if"] and "!cancelled()" in deploy["if"]
    limits = {k: s["timeout-minutes"] for k, s in steps.items()}
    assert limits["collect"] == 10 and sum(limits.values()) < prev["timeout-minutes"], limits
    # pr-preview.yml: the run fails and says so, and what is online stays
    job = _preview()["jobs"]["assemble"]
    step = job["steps"][_step_index(job["steps"], r"pr_previews\.py previews ")]
    assert step["timeout-minutes"] == 10 < job["timeout-minutes"] and "continue-on-error" not in step


def _site(folder, name, runtime=b"runtime"):
    """A small site as assemble_pages.sh leaves it: a page, a runtime, and the module that says where the runtime is."""
    files = {"index.html": name.encode(), "vendor/pyodide/1/pyodide.wasm": runtime,
             "vendor/runtime.js": b"export const runtimeDir = (rt) => rt;\nexport const runtimeUrl = (rt) => rt;\n"}
    for n, data in files.items():
        (folder / n).parent.mkdir(parents=True, exist_ok=True)
        (folder / n).write_bytes(data)
    (folder / "vendor/run.sh").write_text("#!/bin/sh\n")
    (folder / "vendor/run.sh").chmod(0o775)
    return folder


def _pages_tar(folder, tar):
    """The tar as actions/upload-pages-artifact makes it on Linux."""
    import subprocess

    tar.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["tar", "--dereference", "--hard-dereference", "--directory", str(folder), "-cf", str(tar),
                    "--exclude=.git", "--exclude=.github", "--exclude=.[^/]*", "."], check=True)


FAKE_GH = """#!{python}
import json, os, sys
path = next(a for a in sys.argv[1:] if a.startswith("repos/"))
if path.endswith("/zip"):
    sys.stdout.buffer.write(open(os.environ["PREVIEW_ZIP"], "rb").read())
    sys.exit()
head = {{"ref": "a", "sha": "a" * 40, "repo": {{"full_name": "o/r"}}}}
run = {{"id": 11, "head_branch": "a", "head_sha": "a" * 40, "head_repository": {{"full_name": "o/r"}}, "updated_at": "2026-12-25T00:00:00Z"}}
art = {{"id": 1, "name": "site", "expired": False}}
out = [[{{"number": 7, "head": head, "user": {{"type": "User"}}}}]] if "/pulls?" in path else [[{{"filename": "packages/app/site/shell.js"}}]] if "/files?" in path \
    else [] if "/matching-refs/" in path else {{"artifacts": [art]}} if "/artifacts?" in path else {{"workflow_runs": [run]}}
print(json.dumps(out))
"""


def test_the_steps_of_the_previews_job_add_a_preview_and_change_nothing_else(tmp_path):
    """The shell of the job's own steps, in their order, with a small site and a stand-in for `gh`; the live site's list is not
    there to be read. A file of the tested site that changed on the way, or is gone, stops the job before the upload."""
    import subprocess
    import sys
    import zipfile

    (tmp_path / "bin").mkdir()
    (tmp_path / "bin/gh").write_text(FAKE_GH.format(python=sys.executable))
    (tmp_path / "bin/gh").chmod(0o755)
    _pages_tar(_site(tmp_path / "built", "live"), tmp_path / "tested/artifact.tar")
    _pages_tar(_site(tmp_path / "pr", "preview"), tmp_path / "pr.tar")
    with zipfile.ZipFile(tmp_path / "pr.zip", "w") as z:
        z.write(tmp_path / "pr.tar", "artifact.tar")
    env = {"PATH": f"{tmp_path / 'bin'}:{pathlib.Path(sys.executable).parent}:/usr/bin:/bin", "RUNNER_TEMP": str(tmp_path), "GH_REPO": "o/r", "GH_TOKEN": "t",
           "LIVE": "https://localhost/none/", "PREVIEW_ZIP": str(tmp_path / "pr.zip"), "GITHUB_RUN_ATTEMPT": "1"}

    def run(step):
        return subprocess.run(["bash", "-e", "-c", _previews_steps()[step]["run"]], cwd=ROOT, env=env, capture_output=True, text=True)

    for step in ("unpack", "collect", "place", "same"):
        p = run(step)
        assert p.returncode == 0, (step, p.stdout, p.stderr)
    site = tmp_path / "site"
    assert sorted(f.name for f in site.iterdir()) == ["index.html", "pr-7", "pr-previews.json", "vendor"]
    assert (site / "index.html").read_text() == "live" and (site / "pr-7/index.html").read_text() == "preview"
    assert not (site / "pr-7/vendor/pyodide/1").exists(), "the runtime is the live site's"
    (site / "vendor/pyodide/1/pyodide.wasm").write_bytes(b"other!!")
    assert run("same").returncode != 0
    (site / "vendor/pyodide/1/pyodide.wasm").unlink()
    assert run("same").returncode != 0


def test_a_preview_deployment_compares_the_previews_with_the_live_site_it_holds():
    steps = _preview()["jobs"]["assemble"]["steps"]
    order = [_step_index(steps, rf"pr_previews\.py {c} ") for c in ("production", "previews", "place")]
    upload = steps.index(_steps_using(_preview()["jobs"]["assemble"], "actions/upload-pages-artifact")[0])
    assert order == sorted(order) and upload == order[-1] + 1, "nothing changes the site after the comparison"
    assert '--out "$RUNNER_TEMP/site"' in steps[order[0]]["run"] and '--site "$RUNNER_TEMP/site"' in steps[order[2]]["run"]
    assert steps[order[2]]["id"] == "previews", "the comments name what was placed"


def test_site_artifacts_outlive_the_previews_that_use_them():
    """pr-preview.yml deploys each open pull request's latest site and main's latest site from CI's artifacts."""
    upload = _steps_using(_jobs()["build"], "actions/upload-pages-artifact")[0]
    assert upload["with"]["retention-days"] == 90, upload


def test_deploy_doc_explains_the_previews():
    doc = (ROOT / "docs/dev/DEPLOY.md").read_text()
    assert "## PR previews" in doc and "pr-<n>/" in doc and "#68" in doc


# ---- sharded e2e and skipping a tree that already passed on its pull request (issue #182)

AGGREGATE = "End-to-end (Playwright, software WebGPU)"   # the check name branch status and the docs use
TEST_RUN = re.compile(r"node tests/browser/([A-Za-z0-9_-]+)_test\.mjs")
RESULTS = ("success", "failure", "cancelled", "skipped")
SKIP_IF_TESTED = "needs.tree.outputs.tested != 'true'"


def _vouch_module():
    import importlib.util

    spec = importlib.util.spec_from_file_location("ci_vouch", ROOT / "scripts" / "ci_vouch.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _expr(cond, results, tested, ref="refs/heads/main", event="push", untouched="false"):
    """Evaluate a job condition of ci.yml for the given needs results (a small subset of the expression language: the
    operators, !cancelled() on a run that was not cancelled, needs.<job>.result, needs.tree.outputs.tested and .untouched,
    github.ref / github.event_name)."""
    s = cond.strip()
    if s.startswith("${{"):
        s = s[3:-2]
    s = re.sub(r"needs\.(\w+)\.result", lambda m: repr(results[m[1]]), s)
    s = s.replace("needs.tree.outputs.tested", repr(tested)).replace("needs.tree.outputs.untouched", repr(untouched)).replace("!cancelled()", "True")
    s = s.replace("github.ref", repr(ref)).replace("github.event_name", repr(event))
    s = s.replace("&&", " and ").replace("||", " or ")
    assert re.fullmatch(r"[\s'a-zA-Z_/\-=!()]*", s.replace("==", "").replace("!=", "")), s   # nothing left untranslated
    return eval(s, {"__builtins__": {}}, {"True": True})   # noqa: S307 (our own workflow text, checked above)


def _shard_job():
    return _jobs()["e2e_shards"]


def _shard_of(step):
    m = re.fullmatch(r"matrix\.shard == (\d+)", str(step.get("if", "")))
    return int(m[1]) if m else None


def test_every_ci_e2e_test_runs_in_exactly_one_shard():
    """Each browser test CI runs is one step of e2e_shards whose `if` names exactly one shard of the matrix; every shard has
    tests; no test runs in two steps of the workflow; and the set equals every tests/browser/*_test.mjs that is neither listed
    in tests/browser/slurm-only.txt nor a node-only check of the js job."""
    jobs = _jobs()
    shards = _shard_job()["strategy"]["matrix"]["shard"]
    assert shards == list(range(1, len(shards) + 1)) and 4 <= len(shards) <= 24, shards
    assert _shard_job()["strategy"]["fail-fast"] is False
    seen = {}
    for job_id, job in jobs.items():
        for step in job.get("steps", []):
            for name in TEST_RUN.findall(str(step.get("run", ""))):
                assert name not in seen, f"{name} runs twice: {seen[name]} and {job_id}"
                seen[name] = job_id
    per_shard = {k: [] for k in shards}
    for step in _shard_job()["steps"]:
        names = TEST_RUN.findall(str(step.get("run", "")))
        if not names:
            assert "matrix.shard" not in str(step.get("if", "")), step   # setup and upload steps run in every shard
            continue
        k = _shard_of(step)
        assert len(names) == 1 and k in per_shard, (names, step.get("if"))
        per_shard[k].append(names[0])
    assert all(per_shard.values()), per_shard
    in_shards = [n for v in per_shard.values() for n in v]
    js_only = {n for n, j in seen.items() if j == "js"}
    slurm = {line.split()[0] for line in (ROOT / "tests/browser/slurm-only.txt").read_text().splitlines() if line.strip() and not line.startswith("#")}
    every = {p.name[: -len("_test.mjs")] for p in (ROOT / "tests/browser").glob("*_test.mjs")}
    assert sorted(in_shards) == sorted(every - slurm - js_only), set(in_shards) ^ (every - slurm - js_only)
    assert per_shard[shards[0]][0] == "smoke", "smoke runs first in shard 1"


def test_the_weekly_upstream_run_has_the_same_shards():
    """It runs the tests of each shard of ci.yml by number, so with fewer shards it would leave tests out without a word."""
    text = (ROOT / ".github/workflows/upstream.yml").read_text()
    n = len(_shard_job()["strategy"]["matrix"]["shard"])
    assert f"shard: {list(range(1, n + 1))}" in text and f"${{{{ matrix.shard }}}}/{n}\n" in text


def test_each_shard_gets_the_site_and_uploads_its_own_screenshots():
    job = _shard_job()
    n = len(job["strategy"]["matrix"]["shard"])
    assert job["name"] == f"End-to-end shard ${{{{ matrix.shard }}}}/{n}", job["name"]
    assert _vouch_module().SHARD_JOB.match(job["name"].replace("${{ matrix.shard }}", "1")), "ci_vouch.py finds the shard jobs by name"
    assert set(job["needs"]) == {"tree", "build"}
    uploads = _steps_using(job, "actions/upload-artifact")
    assert len(uploads) == 1 and uploads[0]["if"] == "always()", uploads
    assert uploads[0]["with"]["name"] == "e2e-screenshots-${{ matrix.shard }}", "artifact names must differ per shard"
    assert job["env"]["NODE_OPTIONS"].endswith("tests/browser/watchdog.mjs"), "the per-test time limit applies in every shard"


def test_a_test_that_hangs_is_named_before_the_job_ends_in_every_shard():
    """The job's own time limit would stop a shard without saying which test hung. So each shard says at its start when it has to
    end, with time left for the report and the screenshots, and tests/browser/watchdog.mjs stops a test by then (issue #414)."""
    job = _shard_job()
    says = [i for i, s in enumerate(job["steps"]) if "E2E_JOB_ENDS" in str(s)]
    assert says == [0] and "if" not in job["steps"][0], "the first step of every shard, and no other"
    ends = int(re.search(r"\+ (\d+) \* 60\)\)\" >> \"\$GITHUB_ENV\"$", job["steps"][0]["run"])[1])
    assert ends + 2 <= job["timeout-minutes"], (ends, job["timeout-minutes"])
    limits = {TEST_RUN.findall(s["run"])[0]: s.get("env", {}).get("E2E_TEST_MINUTES") for s in job["steps"] if TEST_RUN.search(str(s.get("run", "")))}
    assert {n: v for n, v in limits.items() if v is not None} == {"runtime": "12"} and "E2E_TEST_MINUTES" not in job["env"], limits
    assert "E2E_JOB_ENDS" in (ROOT / "tests/browser/watchdog.mjs").read_text()


def test_the_aggregate_job_keeps_the_check_name_and_fails_unless_every_shard_passed(tmp_path):
    import subprocess

    jobs = _jobs()
    agg = jobs["e2e"]
    assert agg["name"] == AGGREGATE and [j for j, job in jobs.items() if job.get("name") == AGGREGATE] == ["e2e"]
    # always(): a run cancelled during the shards fails the check instead of skipping it (a skipped required check passes)
    assert set(agg["needs"]) == {"tree", "build", "e2e_shards"} and agg["if"] == "${{ always() }}", agg
    assert agg["permissions"] == {} and not THIRD_PARTY.search(_runs(agg)) and len(agg["steps"]) == 1
    step = agg["steps"][0]
    assert step["env"]["SHARDS"] == "${{ needs.e2e_shards.result }}" and step["env"]["TESTED"] == "${{ needs.tree.outputs.tested }}"
    assert step["env"]["BUILD"] == "${{ needs.build.result }}" and step["env"]["UNTOUCHED"] == "${{ needs.tree.outputs.untouched }}"
    script = tmp_path / "agg.sh"
    script.write_text(step["run"])
    for build in RESULTS:
        for shards in RESULTS:
            for tested, untouched in (("true", "false"), ("false", "true"), ("false", "false"), ("", "")):
                env = {"BUILD": build, "SHARDS": shards, "TESTED": tested, "UNTOUCHED": untouched, "RUN_URL": "u",
                       "GITHUB_STEP_SUMMARY": str(tmp_path / "s"), "PATH": "/usr/bin:/bin"}
                rc = subprocess.run(["bash", "-e", str(script)], env=env, capture_output=True).returncode
                expected = build == "success" and (shards == "success" or ("true" in (tested, untouched) and shards == "skipped"))
                assert (rc == 0) == expected, (build, shards, tested, untouched, rc)   # a failed build fails the check, skipped shards or not
    names = {job.get("name") for job in jobs.values()}
    assert set(_vouch_module().REQUIRED_JOBS) <= names, "ci_vouch.py requires jobs by these names"


def test_the_tree_job_vouches_only_on_a_push_to_main_with_a_read_only_token():
    wf = _load(CI)
    tree = wf["jobs"]["tree"]
    assert _permissions(wf, tree) == {"contents": "read", "actions": "read"}
    assert "needs" not in tree and "if" not in tree, "the tree job always runs, first"
    assert tree["outputs"]["tested"] == "${{ steps.vouch.outcome == 'success' && steps.vouch.outputs.tested == 'true' }}"
    steps = {s.get("id") or s.get("name"): s for s in tree["steps"]}
    assert "git rev-parse 'HEAD^{tree}'" in steps["tree"]["run"]
    mark = _steps_using(tree, "actions/upload-artifact")
    assert len(mark) == 1 and mark[0]["if"] == "github.event_name == 'pull_request' && steps.changes.outputs.untouched != 'true'", mark
    assert mark[0]["with"]["name"] == "tested-tree-${{ steps.tree.outputs.sha }}" == _vouch_module().MARKER_PREFIX + "${{ steps.tree.outputs.sha }}"
    vouch = steps["vouch"]
    assert vouch["if"] == "github.ref == 'refs/heads/main' && github.event_name == 'push'", "Run workflow always runs everything"
    assert vouch["continue-on-error"] is True, "a failure of the lookup runs everything instead of failing the run"
    assert vouch["run"] == 'python3 scripts/ci_vouch.py --tree "$TREE"', "inputs through env, never interpolated in the script"
    assert int(vouch["env"]["E2E_SHARDS"]) == len(_shard_job()["strategy"]["matrix"]["shard"])
    assert not THIRD_PARTY.search(_runs(tree))
    text = yaml.safe_dump(tree["steps"])
    for ref in ("github.event.pull_request", "github.event.workflow_run", "refs/pull/", "github.head_ref"):
        assert ref not in text, ref


def test_only_the_suites_are_skipped_for_a_vouched_tree():
    jobs = _jobs()
    skippable = {j for j, job in jobs.items() if SKIP_IF_TESTED in str(job.get("if", ""))}
    assert skippable == {"python", "js", "e2e_shards"}, skippable
    for job_id in ("python", "js"):
        assert jobs[job_id]["needs"] == "tree" and jobs[job_id]["if"] == f"${{{{ !cancelled() && {SKIP_IF_TESTED} }}}}"
    for tested in ("true", "false", ""):   # "" when the tree job failed: everything runs
        for build in RESULTS:
            r = {"build": build}
            for job_id in ("python", "js", "e2e_shards"):
                runs = _expr(jobs[job_id]["if"], r, tested)
                assert runs == (tested != "true" and (job_id != "e2e_shards" or build == "success")), (job_id, tested, build)
    # the build always runs: production is built afresh from main, never taken from a pull request's artifact
    assert "tree" not in str(jobs["build"].get("needs")) and "tested" not in str(jobs["build"].get("if"))
    assert "tested" not in yaml.safe_dump(jobs["build"]["steps"])


def test_a_pull_request_that_the_browser_tests_have_nothing_to_do_with_skips_them_alone():
    """Issue #414; which files those are is tested in test_ci_browser_tests.py. Only the shards are skipped: the site is built, and the
    other suites run. Such a run marks no tree and never vouches for one, so main runs everything, and main never skips by it."""
    jobs = _jobs()
    said = "needs.tree.outputs.untouched"
    assert [j for j, job in jobs.items() if said in yaml.safe_dump(job)] == ["e2e_shards", "e2e"]
    assert not _expr(jobs["e2e_shards"]["if"], {"build": "success"}, "false", event="pull_request", untouched="true")
    assert _expr(jobs["e2e_shards"]["if"], {"build": "success"}, "false", untouched="")   # the tree job failed: everything runs
    tree = jobs["tree"]
    step = next(s for s in tree["steps"] if s.get("id") == "changes")
    assert step["if"] == "github.event_name == 'pull_request'" and step["continue-on-error"] is True
    assert step["run"] == "python3 scripts/ci_browser_tests.py changed" and "env" not in step
    assert _steps_using(tree, "actions/checkout")[0]["with"]["fetch-depth"] == 2, "the merge and its two parents"
    only = "github.event_name == 'pull_request' && steps.changes.outcome == 'success' && steps.changes.outputs.untouched == 'true'"
    assert tree["outputs"]["untouched"] == f"${{{{ {only} }}}}", "never on main or staging, whatever the step says"


def test_the_site_is_built_and_tested_without_the_files_that_skip_the_tests():
    """So the list in scripts/ci_browser_tests.py cannot hold a file that the site is made of or a browser test reads: the pull
    request that would need one runs every test, and fails."""
    for job_id, job in _jobs().items():
        steps = [str(s.get("run", "")) for s in job["steps"]]
        first = next((i for i, s in enumerate(job["steps"]) if _uses(s, "actions/checkout")), -1) + 1
        assert ("python3 scripts/ci_browser_tests.py take-away" in steps) == (job_id in ("build", "e2e_shards")), job_id
        assert job_id not in ("build", "e2e_shards") or steps.index("python3 scripts/ci_browser_tests.py take-away") == first, job_id


def test_deploy_never_follows_a_failure_and_skips_only_for_a_vouched_tree():
    """Every combination of results of the jobs deploy needs: it deploys only when tree, build and the e2e aggregate passed
    and python and js passed, or were skipped because the tree job vouched for the tree. A failed or cancelled job never
    deploys, a skipped suite without a vouch never deploys, and nothing deploys outside a push or Run workflow on main."""
    import itertools

    deploy = _jobs()["deploy"]
    needs = deploy["needs"]
    assert set(needs) == {"tree", "python", "js", "build", "e2e", "previews"}, needs
    cond = " ".join(deploy["if"].split())
    deployed = 0
    for combo in itertools.product(RESULTS, repeat=len(needs)):
        r = dict(zip(needs, combo))   # with whatever comes of the previews job: main is published without previews then (#443)
        for tested in ("true", "false", ""):
            ok = _expr(cond, r, tested)
            expected = (
                r["tree"] == "success" and r["build"] == "success" and r["e2e"] == "success"
                and all(r[j] == "success" or (tested == "true" and r[j] == "skipped") for j in ("python", "js"))
            )
            assert ok == expected, (r, tested)
            if ok:
                deployed += 1
                assert not {"failure", "cancelled"} & {v for j, v in r.items() if j != "previews"}
            assert not _expr(cond, r, tested, ref="refs/heads/other") and not _expr(cond, r, tested, event="pull_request")
    # vouched: python and js each passed or skipped (4); not vouched ("false" or ""): all passed (2); each for every result of previews
    assert deployed == (4 + 2) * len(RESULTS)


def test_nothing_from_staging_goes_live_by_itself():
    """Everything in ci.yml that leads to the live site asks for main: the deployment, the skipped suites, the collected previews
    and a build without the cache. The branch is named only where its runs start and are not cancelled."""
    jobs = _jobs()
    assert "staging" not in yaml.safe_dump({j: {k: v for k, v in job.items() if k != "steps"} for j, job in jobs.items()})
    results = {n: "success" for n in jobs["deploy"]["needs"]}
    for ref in ("refs/heads/staging", "refs/tags/main"):
        for event in ("push", "workflow_dispatch"):
            assert not _expr(jobs["deploy"]["if"], results, "false", ref=ref, event=event), (ref, event)
    for path in WORKFLOWS:
        assert "refs/heads/staging" not in yaml.safe_dump(_load(path)["jobs"]), path.name


def test_docs_say_rebase_right_before_merging():
    for doc in ("docs/dev/DEPLOY.md", "README.md"):
        assert "rebase" in (ROOT / doc).read_text().lower() and "right before merging" in (ROOT / doc).read_text(), doc
    assert "## Shards" in (ROOT / "docs/dev/E2E.md").read_text()


def test_ci_runs_on_pull_requests_into_any_branch_but_vouches_for_main_only():
    """Stacked pull requests get CI, so pull_request has no branch filter; the guard against a base branch that fakes
    job names and markers is in ci_vouch.py, which trusts only runs of pull requests based on main."""
    on = _on(_load(CI))
    assert on["pull_request"] in (None, {}), on["pull_request"]
    assert on["push"] == {"branches": ["main", "staging"]}, on["push"]
    assert 'base.get("ref") == "main"' in (ROOT / "scripts/ci_vouch.py").read_text()

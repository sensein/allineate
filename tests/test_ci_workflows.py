"""GitHub Actions hardening from the security review (issue #26, docs/security/REVIEW.md M6 / F7).

actions/checkout stores the job's token in .git/config unless `persist-credentials: false` is set, and every later step
(npm install scripts in the Neuroglancer build included) can then read it. The deploy job holds `contents: write`, so its
checkout must not keep the token; deploy_pages.sh pushes with the token URL it gets in DEPLOY_REMOTE instead."""
import pathlib
import re

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
WORKFLOWS = sorted((ROOT / ".github/workflows").glob("*.yml"))


def _load(path):
    return yaml.safe_load(path.read_text())


def _checkouts(workflow):
    for job_id, job in workflow["jobs"].items():
        for step in job.get("steps", []):
            if str(step.get("uses", "")).startswith("actions/checkout@"):
                yield job_id, step


def test_workflows_are_found():
    names = {p.name for p in WORKFLOWS}
    assert {"ci.yml", "live-check.yml"} <= names, names


def test_every_checkout_drops_the_token():
    kept = []
    for path in WORKFLOWS:
        for job_id, step in _checkouts(_load(path)):
            if (step.get("with") or {}).get("persist-credentials") is not False:
                kept.append(f"{path.name}:{job_id}")
    assert not kept, f"actions/checkout keeps the job token in .git/config (set persist-credentials: false): {kept}"


def test_deploy_job_has_write_access_and_a_token_free_checkout():
    deploy = _load(ROOT / ".github/workflows/ci.yml")["jobs"]["deploy"]
    assert deploy["permissions"] == {"contents": "write"}
    checkouts = [s for s in deploy["steps"] if str(s.get("uses", "")).startswith("actions/checkout@")]
    assert len(checkouts) == 1 and checkouts[0]["with"]["persist-credentials"] is False


def test_only_the_deploy_job_can_write():
    for path in WORKFLOWS:
        wf = _load(path)
        assert wf["permissions"] == {"contents": "read"}, f"{path.name}: default permissions must be contents: read"
        for job_id, job in wf["jobs"].items():
            perms = job.get("permissions") or {}
            if (path.name, job_id) != ("ci.yml", "deploy"):
                assert perms.get("contents", "read") == "read", f"{path.name}:{job_id} asks for contents: {perms['contents']}"
        assert "pull_request_target" not in (wf.get(True) or wf.get("on") or {}), f"{path.name} runs on pull_request_target"


def test_deploy_pushes_with_the_token_url_it_is_given():
    """Without a stored credential the push must use DEPLOY_REMOTE: the publish step passes it, deploy_pages.sh pushes to it."""
    deploy = _load(ROOT / ".github/workflows/ci.yml")["jobs"]["deploy"]
    publish = [s for s in deploy["steps"] if "deploy_pages.sh" in str(s.get("run", ""))]
    assert len(publish) == 1
    remote = publish[0]["env"]["DEPLOY_REMOTE"]
    assert "${{ github.token }}" in remote and remote.endswith("github.com/${{ github.repository }}.git"), remote
    script = (ROOT / "scripts/deploy_pages.sh").read_text()
    assert re.search(r'^REMOTE="\$\{DEPLOY_REMOTE:-', script, re.MULTILINE), "deploy_pages.sh must prefer DEPLOY_REMOTE"
    pushes = re.findall(r"^\s*git push .*$", script, re.MULTILINE)
    assert pushes and all('"$REMOTE"' in p for p in pushes), pushes


def test_every_neuroglancer_cache_key_covers_the_patches():
    """build_neuroglancer.sh patches the source (scripts/neuroglancer/*.patch, issue #95): a key without the patches would
    reuse a build made before a patch changed, i.e. an unpatched Neuroglancer, without a word."""
    keys = []
    for job_id, job in _load(ROOT / ".github/workflows/ci.yml")["jobs"].items():
        for step in job.get("steps", []):
            if str(step.get("uses", "")).startswith("actions/cache@") and "ng-dist" in str(step["with"]["path"]):
                keys.append((job_id, step["with"]["key"]))
    assert keys, "no Neuroglancer build cache found"
    for job_id, key in keys:
        assert re.search(r"hashFiles\([^)]*'scripts/build_neuroglancer\.sh'[^)]*'scripts/neuroglancer/\*\*'", key), f"{job_id}: {key}"
    assert any((ROOT / "scripts/neuroglancer").glob("*.patch")), "the patches the key covers"

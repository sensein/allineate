"""The code a recorded run trained with, kept in the repository when its commit is not reachable (reviews of PRs #60
and #50, issue #136).

    python scripts/run_code.py make docs/models/runs/<run> --commit <run commit> --base <commit on main>
    python scripts/run_code.py chain docs/models/runs/ssl-*/ --shared docs/models/runs/patches-ssl --base <commit on main>
    python scripts/run_code.py check docs/models/runs/<run>...

A run records ``git_commit`` in ``run.json``. When that commit was later rebased away (or never pushed), a clone of
the repository cannot check it out. ``make`` writes, next to the run record:

- ``code.patch``: ``git diff --binary <base> <commit> -- src train scripts``, where ``<base>`` is a commit on main (the
  run commit's merge base with main, so it stays reachable);
- ``CODE.json``: both commits, the paths, the git tree id of each path at the run commit and the patch's sha256.

``chain`` does the same for many runs that trained at a few commits of one branch (the SSL study: 48 runs, 8
commits). It writes one patch per commit into a shared directory, each from the previous commit of the chain (the
first from ``<base>``), so the archive holds every change once; each run's ``CODE.json`` lists the patches to apply in
order. It also copies ``git_dirty`` from ``run.json``: a run that started with uncommitted changes to tracked files
gets ``uncommitted_changes: "not recorded"``, because those changes were never saved anywhere. Its commit's code is
rebuilt exactly, but the run's own code is not, and ``check`` says so. ``--file eval_groups.json:code_commit`` adds
the code of other files of the records that name their own commit (files made later by other code; diffed from
``--file-base`` when given), and marks such files that name no commit as ``code: "not recorded"``.

``check`` rebuilds the code from those files alone: a detached worktree of ``<base>`` in a temporary directory, ``git
apply`` of each patch in order, then the tree ids of the paths must equal the recorded ones (exit 0), else it reports
which differ (exit 1). Tree ids name content, not history, so this proves the rebuilt files are byte for byte the ones
the run's commit held. It needs ``<base>`` in the clone (a full clone, not a shallow one); the run commits themselves
are not needed."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

PATHS = ("src", "train", "scripts")
NOT_RECORDED = "not recorded"


def git(*args, cwd=None, inp=None) -> str:
    return subprocess.run(["git", *args], cwd=cwd, input=inp, capture_output=True, text=True, check=True).stdout.strip()


def trees(commit, paths=PATHS, cwd=None) -> dict:
    """Git tree id of each path at ``commit`` (None where the path does not exist)."""
    out = {}
    for p in paths:
        try:
            out[p] = git("rev-parse", f"{commit}:{p}", cwd=cwd)
        except subprocess.CalledProcessError:
            out[p] = None
    return out


def _diff(base, commit, paths, cwd=None) -> bytes:
    return subprocess.run(["git", "diff", "--binary", base, commit, "--", *paths], cwd=cwd, capture_output=True,
                          check=True).stdout


def make(record, commit, base, paths=PATHS, cwd=None) -> dict:
    record = Path(record)
    commit, base = git("rev-parse", commit, cwd=cwd), git("rev-parse", base, cwd=cwd)
    patch = _diff(base, commit, paths, cwd)
    (record / "code.patch").write_bytes(patch)
    info = {"run_commit": commit, "base": base, "paths": list(paths), "trees": trees(commit, paths, cwd),
            "patch": "code.patch", "patch_sha256": hashlib.sha256(patch).hexdigest(),
            "note": "the run's code is <base> (a commit on main) with code.patch applied; "
                    "python scripts/run_code.py check <this directory> verifies it by git tree ids"}
    (record / "CODE.json").write_text(json.dumps(info, indent=1) + "\n")
    return info


def _is_ancestor(a, b, cwd=None) -> bool:
    return subprocess.run(["git", "merge-base", "--is-ancestor", a, b], cwd=cwd, capture_output=True).returncode == 0


def make_chain(shared, commits, base, paths=PATHS, cwd=None) -> dict:
    """{commit: {base, patches, patch_sha256, trees}} for ``commits``: one patch per commit written to ``shared``
    (``<commit[:12]>.patch``), from the latest earlier commit of the list that is its ancestor, else from ``base``.
    ``patches`` (file names in ``shared``) rebuild the commit's ``paths`` when applied in order to ``base``."""
    shared = Path(shared)
    shared.mkdir(parents=True, exist_ok=True)
    base = git("rev-parse", base, cwd=cwd)
    full = [git("rev-parse", c, cwd=cwd) for c in dict.fromkeys(commits)]
    if not all(_is_ancestor(base, c, cwd) for c in full):
        raise ValueError(f"base {base[:12]} is not an ancestor of every commit")
    # ancestors first: by the number of commits from base
    order = sorted(full, key=lambda c: int(git("rev-list", "--count", f"{base}..{c}", cwd=cwd)))
    out = {}
    for c in order:
        prev = next((p for p in reversed(list(out)) if _is_ancestor(p, c, cwd)), None)
        patch = _diff(prev or base, c, paths, cwd)
        chain, sums = (list(out[prev]["patches"]), list(out[prev]["patch_sha256"])) if prev else ([], [])
        if patch:                                        # no file for a commit whose paths equal its predecessor's
            name = f"{c[:12]}.patch"
            (shared / name).write_bytes(patch)
            chain.append(name)
            sums.append(hashlib.sha256(patch).hexdigest())
        out[c] = {"base": base, "patches": chain, "patch_sha256": sums, "trees": trees(c, paths, cwd)}
    return out


def _code_entry(commit, info, rel, paths) -> dict:
    return {"commit": commit, "base": info["base"], "paths": list(paths), "trees": info["trees"],
            "patch": [f"{rel}/{p}" for p in info["patches"]], "patch_sha256": info["patch_sha256"]}


def chain(records, shared, base, paths=PATHS, files=(), file_base=None, cwd=None) -> dict:
    """Write the shared patches and each record's ``CODE.json`` (see the module docstring). ``files``: (file name,
    key) pairs of other files of a record that name the commit of the code that made them (``eval_groups.json``,
    ``code_commit``); each such file of a record gets an entry under ``files`` in its ``CODE.json``: the rebuilt code
    of that commit (diffed from ``file_base`` when given, else joining the chain), or ``code: "not recorded"`` when
    the file names no commit. Returns {commit: info}."""
    records = [Path(r) for r in records]
    runs = {r: json.loads((r / "run.json").read_text()) for r in records}
    commits = [git("rev-parse", runs[r]["git_commit"], cwd=cwd) for r in records]
    named = {}                                           # record -> {file: commit or None}
    for r in records:
        for f, key in files:
            if (r / f).exists():
                c = json.loads((r / f).read_text()).get(key)
                named.setdefault(r, {})[f] = git("rev-parse", c, cwd=cwd) if c else None
    file_commits = list(dict.fromkeys(c for d in named.values() for c in d.values() if c))
    infos = make_chain(shared, commits + ([] if file_base else file_commits), base, paths, cwd)
    if file_base and file_commits:
        infos.update(make_chain(shared, file_commits, file_base, paths, cwd))
    for r, c in zip(records, commits):
        rel = os.path.relpath(Path(shared).resolve(), r.resolve())
        dirty = bool(runs[r].get("git_dirty"))
        e = _code_entry(c, infos[c], rel, paths)
        info = {"run_commit": c, **{k: v for k, v in e.items() if k != "commit"}, "git_dirty": dirty,
                "uncommitted_changes": NOT_RECORDED if dirty else "none (git_dirty false)",
                "note": ("the code of run_commit is <base> (a commit on main) with the patches applied in order; python "
                         "scripts/run_code.py check <this directory> verifies it by git tree ids. "
                         + ("This run started with uncommitted changes to tracked files (git_dirty), which were not "
                            "saved: its own code cannot be rebuilt, only its commit's." if dirty else
                            "git_dirty was false (no uncommitted change to a tracked file), so this is the run's code."))}
        if r in named:
            info["files"] = {f: _code_entry(fc, infos[fc], rel, paths) if fc else
                             {"commit": None, "code": NOT_RECORDED, "note": f"{f} names no commit"}
                             for f, fc in named[r].items()}
        (r / "CODE.json").write_text(json.dumps(info, indent=1) + "\n")
    return infos


def _as_list(x):
    return [x] if isinstance(x, str) else list(x)


_BUILT = {}                                 # (base, patches, paths) -> rebuilt trees, so shared chains build once


def rebuild(record, entry, cwd=None):
    """Rebuilt tree ids of ``entry`` (a CODE.json or one of its ``files`` entries) from its base and patches, or a
    string saying what failed."""
    record = Path(record).resolve()
    patches = [record / p for p in _as_list(entry["patch"])]
    sums = _as_list(entry["patch_sha256"])
    for p, s in zip(patches, sums):
        if hashlib.sha256(p.read_bytes()).hexdigest() != s:
            return f"{p.name} (sha256 differs from CODE.json)"
    key = (entry["base"], tuple(str(p.resolve()) for p in patches), tuple(entry["paths"]))
    if key not in _BUILT:
        with tempfile.TemporaryDirectory() as tmp:
            wt = Path(tmp) / "wt"
            git("worktree", "add", "-q", "--detach", str(wt), entry["base"], cwd=cwd)
            try:
                for p in patches:
                    subprocess.run(["git", "apply", "--binary", "--whitespace=nowarn", str(p)], cwd=wt, check=True,
                                   capture_output=True)
                git("add", "-A", cwd=wt)                 # a fresh worktree: only the patches changed it
                tree = git("write-tree", cwd=wt)
                _BUILT[key] = trees(tree, entry["paths"], cwd=wt)
            finally:
                git("worktree", "remove", "--force", str(wt), cwd=cwd)
    return _BUILT[key]


def check(record, cwd=None) -> list:
    """Paths whose rebuilt tree differs from the recorded one (empty: the code is reproduced exactly); entries of
    ``files`` report as ``<file>:<path>`` (those that name no commit are skipped: there is nothing to rebuild)."""
    record = Path(record).resolve()
    info = json.loads((record / "CODE.json").read_text())
    bad = []
    for name, e in [(None, info)] + sorted((k, v) for k, v in (info.get("files") or {}).items() if v.get("commit")):
        got = rebuild(record, e, cwd)
        if isinstance(got, str):
            bad.append(got if name is None else f"{name}:{got}")
            continue
        bad += [p if name is None else f"{name}:{p}" for p in e["paths"] if got.get(p) != e["trees"].get(p)]
    return bad


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("command", choices=["make", "chain", "check"])
    ap.add_argument("records", nargs="+", help="run record directories (docs/models/runs/<run>)")
    ap.add_argument("--commit", help="make: the run's commit (run.json git_commit by default)")
    ap.add_argument("--base", help="make, chain: a commit on main to diff from (default: the merge base with origin/main)")
    ap.add_argument("--shared", help="chain: directory for the shared patches")
    ap.add_argument("--file", action="append", default=[], help="chain: file:key, a record file naming its code's commit")
    ap.add_argument("--file-base", help="chain: a commit on main to diff the --file commits from")
    a = ap.parse_args(argv)
    bad = 0
    if a.command == "chain":
        if not a.shared or not a.base:
            ap.error("chain needs --shared and --base")
        infos = chain(a.records, a.shared, a.base, files=[tuple(x.split(":", 1)) for x in a.file], file_base=a.file_base)
        print(f"{len(a.records)} records, {len(infos)} commits, patches in {a.shared}")
        return 0
    for r in a.records:
        if a.command == "make":
            commit = a.commit or json.loads((Path(r) / "run.json").read_text())["git_commit"]
            base = a.base or git("merge-base", commit, "origin/main")
            info = make(r, commit, base)
            print(f"{r}: code.patch from {info['base'][:12]} to {info['run_commit'][:12]}, trees {info['trees']}")
        else:
            diff = check(r)
            info = json.loads((Path(r) / "CODE.json").read_text())
            state = "code reproduced exactly" if not diff else "DIFFERS in " + ", ".join(diff)
            if not diff and info.get("uncommitted_changes") == NOT_RECORDED:
                state = "commit's code reproduced exactly; the run's uncommitted changes were not recorded"
            missing = [f for f, e in (info.get("files") or {}).items() if not e.get("commit")]
            if missing:
                state += f"; code of {', '.join(missing)} not recorded"
            print(f"{r}: {state}")
            bad += bool(diff)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())

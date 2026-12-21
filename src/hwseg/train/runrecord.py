"""Small copies of a run's records for the repository, without personal paths or node names (issue #12).

    python -m hwseg.train.runrecord RUN_DIR [RUN_DIR ...] [--out docs/models/runs] [--work DIR] [--repo DIR ...]

A model card cites these copies, so its numbers can be checked from the repository and outlive scratch. For each run
the files in ``FILES`` that exist are copied to ``OUT/<run directory name>/``:

- absolute paths inside a repository checkout become ``${REPO}/...`` (the checkouts are this one, ``--repo``, and the
  ones the run's own records point at: ``data.manifest`` and the trainer command), paths under the work directory
  (``--work``, default ``$HWSEG_WORK``) become ``${HWSEG_WORK}/...``;
- host and node names are dropped (``hardware.host``, ``SLURMD_NODENAME``, node lists), and a PI's partition
  (``pi_<user name>``) becomes ``pi_*`` (``SLURM_JOB_PARTITION``, ``partition``; issue #100), also in older records;
- ``RECORD.json`` lists the copies with their sha256 and the newest checkpoint's name and sha256 (the weights stay in
  the work directory).

``scrub_text`` refuses (ValueError) text that still holds an absolute path, the user's name or a node name, so nothing
personal is written by mistake. Checkpoints, ONNX files, GPU samples and con-duct logs are not copied."""
from __future__ import annotations

import argparse
import getpass
import hashlib
import json
import os
import re
import sys
from pathlib import Path

from ..slurm import public_partition

FILES = ("config.yaml", "run.json", "starts.jsonl", "segments.jsonl", "DONE.json", "eval.json", "eval_reeval.json",
         "metrics.jsonl", "onnx/unet3d.onnx.json")
DROP_KEYS = {"host", "hostname", "SLURMD_NODENAME", "SLURM_JOB_NODELIST", "SLURM_NODELIST", "SLURM_TOPOLOGY_ADDR",
             "SLURM_SUBMIT_HOST"}
REPO_MARKERS = ("bank-manifests/", "src/hwseg/", "train/configs/", "demo/", "docs/")
_ABS = re.compile(r"(?<![\w:/${}.~-])/(?:[\w.+-]+/)+[\w.+-]*")
_NODE = re.compile(r"\bnode\d{3,}\b")


def repo_roots(text: str) -> set[str]:
    """Repository checkouts named in a run's records: the part of an absolute path before a known repo directory."""
    roots = set()
    for m in _ABS.finditer(text):
        p = m.group(0)
        for mk in REPO_MARKERS:
            i = p.find("/" + mk)
            if i > 0:
                roots.add(p[:i])
    return roots


def scrub_text(text: str, work: str | None, repos=(), user: str | None = None) -> str:
    """Replace repository and work-directory prefixes, then refuse anything personal that is left."""
    pairs = [(str(r).rstrip("/"), "${REPO}") for r in repos if r] + ([(str(work).rstrip("/"), "${HWSEG_WORK}")] if work else [])
    for prefix, token in sorted(pairs, key=lambda p: -len(p[0])):         # longest first: a clone inside the work dir
        text = text.replace(prefix, token)
    left = sorted({m.group(0) for m in _ABS.finditer(text)} | set(_NODE.findall(text)))
    user = user if user is not None else getpass.getuser()
    if user and len(user) >= 3 and re.search(rf"(?<![A-Za-z]){re.escape(user)}(?![A-Za-z])", text):
        left.append(f"user name {user!r}")
    if left:
        raise ValueError(f"personal or machine-specific strings left: {left[:5]}")
    return text


PARTITION_KEYS = {"SLURM_JOB_PARTITION", "partition"}


def _drop(obj):
    if isinstance(obj, dict):
        return {k: public_partition(v) if k in PARTITION_KEYS and isinstance(v, str) else _drop(v)
                for k, v in obj.items() if k not in DROP_KEYS}
    if isinstance(obj, list):
        return [_drop(v) for v in obj]
    return obj


def scrub_file(name: str, text: str, work, repos, user=None) -> str:
    if name.endswith(".json"):
        text = json.dumps(_drop(json.loads(text)), indent=1) + "\n"
    elif name.endswith(".jsonl"):
        text = "".join(json.dumps(_drop(json.loads(line))) + "\n" for line in text.splitlines() if line.strip())
    return scrub_text(text, work, repos, user)


def _sha256(path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def record(rdir, out, work=None, repos=(), user=None) -> dict:
    """Copy one run's records to ``out/<run name>/``; returns RECORD.json's content."""
    from . import config as C
    rdir = Path(rdir).resolve()
    work = work or os.environ.get("HWSEG_WORK")
    work = str(Path(work).resolve()) if work else None
    texts = {n: (rdir / n).read_text() for n in FILES if (rdir / n).is_file()}
    if "run.json" not in texts:
        raise FileNotFoundError(f"{rdir}: no run.json (not a run directory)")
    roots = {str(C.ROOT), *map(str, repos)} | set().union(*(repo_roots(t) for t in texts.values()))
    dest = Path(out) / rdir.name
    dest.mkdir(parents=True, exist_ok=True)
    files = {}
    for n, t in texts.items():
        name = "onnx.json" if n.startswith("onnx/") else n
        (dest / name).write_text(scrub_file(n, t, work, roots, user))
        files[name] = _sha256(dest / name)
    cks = sorted((rdir / "checkpoints").glob("ckpt-*.pt"))
    rec = {"run": rdir.name, "source": scrub_text(str(rdir), work, roots, user), "files": files,
           "checkpoint": {"name": cks[-1].name, "sha256": _sha256(cks[-1])} if cks else None,
           "note": "copies of the run's records by hwseg.train.runrecord: paths made relative to ${REPO} (a checkout of "
                   "this repository) or ${HWSEG_WORK} (the work directory), host and node names dropped. Weights and "
                   "ONNX files stay in the work directory; their sha256 are here and in onnx.json."}
    (dest / "RECORD.json").write_text(json.dumps(rec, indent=1) + "\n")
    return rec


def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m hwseg.train.runrecord", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("run_dirs", nargs="+")
    ap.add_argument("--out", default="docs/models/runs")
    ap.add_argument("--work", help="work directory (default $HWSEG_WORK)")
    ap.add_argument("--repo", action="append", default=[], help="another repository checkout the records may name")
    a = ap.parse_args(argv)
    for r in a.run_dirs:
        rec = record(r, a.out, a.work, a.repo)
        print(f"{rec['run']}: {len(rec['files'])} files")
    return 0


if __name__ == "__main__":
    sys.exit(main())

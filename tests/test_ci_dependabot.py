"""Dependabot's npm holds must match what the lockfile can install (#41, #99).

typescript-eslint pins a peer range on typescript. A Dependabot TypeScript bump outside that range breaks npm ci (ERESOLVE)
and the lint, as TypeScript 7.0.2 did in #41. The ignore entry must therefore hold every version from the lowest locked
ceiling on. It may hold more (a later typescript-eslint bump raises the ceiling; the hold is then only conservative), but
never less. @types/node stays on the engines floor's major, the version CI runs, so a later Node's APIs fail the typecheck.
"""
import json
import pathlib
import re

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]


def _version(text):
    parts = [int(p) for p in text.split(".")]
    return tuple(parts + [0] * (3 - len(parts)))


def _ceiling(peer_range):
    """The exclusive upper bound of an npm range such as '>=4.8.4 <6.1.0' (union over '||'); None when a part is unbounded."""
    bounds = []
    for part in peer_range.split("||"):
        upper = []
        for op, text in re.findall(r"(<=|<|\^|~)\s*(\d+(?:\.\d+){0,2})", part):
            major, minor, patch = _version(text)
            upper.append(
                {
                    "<": (major, minor, patch),
                    "<=": (major, minor, patch + 1),
                    "^": (major + 1, 0, 0) if major else (0, minor + 1, 0),
                    "~": (major, minor + 1, 0),
                }[op]
            )
        if not upper:
            return None
        bounds.append(min(upper))
    return max(bounds)


def _floor(versions):
    """The lower bound of a Dependabot ignore entry written as ['>=X']."""
    assert len(versions) == 1, versions
    match = re.fullmatch(r">=\s*(\d+(?:\.\d+){0,2})", versions[0].strip())
    assert match, f"expected an open range '>=X', got {versions[0]!r}"
    return _version(match.group(1))


def _npm_ignores():
    config = yaml.safe_load((ROOT / ".github/dependabot.yml").read_text())
    (npm,) = [u for u in config["updates"] if u["package-ecosystem"] == "npm"]
    return {entry["dependency-name"]: entry.get("versions") for entry in npm.get("ignore", [])}


def _lock():
    return json.loads((ROOT / "package-lock.json").read_text())["packages"]


def test_parsers():
    assert _ceiling(">=4.8.4 <6.1.0") == (6, 1, 0)
    assert _ceiling(">=4.8.4") is None
    assert _ceiling("^4 || >=5 <7") == (7, 0, 0) and _ceiling("^4 || >=5") is None
    assert _ceiling("~6.0.1") == (6, 1, 0) and _ceiling("^0.3.1") == (0, 4, 0)
    assert _ceiling(">=4 <=6.0.3") == (6, 0, 4)
    assert _floor([">=6.1.0"]) == (6, 1, 0) and _floor([">=7"]) == (7, 0, 0)


def test_typescript_hold_starts_at_the_locked_peer_ceiling():
    packages = _lock()
    ceilings = {}
    for path, meta in packages.items():
        peer = (meta.get("peerDependencies") or {}).get("typescript")
        if peer and _ceiling(peer) is not None:
            ceilings[path] = _ceiling(peer)
    assert ceilings, "no locked package caps typescript: drop the Dependabot hold"
    lowest = min(ceilings.values())
    hold = _floor(_npm_ignores()["typescript"])
    locked = _version(packages["node_modules/typescript"]["version"])
    capping = sorted(p for p, c in ceilings.items() if c == lowest)
    assert hold <= lowest, f"the typescript hold starts at {hold}, so Dependabot may propose {lowest}+ that {capping} reject"
    assert locked < hold, f"the hold {hold} covers the locked typescript {locked}"


def test_types_node_stays_on_the_engines_floor():
    pkg = json.loads((ROOT / "package.json").read_text())
    floor_major = min(int(m) for m in re.findall(r"(?:\^|>=|~)?\s*(\d+)(?:\.\d+){0,2}", pkg["engines"]["node"]))
    assert _floor(_npm_ignores()["@types/node"]) == (floor_major + 1, 0, 0)
    assert _version(_lock()["node_modules/@types/node"]["version"])[0] == floor_major
    ci = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())
    nodes = {
        (step.get("with") or {}).get("node-version")
        for job in ci["jobs"].values()
        for step in job.get("steps", [])
        if str(step.get("uses", "")).startswith("actions/setup-node@")
    }
    assert nodes == {floor_major}, f"CI runs Node {nodes}, the engines floor is {floor_major}"

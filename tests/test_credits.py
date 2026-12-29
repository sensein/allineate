"""The credits (packages/app/site/credits.json, issue #161) cannot drift from what the site ships.

The About panel renders packages/app/site/credits.json. This test fails when a package the page bundles or vendors (scripts/build.mjs
VENDOR, the runtimes pinned in packages/app/site/vendor/runtime.js with the Pyodide wheels, the Neuroglancer pin in
scripts/build_neuroglancer.sh), a vendored port's licence file (packages/app/site/vendor/) or a model in the registry
(packages/app/site/models/registry.json) has no credits entry, when a pinned version differs from the one credited, or when a licence
file, a model card or a cited publication that the credits link to does not exist. CITATION.cff is checked too.
"""

import copy
import json
import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
DEMO = ROOT / "packages" / "app" / "site"
CREDITS = DEMO / "credits.json"
GH = "https://github.com/sensein/allineate/blob/main/"
SECTIONS = ("data", "software_page", "software_build", "models", "publications", "ontologies", "design_references", "ai", "people", "licences")
SPDX = re.compile(r"^[A-Za-z0-9.+-]+( (OR|AND|WITH) [A-Za-z0-9.+-]+)*$")


def load():
    return json.loads(CREDITS.read_text())


def bundled():
    """{id: version} of everything the page bundles or vendors, read from the build files themselves."""
    out = {}
    pkg = json.loads((ROOT / "package.json").read_text())["dependencies"]
    for name in re.findall(r"\bpkg:\s*'([^']+)'", (ROOT / "scripts/build.mjs").read_text()):
        out[name] = pkg[name]
    rt = (DEMO / "vendor/runtime.js").read_text()
    for name, version in re.findall(r"\bname:\s*'([^']+)',\s*\n\s*version:\s*'([^']+)'", rt):
        # a second pinned version of the same package (onnxruntime-web for the exported U-Nets, #15) is its own entry
        out[name if out.get(name, version) == version else f"{name}@{version}"] = version
    for name, version in re.findall(r"'([a-z0-9_]+)-([0-9][^-]*)-cp\d+-cp\d+-[^']+\.whl'\s*:", rt):
        out[name] = version
    commit = re.search(r'NG_COMMIT="\$\{NG_COMMIT:-([0-9a-f]{40})\}"', (ROOT / "scripts/build_neuroglancer.sh").read_text()).group(1)
    out["neuroglancer"] = commit
    return out


def built_licences():
    """The licence files that `npm run build` copies from the packages it vendors, as site paths. They are not in the repository (#646);
    the build stops when a package has none, and tests/browser/about_test.mjs checks that the site serves them."""
    return {f"vendor/LICENSE-{name}" for name in re.findall(r"\bpkg:\s*'([^']+)'", (ROOT / "scripts/build.mjs").read_text())}


def licence_files():
    """The licence and notice files the site serves next to vendored code, as site paths (vendor/LICENSE-fzstd, ...)."""
    kept = {str(p.relative_to(DEMO)) for p in (DEMO / "vendor").iterdir() if re.match(r"(LICENSE|NOTICE)-", p.name)}
    return sorted(kept | built_licences())


def registry_ids():
    return [m["id"] for m in json.loads((DEMO / "models/registry.json").read_text())["models"]]


def problems(c):
    """Everything wrong with credits `c`, as messages (empty when complete)."""
    out = []
    for s in SECTIONS:
        if s not in c:
            out.append(f"section {s} missing")
    page = {e["id"]: e for e in c.get("software_page", [])}
    for name, version in bundled().items():
        e = page.get(name)
        if e is None:
            out.append(f"{name} is bundled or vendored in the page but has no software_page entry")
        elif name == "neuroglancer":
            if e.get("commit") != version:
                out.append(f"neuroglancer is built from {version}, the credits name {e.get('commit')}")
        elif e.get("version") != version:
            out.append(f"{name} {version} is pinned, the credits say {e.get('version')}")
    linked = set()
    for e in c.get("software_page", []) + c.get("software_build", []) + c.get("design_references", []) + c.get("ontologies", []):
        for k in ("id", "name", "licence", "url", "used_for"):
            if not e.get(k):
                out.append(f"{e.get('id', e.get('name'))}: no {k}")
        if e.get("licence") and not SPDX.match(e["licence"]):
            out.append(f"{e.get('id')}: licence {e['licence']!r} is not an SPDX expression")
        linked |= {e[k] for k in ("licence_file", "notice_file") if e.get(k)}
    for f in licence_files():
        if f not in linked:
            out.append(f"{f} is served but no software entry links it (licence_file / notice_file)")
    served = {l["file"] for l in c.get("licences", []) if l.get("file")}
    for f in licence_files():
        if f not in served:
            out.append(f"{f} is served but not listed under licences")
    for f in sorted(linked | served):
        if f not in built_licences() and not (DEMO / f).is_file():
            out.append(f"the credits link {f}, which does not exist under packages/app/site/")
    for l in c.get("licences", []):
        if not (l.get("file") or l.get("url")):
            out.append(f"licence {l.get('name')}: no file or url")
    seen = {}
    for m in c.get("models", []):
        for i in m.get("ids", []):
            if i in seen:
                out.append(f"model {i} is credited twice")
            seen[i] = m
        for u in m.get("cards", []):
            if not u.startswith(GH) or not (ROOT / u[len(GH):]).is_file():
                out.append(f"model card {u} does not exist in the repository")
    reg = registry_ids()
    for i in reg:
        if i not in seen:
            out.append(f"model {i} is in the registry but has no credits entry")
    for i in seen:
        if i not in reg:
            out.append(f"model {i} is credited but not in the registry")
    pubs = {p["id"] for p in c.get("publications", [])}
    for p in c.get("publications", []):
        if not p.get("citation") or not p.get("url") or not p.get("used_for"):
            out.append(f"publication {p.get('id')}: needs citation, url and used_for")
        if p.get("doi") and p["url"] != "https://doi.org/" + p["doi"]:
            out.append(f"publication {p['id']}: url is not the DOI's")
    for e in c.get("software_page", []) + c.get("software_build", []) + c.get("models", []):
        for ref in e.get("cites", []):
            if ref not in pubs:
                out.append(f"{e.get('id', e.get('name'))} cites {ref}, which is not under publications")
    return out


def test_credits_cover_everything_the_site_ships():
    assert problems(load()) == []


def test_the_check_catches_a_missing_entry():
    c = load()
    for drop, expect in [
        (lambda c: c["software_page"].remove(next(e for e in c["software_page"] if e["id"] == "fzstd")), "fzstd is bundled"),
        (lambda c: c["software_page"].remove(next(e for e in c["software_page"] if e["id"] == "scipy")), "scipy is bundled"),
        (lambda c: next(e for e in c["software_page"] if e["id"] == "pyodide").update(version="0.0.1"), "pyodide 314"),
        (lambda c: next(e for e in c["software_page"] if e["id"] == "neuroglancer").update(commit="0" * 40), "neuroglancer is built from"),
        (lambda c: c["models"][0]["ids"].pop(0), "is in the registry but has no credits entry"),
        (lambda c: c["licences"].append({"name": "x", "licence": "MIT", "file": "vendor/LICENSE-missing"}), "does not exist under packages/app/site/"),
        (lambda c: c["licences"].remove(next(l for l in c["licences"] if l.get("file") == "vendor/LICENSE-fzstd")), "not listed under licences"),
        (lambda c: c["publications"].pop(0), "which is not under publications"),
    ]:
        m = copy.deepcopy(c)
        drop(m)
        found = problems(m)
        assert any(expect in p for p in found), (expect, found)


def test_every_section_has_entries_or_says_why_not():
    c = load()
    for s in ("data", "software_page", "software_build", "models", "publications", "design_references", "licences"):
        assert c[s], s
    assert c["ontologies"] or c["ontologies_note"]
    ai = c["ai"]
    assert ai["summary"] and ai["used_for"] and ai["checking"] and ai["models_in_app"] and ai["not_used_for"]
    assert c["people"]["contributors"] and c["people"]["maintainers"]
    assert c["project"]["summary"]  # About begins with it, as the front page does (#444)


def test_funding_lists_each_award_with_its_page_in_nih_reporter_and_the_readme_says_the_same():
    """The funding of allineate (#444); the funding of each dataset stays with the dataset."""
    pp = load()["people"]
    awards = [f["award"] for f in pp["funding"]]
    assert awards == ["R24MH117295", "UM1MH134812", "UM1NS132358", "U24MH136628"]
    for f in pp["funding"]:
        assert f["title"] and re.fullmatch(r"https://reporter\.nih\.gov/project-details/\d+", f["url"]), f
    note = pp["funding_note"]
    assert note.startswith("This work was supported by the National Institutes of Health awards ")
    assert all(a in note for a in awards)
    readme = " ".join((ROOT / "README.md").read_text().split())
    assert note in readme

def test_dandi_dataset_is_credited_with_its_licence():
    d = next(e for e in load()["data"] if e["id"] == "dandi-000108")
    assert d["licence"] == "CC-BY-4.0" and d["url"].endswith("/000108") and d["citation"] and d["contributors"]


def test_citation_cff():
    cff = yaml.safe_load((ROOT / "CITATION.cff").read_text())
    assert cff["cff-version"] == "1.2.0" and cff["license"] == "Apache-2.0"
    assert cff["repository-code"] == "https://github.com/sensein/allineate"
    authors = {f"{a['given-names']} {a['family-names']}" for a in cff["authors"]}
    assert authors == set(load()["people"]["contributors"])
    assert not any("orcid" in a for a in cff["authors"]) or all(a["orcid"].startswith("https://orcid.org/") for a in cff["authors"])
    ng = next(r for r in cff["references"] if r["title"] == "Neuroglancer")
    assert ng["commit"] == bundled()["neuroglancer"]

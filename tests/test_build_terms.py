"""scripts/build_terms.py (issue #288): only the pinned bytes are used, and a list holds what the page reads."""

import hashlib
import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("build_terms", ROOT / "scripts" / "build_terms.py")
bt = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bt)

OBO = b"""format-version: 1.2

[Term]
id: UBERON:1
name: brain
is_a: UBERON:9 {source="x"} ! organ

[Term]
id: UBERON:2
name: claustrum
synonym: "claustrum of brain" EXACT []
synonym: "near thing" RELATED []
is_a: UBERON:8 ! gray matter
relationship: part_of UBERON:1 ! brain

[Term]
id: UBERON:3
name: gone
is_obsolete: true
relationship: part_of UBERON:1 ! brain

[Term]
id: UBERON:9
name: organ

[Term]
id: CL:1
name: cell
"""
CSV = b"identifier,annotation_value,parent_identifier,name,abbreviation\nHOMBA:1,1,,brain,Br\nHOMBA:2,2,HOMBA:1,claustrum,Cla\n"
UBERON = {"id": "uberon", "prefix": "UBERON", "title": "t", "iri": "http://x/", "version": "1", "license": "l", "credit": "c", "url": "u", "roots": ["UBERON:1"]}


def test_a_list_from_an_obo_file_holds_the_parts_of_its_roots():
    made = bt.small(UBERON, bt.obo(OBO, UBERON))
    assert made["terms"] == [["1", "brain", "", [], -1], ["2", "claustrum", "", ["claustrum of brain"], 0]]
    assert made["version"] == "1" and made["license"] == "l"


def test_a_list_from_the_allen_table():
    src = {**UBERON, "id": "homba", "prefix": "HOMBA"}
    assert bt.small(src, bt.allen_csv(CSV, src))["terms"] == [["1", "brain", "Br", [], -1], ["2", "claustrum", "Cla", [], 0]]


def test_other_bytes_than_the_pinned_ones_are_refused(tmp_path, monkeypatch):
    class Answer:
        def __init__(self, data):
            self.data = data

        def read(self):
            return self.data

        __enter__ = lambda self: self  # noqa: E731
        __exit__ = lambda self, *a: None  # noqa: E731

    monkeypatch.setattr(bt.urllib.request, "urlopen", lambda url, timeout: Answer(b"changed"))
    src = {**UBERON, "sha256": hashlib.sha256(b"right").hexdigest()}
    with pytest.raises(ValueError, match="other bytes"):
        bt.fetch(src, tmp_path)
    monkeypatch.setattr(bt.urllib.request, "urlopen", lambda url, timeout: Answer(b"right"))
    assert bt.fetch(src, tmp_path) == b"right"
    monkeypatch.setattr(bt.urllib.request, "urlopen", lambda url, timeout: pytest.fail("the cache was not used"))
    assert bt.fetch(src, tmp_path) == b"right"


def test_the_pins_name_https_or_purl_sources_with_a_license():
    for src in json.loads(bt.LOCK.read_text()):
        assert src["url"].startswith(("https://", "http://purl.obolibrary.org/")) and len(src["sha256"]) == 64
        assert src["license"].startswith("CC BY") and src["version"].split(" ")[0] in src["url"]

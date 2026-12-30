"""scripts/build_catalog.py (issue #150): the listing stays on the DANDI API host, is bounded and sorted; ids are checked."""

import importlib.util
from pathlib import Path

import pytest

SPEC = importlib.util.spec_from_file_location("build_catalog", Path(__file__).resolve().parents[1] / "scripts" / "build_catalog.py")
bc = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bc)


def pages(monkeypatch, answers):
    seen = []

    def fake(url):
        seen.append(url)
        return answers[len(seen) - 1]

    monkeypatch.setattr(bc, "get_json", fake)
    return seen


def test_listing_follows_next_on_the_api_host_and_sorts(monkeypatch):
    nxt = f"{bc.API}/assets/?page=2"
    seen = pages(monkeypatch, [{"results": [{"path": "b"}], "next": nxt}, {"results": [{"path": "a"}], "next": None}])
    assert [r["path"] for r in bc.listing("*.json")] == ["a", "b"]
    assert seen[1] == nxt


@pytest.mark.parametrize("nxt", ["https://evil.example/assets/?page=2", "http://api.dandiarchive.org/x", "file:///etc/passwd"])
def test_listing_refuses_next_links_off_the_api_host(monkeypatch, nxt):
    pages(monkeypatch, [{"results": [], "next": nxt}])
    with pytest.raises(ValueError):
        bc.listing("*.json")


def test_listing_is_bounded(monkeypatch):
    monkeypatch.setattr(bc, "get_json", lambda url: {"results": [], "next": f"{bc.API}/assets/?page=n"})
    with pytest.raises(RuntimeError):
        bc.listing("*.json")


def test_zarr_ids_are_checked_before_a_url_is_built():
    with pytest.raises(ValueError):
        bc.has_metadata("../../blobs/x")

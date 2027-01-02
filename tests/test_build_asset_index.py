"""The strips of a dataset from a manifest (scripts/build_asset_index.py): the same rules as the page (packages/app/src/dandi-files.ts)."""
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import build_asset_index as B  # noqa: E402

DATASET = json.loads((ROOT / "datasets" / "000108.json").read_text())


def item(path, n, zarr=True):
    u = f"00000000-0000-4000-8000-{n:012d}"
    return dict(path=path, encodingFormat="application/x-zarr" if zarr else "application/json",
                contentUrl=[f"https://api.dandiarchive.org/api/assets/{u}/download/", f"https://dandiarchive.s3.amazonaws.com/zarr/{u}/"])


def strip(chunk, stain="YO", sample="90"):
    return f"sub-A/ses-1/micr/sub-A_ses-1_sample-{sample}_stain-{stain}_run-1_chunk-{chunk}_SPIM.ome.zarr"


def test_main_paths_only_in_the_order_of_the_page():
    items = [item(strip(2), 2), item(strip(1), 1), item("sourcedata/ome-zarr-0.4/" + strip(1), 3), item("derivatives/x/" + strip(3), 4),
             item(strip(1, "LEC"), 5), item(strip(4), 6, zarr=False), item("sub-A/notes.ome.zarr", 7)]
    got = B.rows(items, DATASET)
    assert [(r["stain"], r["chunk"], int(r["zarr"][-2:])) for r in got] == [("LEC", 1, 5), ("YO", 1, 1), ("YO", 2, 2)]
    assert got[0] == dict(zarr=got[0]["zarr"], sub="A", session="1", sample="90", stain="LEC", chunk=1)


def test_an_id_is_taken_only_from_a_zarr_address():
    a = item(strip(1), 1)
    a["contentUrl"] = ["https://example.org/zarr/../x"]
    assert B.rows([a], DATASET) == []


def test_a_path_of_strips_needs_all_parts():
    with pytest.raises(ValueError):
        B.path_re("sub-{sub}/{sample}")


def test_a_written_list_is_read_as_it_is(tmp_path):
    f = tmp_path / "s.json"
    f.write_text('[{"zarr":"z"}]')
    assert B.strips(str(f)) == [{"zarr": "z"}]

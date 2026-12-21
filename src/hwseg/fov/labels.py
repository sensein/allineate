"""The visibility label set (issue #158) and its scale rules.

Each label is an ontology term (UBERON or CL, looked up in the EBI Ontology Lookup Service, OLS4; nothing is vendored),
as in the annotation labels of #148 (docs/labels/SCHEMA.md, ``source: ontology``), except ``background``, which has no
anatomical term and is a text label. Each label has a scale rule: the structure can be seen at a view only when the
pixel size ``p`` (micrometers per pixel, geometric mean of the in-plane pixel sides) is at most ``max_um_per_px`` (its
defining feature spans enough pixels) and the field of view ``F`` (micrometers along the view's shorter side) is at
least ``min_fov_um`` (enough of it is in view to recognize it). The rule is necessary, not sufficient: the structure
must also be in the view (``content``). docs/models/FOV-LABELS.md gives the reasons for every number.

The same table is written to ``demo/models/fov_labels.json`` for the viewer (``write_json``); a test checks the two
agree."""
from __future__ import annotations

import json
import math
import os
from dataclasses import asdict, dataclass

ONTOLOGY_RELEASES = {"uberon": "2026-11-05", "cl": "2026-11-13"}    # OLS4 records checked 2026-12-20
GROUPS = ("coarse", "tissue", "fine", "nothing")
VIEW_PX = 128                                                        # bank views and model inputs: 128 x 128 pixels


@dataclass(frozen=True)
class FovLabel:
    id: str
    group: str
    text: str
    term: str | None                 # CURIE, None for a text label
    ontology: str | None
    max_um_per_px: float             # visible only at p <= this (inf: no limit)
    min_fov_um: float                # visible only at F >= this
    content: str                     # what must be in the view, for synthetic truth and weak labels
    feature: str                     # the feature a person uses to recognize it, with its size
    needs_region: bool = False       # content needs to know the brain region (coarse labels, striatum)

    @property
    def iri(self) -> str | None:
        return None if self.term is None else "http://purl.obolibrary.org/obo/" + self.term.replace(":", "_")

    def label_record(self) -> dict:
        """The #148 label record (docs/labels/SCHEMA.md): an ontology label, or a text label for ``background``."""
        if self.term is None:
            return dict(source="text", text=self.text)
        return dict(source="ontology", text=self.text, term=self.term, iri=self.iri, ontology=self.ontology,
                    version=ONTOLOGY_RELEASES[self.ontology])


INF = float("inf")
LABELS = (
    FovLabel("whole_brain", "coarse", "brain", "UBERON:0000955", "uberon", 2000.0, 100_000.0,
             "at least 80 % of the brain's section in view", "outline of the whole brain, about 140 mm wide", needs_region=True),
    FovLabel("hemisphere", "coarse", "cerebral hemisphere", "UBERON:0001869", "uberon", 1000.0, 50_000.0,
             "at least 80 % of one hemisphere's section in view", "outline of a hemisphere, about 70 mm wide", needs_region=True),
    FovLabel("brainstem", "coarse", "brainstem", "UBERON:0002298", "uberon", 500.0, 15_000.0,
             "at least 80 % of the brainstem's section in view", "outline of the brainstem, about 25 mm across", needs_region=True),
    FovLabel("cerebellum", "coarse", "cerebellum", "UBERON:0002037", "uberon", 250.0, 8_000.0,
             "cerebellum covers at least 5 % of the view", "folia, about 1 mm thick, several in view", needs_region=True),
    FovLabel("cortex", "tissue", "cerebral cortex", "UBERON:0000956", "uberon", 300.0, 1_000.0,
             "cortex covers at least 2 % of the view", "the gray-matter ribbon, 1.5-4.5 mm thick"),
    FovLabel("white_matter", "tissue", "white matter", "UBERON:0002316", "uberon", 300.0, 1_000.0,
             "white matter covers at least 2 % of the view", "fiber-rich region with few cell bodies, mm-scale"),
    FovLabel("striatum", "tissue", "striatum", "UBERON:0002435", "uberon", 60.0, 3_000.0,
             "striatum covers at least 2 % of the view", "striae: fiber bundles of 0.2-0.5 mm crossing gray matter", needs_region=True),
    FovLabel("laminae", "tissue", "layer of neocortex", "UBERON:0002301", "uberon", 50.0, 1_000.0,
             "cortex covers at least 5 % of the view", "cortical layers, the thinnest about 0.2 mm"),
    FovLabel("cells", "fine", "cell", "CL:0000000", "cl", 7.5, 0.0,
             "gray matter or cell-bearing tissue covers at least 2 % of the view", "nuclei and somata, 6-9 um"),
    FovLabel("vessels", "fine", "blood vessel", "UBERON:0001981", "uberon", 25.0, 100.0,
             "tissue covers at least 2 % of the view", "vessels of 50 um or wider (capillaries need about 3 um/px)"),
    FovLabel("background", "nothing", "nothing / background", None, None, INF, 0.0,
             "tissue covers less than 1 % of the view", "no tissue in view"),
)
IDS = tuple(lab.id for lab in LABELS)
BY_ID = {lab.id: lab for lab in LABELS}


def pixel_um(voxel_y_um: float, voxel_x_um: float) -> float:
    """The pixel size of a view in micrometers: the geometric mean of the in-plane voxel sides."""
    return float(math.sqrt(float(voxel_y_um) * float(voxel_x_um)))


def fov_um(voxel_y_um: float, voxel_x_um: float, shape_yx=(VIEW_PX, VIEW_PX)) -> float:
    """The field of view in micrometers along the shorter side."""
    return float(min(shape_yx[0] * float(voxel_y_um), shape_yx[1] * float(voxel_x_um)))


def scale_visible(label: str | FovLabel, um_per_px: float, fov: float) -> bool:
    """The scale rule: True when ``label`` can be seen at this pixel size and field of view (if it is in view)."""
    lab = BY_ID[label] if isinstance(label, str) else label
    return bool(um_per_px <= lab.max_um_per_px and fov >= lab.min_fov_um)


def scale_vector(um_per_px: float, fov: float) -> list[bool]:
    return [scale_visible(lab, um_per_px, fov) for lab in LABELS]


def rules_dict() -> dict:
    """The label table as the viewer reads it (JSON: infinity written as null)."""
    labs = []
    for lab in LABELS:
        d = asdict(lab)
        d["max_um_per_px"] = None if math.isinf(lab.max_um_per_px) else lab.max_um_per_px
        d["iri"] = lab.iri
        labs.append(d)
    return dict(schema="hwseg.fov_labels", version=1, issue=158, doc="docs/models/FOV-LABELS.md",
                pixel="geometric mean of the in-plane pixel sides, micrometers (the viewer: micrometers per CSS pixel)",
                fov="micrometers along the view's shorter side", ontology_releases=ONTOLOGY_RELEASES, labels=labs)


JSON_PATH = os.path.join(os.path.dirname(__file__), "..", "..", "..", "demo", "models", "fov_labels.json")


def write_json(path=JSON_PATH) -> str:
    with open(path, "w") as f:
        json.dump(rules_dict(), f, indent=1)
        f.write("\n")
    return os.path.abspath(path)

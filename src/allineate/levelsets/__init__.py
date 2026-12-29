"""Level sets and laminar depth for tissue and cortical layers (issue #156).

``core``: level sets from probabilities, evolution, nesting, equidistant and equivolume depth (NumPy / SciPy).
``phantom``: curved cortex phantoms with known equivolume layers. ``tools``: LAYNII and CBS Tools adapters (built
from source, optional). ``depth``: from a tissue probability to depth maps. ``tissue``: where tissue is. ``contrast``: the
display transfer function, contrast-aware inputs, multi-structure level sets and display-setting ranges (issue #180,
docs/models/CONTRAST.md). ``normalize`` / ``features`` / ``regions`` / ``pipeline``: the issue #188 pipeline (normalization,
per-level features, region-based level sets; docs/models/LEVELSET-PIPELINE.md). ``density`` / ``zoomlabels``: labels that
follow the zoom (docs/models/ZOOM-LABELS.md). The benchmarks needed the snapshot bank and are no longer here; see
docs/models/LEVELSETS.md."""

"""Level sets and laminar depth for tissue and cortical layers (issue #156).

``core``: level sets from probabilities, evolution, nesting, equidistant and equivolume depth (NumPy / SciPy).
``phantom``: curved cortex phantoms with known equivolume layers. ``tools``: LAYNII and CBS Tools adapters (built
from source, optional). ``bench``: the pipeline on bank views, the #155 benchmark (consistency) and phantom
accuracy. ``contrast`` / ``contrast_figs``: the display transfer function, contrast-aware inputs, multi-structure
level sets and display-setting ranges (issue #180, docs/models/CONTRAST.md). ``normalize`` / ``features`` /
``regions`` / ``pipeline`` / ``pipeline_figs``: the issue #188 pipeline (normalization, per-level features,
region-based level sets, validation; docs/models/LEVELSET-PIPELINE.md). CLI: ``python -m allineate.levelsets
{phantom,bank,figures,cost,report,contrast-views,contrast,contrast-ranges,contrast-figures,contrast-seams,
pipeline-phantom,pipeline-views,pipeline-crosscheck,pipeline-report}``; see docs/models/LEVELSETS.md."""

"""Level sets and laminar depth for tissue and cortical layers (issue #156).

``core``: level sets from probabilities, evolution, nesting, equidistant and equivolume depth (NumPy / SciPy).
``phantom``: curved cortex phantoms with known equivolume layers. ``tools``: LAYNII and CBS Tools adapters (built
from source, optional). ``bench``: the pipeline on bank views, the #155 benchmark (consistency) and phantom
accuracy. CLI: ``python -m hwseg.levelsets {phantom,bank,figures,cost}``; see docs/models/LEVELSETS.md."""

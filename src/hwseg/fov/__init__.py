"""Field-of-view structure visibility (issue #158): which structures a person can see at the current scale.

A multi-label answer per view, not a segmentation. ``labels`` holds the label set (ontology terms and scale rules,
docs/models/FOV-LABELS.md); ``manifest`` the weak labels of snapshot-bank views and the synthetic view recipes;
``synth`` the synthetic views with known truth; ``models`` the frozen-feature probe and the scale-conditioned CNN;
``evaluate`` the per-label report (``hwseg.evaluate.protocol``). CLI: ``python -m hwseg.fov``."""

"""Training pipeline (issue #11): streaming datasets over the snapshot bank and DANDI OME-Zarr, augmentation hooks,
a YAML config system, a restart-safe training loop with run provenance, and imbalance-aware evaluation.

Entry point: ``python -m hwseg.train CONFIG.yaml [key=value ...]``. Slurm templates and configs are in ``train/``.
The training loop needs torch; ``config``, ``augment`` and ``metrics`` import with numpy only."""

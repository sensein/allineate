"""Synthetic 000108-like nuclei volumes with known truth, and detectors trained on them (issue #157).

- ``priors``: nucleus size, density and intensity priors per stain (YO, NN, LEC) and pyramid level, measured on the
  snapshot bank's train split (``python -m hwseg.synth.priors``), committed as ``train/synth/priors.json``.
- ``generator``: an AnyStar-style generator (star-convex, randomly deformed ellipsoids placed with a hard core, a
  per-object intensity mixture, multiplicative texture) on 000108's anisotropic voxel grids, with a light-sheet-like
  forward model (anisotropic PSF, bias field, Poisson-Gaussian noise, log(I + 1)) and the use-case recipes of #155
  (missing planes, missing boxes, compact sparse stacks, a single plane) as augmentation. Deterministic per seed.
- ``link``: per-plane 2-D instances linked across planes into 3-D instances (the 2-D to 3-D extension).
- ``metrics``: instance matching at IoU thresholds (F1, precision, recall, counts) on known truth.
- ``train`` / ``evaluate``: training on generated volumes (restart-safe, hwseg.train checkpoint format) and the
  evaluation on synthetic held-out volumes (accuracy) and on the #155 benchmark (consistency only).

Design note: docs/models/SYNTH-DETECT.md."""

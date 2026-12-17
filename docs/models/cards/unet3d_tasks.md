# 3-D U-Net task heads: vessels, tissue excluding sulci and holes, cortex vs white matter, cortical depth (`unet3d_tasks`)

**Status: draft (issue #17).** Not in the viewer registry (`demo/models/registry.json`): no registry gate has been
run and the model is not offered in the viewer. The gates need the browser path (#15, in progress) and a registry
entry; until then this hand-written card holds what that entry needs. Nothing here is marked stable.

There are no human labels. Every number below is agreement with rule-made weak labels (consistency with the rule) or
self-consistency. **None of it is accuracy** (docs/labels/DECISION-pseudo-labels.md).

The model is the #12 baseline (`docs/models/cards/unet3d_baseline.md`: architecture, input, normalization,
augmentation, export) with four more dense output heads. Cells are #12's `nuclei` head, unchanged and not covered
here. One card covers the four heads, with a section per head.

| field | value |
|---|---|
| task | vessels (binary); tissue / sulcus-or-hole / exterior (3 classes); white matter vs cortex (binary, inside tissue); relative cortical depth (0 at the pia, 1 at the white matter); plus #12's tissue, nuclei and `cls` heads |
| architecture | `hwseg.train.model.UNet3D`, width 16, 5 stages, instance norm, one 1x1x1 convolution per head (5.55 M parameters) |
| input | 1 channel (z, y, x), any multiple of (4, 16, 16), normalized per acquisition as #12 |
| outputs (ONNX) | `tissue_prob`, `nuclei_prob`, `nuclei_dist`, `vessels_prob`, `tissue_sulci_prob` (3 channels: exterior, sulcus or hole, tissue), `wm_prob`, `depth`, `cls_prob` |
| trained zoom | snapshot-bank levels 0-6 (in-plane voxels from 0.34 um (15x) and 2.3 um (3.6x) at level 0 up to 164 um at level 6) |
| valid range | see each head; outside a head's rule range the head had zero loss weight and its output is untrained |
| training data | DANDI:000108 (CC-BY-4.0), snapshot bank v1, train split only (2940 views); slab-context maps of the same acquisitions |
| labels | rule-made weak labels only (source `program`, weight 0.1); no human labels |
| license | weights: **not decided** (as #12: CC-BY-4.0 proposed, with attribution to DANDI:000108) |
| files | not hosted; on ORCD only, see [Files](#files) |

## Why slab context

A 16 x 128 x 128 view at 4x level 0 covers about 0.3 x 0.3 mm. It cannot show where the pial surface or the white
matter is, so the pilot's per-view rules (depth bands from the distance to the view's tissue edge) failed: they
measure the distance to the edge of the tile, not to the pia. Here the region rules run once per acquisition on the
whole slab at about 40 um (`hwseg.train.context`, built by `scripts/slab_context.py`), and every view, at any level,
reads its targets from those maps through its physical coordinates (the bank's origin and voxel size). The maps of
all 36 bank acquisitions were streamed from DANDI (12-60 s each on 4 CPUs; job array 33365663, rules re-applied
by 33369920). For every acquisition the maps line up with the bank's own views at the context level: the bank
view and the same box cut from the streamed slab are identical (max abs difference 0.0; 14 bank views checked per training
acquisition, 7 per held-out one).

## Training data and labels

| head | source | rule | weight | valid on (training views with weight > 0) |
|---|---|---|---|---|
| vessels | program | `task_targets.vessel_target`: 3-D Frangi vesselness on the acquisition-normalized view (alpha 0.5, beta 0.5, c 0.25), in-plane scales 1-5 voxels, above 0.2, inside tissue, components of 12 voxels or more | 0.1 | LEC and CD31 with in-plane voxels <= 40 um: 476 of 2940 (levels 0-4) |
| tissue_sulci | program | the view's own tissue rule (#12) for tissue; non-tissue is sulcus-or-hole where the slab context says enclosed (per-plane hole filling plus a 400 um closing) and exterior elsewhere; non-tissue within one context voxel of a context boundary is left out | 0.1 | every view: 2940 |
| cortex_wm | program | slab context: Otsu split of the 300 um smoothed, tissue-normalized intensity in the slab's core planes; cortex is the class that covers most of the tissue next to non-tissue | 0.1 | 22 acquisitions (YO, NN, LEC with tissue >= 15 mm across and a pial border >= 60% cortex): 1568 of 2940 |
| depth | program | slab context: d_pia / (d_pia + d_wm) per plane inside context cortex (equidistant model), valid where d_pia + d_wm is 0.8-5 mm | 0.1 | the same 1568 views, cortex voxels only |

The label mix (tool, version, parameters, and for the region heads the context store's version, parameters and
index sha256) is recorded in each run's `run.json`. Both held-out splits (147 views each: `heldout_slab`, MITU01
slab 156 in LEC, NN, YO; `heldout_subject`, SChmi53 in LEC, NN, YO) have region and depth maps on all their views;
vessel targets exist on 28 (`heldout_slab`, LEC levels 0-3) and 35 (`heldout_subject`, LEC levels 0-4) of them. No
CD31 view is held out.

**Cortex is the darker class.** The rule does not assume which class is cortex: it takes the class that borders
non-tissue (cortex is the outer layer). In every YO, NN and LEC slab this is the darker class. At about 40 um the
outer ribbon that follows the gyri is darker than the core in all three stains, and in the slab imaged in all three
stains (MITU01 156) the same voxels are brighter in each, so this contrast is not the stain's target
(autofluorescence or scattering, probably). The bank's heuristic strata assume the opposite (brighter = cortex):
222 of the 266 bank views in the `cortex` stratum of these 22 slabs lie in context white matter. The `cls` head
inherits those strata unchanged.

## Training runs

The model of this card is **`unet3d-tasks-a100`**: `train/configs/unet_tasks.yaml` as committed (3000 steps, batch
16, bf16; data and augmentation as #12's second recipe) with `train.num_workers=14` (not hashed). Run record:
`docs/models/runs/unet3d-tasks-a100/` (config, `run.json` with the label mix, metrics, `eval.json`, ONNX sidecar).

| run | config and overrides | steps | hardware | timing | job |
|---|---|---|---|---|---|
| **`unet3d-tasks-a100`** | `unet_tasks.yaml`; `train.num_workers=14` | 3000 | A100 80 GB, 16 CPUs (mit_preemptable) | 13 min computing every view's targets in one process before training (12.9 GB), then 110 s of training at 435 samples/s (data wait 4%), then 11 min of held-out evaluation on the CPU side; GPU utilization 2% over the job (35% max) | 33372116 |
| `unet3d-tasks-rtx-12k` | `unet_tasks.yaml`; `train.num_workers=14 train.steps=12000` | 12000 | RTX PRO 6000 (Blackwell), 16 CPUs (mit_preemptable) | 11 min computing targets, 414 s of training at 464 samples/s (data wait 2%), 9 min of evaluation; GPU utilization 1.4% over the job | 33377263 |

The run started at commit `4b5ac20` and recorded `d6fa058` in `run.json` (the commit after it, which changed only
`scripts/task_heads_figures.py`; the trainer reads the commit after computing the targets). Both are pre-rebase ids of
this branch (now `b2f1b51` and `429d3e6`): the rebase onto #12's final commit changed the ONNX upsampling graph,
run records and spelling, not the training or evaluation code. One earlier submission was refused by the allocation
guard (an L40S node), and earlier queued submissions were cancelled before they started (the branch was rebased; a
300-step run became redundant).

`unet3d-tasks-rtx-12k` ran at this branch's commit `04e2fc6` (code as above plus the ONNX metadata, which does not
touch training). Run record: `docs/models/runs/unet3d-tasks-rtx-12k/`. It was not exported.

The job is CPU-bound: the vessel filter (about 1 s per LEC/CD31 view) and the context resampling run in the main
process before the workers fork, and evaluation recomputes every held-out view's targets.

## Results: consistency, not accuracy

Two held-out splits, `heldout_slab` / `heldout_subject` in every cell (147 views each, 21 per level, LEC, NN
and YO only). Agreement is with the rule-made targets inside each head's mask; MCC is given for the binary heads
because Dice flatters a head that predicts the majority class everywhere (white matter is 62% / 77% of the masked
voxels). Figures: per-level agreement for [`heldout_slab`](figs/unet3d_tasks/metrics-heldout_slab.png) and
[`heldout_subject`](figs/unet3d_tasks/metrics-heldout_subject.png).

| head (item) | metric | L0 | L1 | L2 | L3 | L4 | L5 | L6 |
|---|---|---|---|---|---|---|---|---|
| vessels | MCC | 0.42 / 0.40 | 0.50 / 0.42 | 0.58 / 0.44 | 0.60 / 0.54 | - / 0.37 | - | - |
| vessels | Dice | 0.39 / 0.33 | 0.46 / 0.39 | 0.57 / 0.42 | 0.60 / 0.51 | - / 0.36 | - | - |
| tissue_sulci (tissue) | MCC | 0.87 / 0.88 | 0.84 / 0.92 | 0.86 / 0.86 | 0.86 / 0.76 | 0.93 / 0.80 | 0.86 / 0.74 | 0.87 / 0.78 |
| tissue_sulci (sulcus or hole) | Dice | 0.00 / 0.00 | 0.00 / 0.00 | 0.00 / 0.00 | 0.00 / 0.00 | 0.00 / 0.00 | 0.00 / 0.00 | 0.00 / 0.00 |
| cortex_wm (white matter) | MCC | 0.68 / 0.05 | 0.63 / 0.11 | 0.57 / 0.10 | 0.52 / 0.27 | 0.50 / 0.40 | 0.48 / 0.44 | 0.51 / 0.41 |
| cortex_wm (white matter) | Dice | 0.86 / 0.89 | 0.85 / 0.89 | 0.84 / 0.87 | 0.83 / 0.90 | 0.84 / 0.92 | 0.87 / 0.88 | 0.90 / 0.85 |
| depth | MAE | 0.39 / 0.11 | 0.36 / 0.13 | 0.29 / 0.17 | 0.17 / 0.22 | 0.16 / 0.19 | 0.16 / 0.18 | 0.15 / 0.17 |
| depth, constant 0.5 (reference) | MAE | 0.27 / 0.14 | 0.24 / 0.14 | 0.17 / 0.15 | 0.12 / 0.18 | 0.18 / 0.19 | 0.17 / 0.20 | 0.18 / 0.19 |
| depth | five-band agreement | 0.00 / 0.45 | 0.00 / 0.44 | 0.06 / 0.33 | 0.27 / 0.24 | 0.40 / 0.29 | 0.36 / 0.30 | 0.37 / 0.33 |

Depth on `heldout_slab` has one view with cortex at each of levels 0-2 (4, 9, 15, 20 views at levels 3-6), so those
three cells are one view each.

**Does it work from about 5 um/px to the whole slab?**

- **tissue (tissue_sulci)**: yes, as far as agreement with the rule goes: MCC 0.74-0.93 at every level, and the
  predicted tissue fraction of the same region changes by less than 15% from level L to L+1.
- **sulci and holes**: no. The head never predicts the sulcus-or-hole class at any level (the rule marks 4-8% /
  8-14% of the masked voxels as sulcus or hole); it calls them exterior.
- **cortex vs white matter**: partly. On the held-out slab, MCC 0.48-0.68 at every level, highest at the finest
  levels. On the held-out subject it predicts white matter almost everywhere at levels 0-2 (MCC 0.05-0.11) and
  reaches 0.40-0.44 at levels 4-6, where a view shows the cortical ribbon.
- **depth**: no. MAE against the rule is no better than predicting 0.5 everywhere at most levels (better only at
  levels 4-6 of the held-out slab and 0-1 of the held-out subject), and at levels 0-3 the prediction is close to a
  constant (figure below).
- **vessels**: levels 0-4 only (the rule's range). MCC 0.40-0.60 with the rule, rising from level 0 to 3; the head
  marks 1-4x the rule's foreground (precision 0.21-0.59, recall 0.32-0.77). On NN and YO views, where it had no
  target, it marks a median of 0.0-1.3% of voxels per level. Its foreground fraction is not consistent across
  levels: from level L to L+1 the same region's fraction changes by 0.4-2.2x (the rule's by 0.6-1.4x).

**Longer training (`unet3d-tasks-rtx-12k`, 12000 steps).** Four times the steps improves agreement for most heads
but does not fix the two failures:

| head (item) | metric | L0 | L1 | L2 | L3 | L4 | L5 | L6 |
|---|---|---|---|---|---|---|---|---|
| vessels | MCC | 0.48 / 0.47 | 0.55 / 0.42 | 0.66 / 0.43 | 0.67 / 0.52 | - / 0.38 | - | - |
| tissue_sulci (tissue) | MCC | 0.88 / 0.95 | 0.89 / 0.93 | 0.91 / 0.83 | 0.80 / 0.78 | 0.93 / 0.82 | 0.94 / 0.77 | 0.89 / 0.82 |
| tissue_sulci (sulcus or hole) | MCC | 0.00 / 0.01 | 0.00 / 0.00 | -0.01 / 0.00 | -0.01 / -0.01 | 0.05 / -0.02 | -0.01 / 0.03 | 0.12 / 0.06 |
| cortex_wm (white matter) | MCC | 0.68 / 0.29 | 0.64 / 0.21 | 0.57 / 0.22 | 0.55 / 0.40 | 0.64 / 0.55 | 0.73 / 0.58 | 0.65 / 0.64 |
| depth | MAE | 0.35 / 0.11 | 0.31 / 0.13 | 0.24 / 0.17 | 0.13 / 0.22 | 0.14 / 0.18 | 0.15 / 0.17 | 0.14 / 0.17 |
| depth | five-band agreement | 0.00 / 0.47 | 0.00 / 0.44 | 0.16 / 0.33 | 0.54 / 0.25 | 0.45 / 0.29 | 0.39 / 0.32 | 0.39 / 0.33 |

Cortex vs white matter gains the most (held-out subject MCC 0.21-0.29 at levels 0-2, 0.55-0.64 at levels 4-6).
The sulcus class appears only at levels 4-6 and barely (MCC up to 0.12); depth stays near the constant reference
(better only at levels 4-6 of the held-out slab). Outside the vessel rule's range (levels 5-6) the vessel head now
marks a median 2-4% of voxels, against 0.0-0.3% at 3000 steps. #12's heads recover: tissue Dice 0.939 / 0.924,
nuclei Dice 0.507 / 0.550 (as #12's 3000-step runs), `cls` balanced accuracy 0.388 / 0.327. The 3000-step run
stays the card's model because it is the committed config; a longer schedule is the first thing to change.

**Self-consistency (no labels).** Under the #12 perturbations (gamma 0.6 and 1.6, shifts of +-1, a bias field, noise
0.1, scaling), the prediction agrees with itself with Dice 0.89-1.00 for tissue and white matter, 0.94-1.00 (slab)
and 0.75-1.00 (subject) for vessels; depth moves by at most 0.016.

**Effect on #12's heads.** With the four heads added at the same step budget, tissue agreement is unchanged on the
held-out slab (Dice 0.933 vs 0.931-0.934 for #12's three seeds of `unet_baseline.yaml`) and slightly lower on the
held-out subject (0.890 vs 0.897-0.906); nuclei agreement drops (Dice 0.442 / 0.471 vs 0.508-0.515 / 0.550-0.554).
The `cls` head's balanced accuracy is 0.388 / 0.279 (chance 0.143; #12: 0.333-0.361 / 0.245-0.299).

## Failure cases

1. **Sulci and holes are (almost) never predicted** ([figure](figs/unet3d_tasks/tissue_sulci-heldout_subject.png)): the
   head separates tissue from non-tissue well but labels every non-tissue voxel exterior, including the enclosed
   sulci the rule marks at levels 5-6. The class is a few percent of the voxels and looks like exterior locally; the
   loss (cross-entropy plus Dice of the sulcus and tissue classes) did not make the head use it in 3000 steps, and
   12000 steps only start it at levels 4-6. Class weights or a sampler that oversamples sulci are untried.
2. **Depth is close to a constant at fine levels** ([figure](figs/unet3d_tasks/depth-heldout_slab.png)): at
   levels 0-3 a view is inside the cortex and shows nothing that fixes the distance to the pia or the white matter,
   and the head outputs about 0.55-0.6 everywhere. At levels 4-6 it draws ribbon-shaped bands that follow the cortex,
   but not the rule's values. Depth bands that work from 5 um/px are not reached; at fine levels the depth has to
   come from the slab context at inference too (look it up, as the training targets do), not from the view.
3. **Cortex vs white matter at fine levels** ([figure](figs/unet3d_tasks/cortex_wm-heldout_subject.png)): on the
   held-out subject the head predicts white matter at levels 0-2 wherever the rule says cortex. In that subject the
   rule's cortex is a thin band along the tissue border in many planes (failure 4), and 77% of the masked voxels are
   white matter.
4. **The slab-context rule itself** (contact sheets of the held-out [slab, NN](figs/unet3d_tasks/context-heldout-slab-NN.png)
   and [subject, YO](figs/unet3d_tasks/context-heldout-subject-YO.png)): one Otsu threshold per slab. A slab-scale
   illumination gradient moves the split: in the held-out MITU01 156 NN slab cortex is found along the left border
   but most of the right half is called white matter. In the held-out SChmi53 YO slab the brightness drifts between
   planes, so the cortex class is a wide ribbon in one plane and a thin rim in another. Light-sheet stripes and
   strip seams are visible at levels 5-6 and are not modeled. A per-plane high-pass (4-6 mm) before the split fixed
   the NN slab but broke white matter into islands in a YO slab, so it was not adopted.
5. **The bank's strata name cortex and white matter the other way round** (Training data and labels). The `cls`
   head and any analysis by stratum inherit this.
6. **Vessels on LEC** ([figure](figs/unet3d_tasks/vessels-heldout_slab.png)): the held-out splits have only LEC, where
   the rule marks 0.1-0.6% of tissue: thin bright vessels at levels 0-3, while larger vessels that show as dark
   lumens at levels 2-4 are not detected (the rule looks for bright tubes only), and light-sheet stripes give
   tube-shaped responses. The head follows the rule and adds more of the same bright segments. CD31 views, where
   the rule marks 2-4% of tissue, are in training only. The pilot's `hier_vessels` program, tried as an independent
   reference, gave noise dots at level 0, stripes at level 1 and nothing from level 2 on these views, so it was not
   used.

## Export

`python -m hwseg.train.export` (#12's exporter, run on the CPU) writes `unet3d.onnx` (fp32, 22.4 MB) and
`unet3d.fp16.onnx` (11.3 MB) with the eight outputs above, opset 18, dynamo exporter, symbolic z/y/x (multiples of
4, 16, 16), and the WebGPU-compatible upsampling of #12 (1x1x1 convolution plus 3-D pixel shuffle). Parity against
PyTorch (ONNX Runtime, CPU; four real bank views at levels 0, 2, 4 and 6 plus a random input), largest difference
over the outputs:

| file | 16x64x64 | 16x128x128 | 32x256x256 | agreement at 0.5 |
|---|---|---|---|---|
| `unet3d.onnx` | 4e-6 | 2.0e-5 | 2.3e-3 | >= 0.99992 |
| `unet3d.fp16.onnx` | 2.4e-3 | 2.2e-3 | 4.5e-3 | >= 0.99983 |

Both are within #12's enforced tolerance (`parity_ok`). The metadata adds each task head's valid range, the class
order of `tissue_sulci_prob` and the meaning of `wm_prob` and `depth` (`hwseg.train.export.task_metadata`). The
browser path (#15) has not run this model. The region heads need no slab context at inference (the context only made
the training targets), but their fine-level output is what the failure cases describe.

## Files

Not committed and not hosted; in the run directory on ORCD (`$HWSEG_WORK/runs/unet3d-tasks-a100/`):

| file | sha256 |
|---|---|
| `checkpoints/ckpt-0003000.pt` | `54fe72ccd877770886199a2e404a4a562dd5993934c0cab52dd3c802ce4c9b42` |
| `onnx/unet3d.onnx` | `76040ff83175225a88b910fb05438921ac40f52ec4f57da22fd4cc78a8155bf7` |
| `onnx/unet3d.fp16.onnx` | `f2d0b18c5f57103aa1b7c93c2a3d3e86b5a5b3c231789c9aa036b6172664a5c1` |

The slab-context store the run trained with (`$HWSEG_WORK/slab-context/v1`, 36 acquisitions, 22 with region and
depth maps) has index sha256 `6c0d28f0102807e8b51073ebb093943f4d98eff1ab1fc0899a930a0975679153`, recorded in
`run.json`.

## License

As #12: the training data are DANDI:000108, "Light sheet imaging of the human brain", by Kamentsky L, Marx S, Park J,
Su-Arcaro C, Moukheiber M, Zhao V, et al. (2023), DANDI archive, <https://dandiarchive.org/dandiset/000108>,
CC-BY-4.0. The weights' license and hosting are for the maintainers to decide.

## Limits

- **No ground truth.** Not validated against human labels; agreement with the rules inherits the rules' errors.
- **Vessels: the rule is a stand-in.** Tuned by eye and by foreground fraction on a handful of views. On the MITU01
  LEC views of the training split it marks almost nothing below level 3 (median under 0.1% of tissue), and on the
  held-out LEC views 0.1-0.6%, so the head is compared with a sparse rule that misses dark-lumen vessels.
- **Regions: one global threshold per slab.** Slab-scale illumination gradients move the cortex/white-matter split
  (see failure cases). A per-plane high-pass before the split fixed one held-out slab and made others worse (white
  matter broken into islands), so it was not adopted.
- **Depth is geometric.** Equidistant depth from the pia and the white matter at 40 um; not cytoarchitectonic layers.
  Cut faces through cortex count as pia.
- **Gates not run.** Coverage, detects-something, empty views, intensity, levels and time (#6) and the browser path
  (#15) need a registry entry and the browser runtime. No comparison with reference models (#16).

## Reproduce

```bash
export HWSEG_WORK=/path/to/scratch HWSEG_VENV=$HWSEG_WORK/venv-gpu PYTHONPATH=$PWD/src
bash scripts/slab_context.sh                                   # slab-context maps -> $HWSEG_WORK/slab-context/v1
# the run of this card (job 33372116): A100, 16 CPUs, 96 GB (the targets take 12.9 GB before the workers fork)
sbatch -p mit_preemptable --gres=gpu:a100:1 -c 16 --mem=96G -t 02:00:00 -o "$HWSEG_WORK/logs/%x-%j.out" \
    train/slurm/train.sbatch configs/unet_tasks.yaml data.sha256sums=$HWSEG_WORK/snapshot-bank/v1/SHA256SUMS \
    run.id=a100 train.num_workers=14
python -m hwseg.train.export "$HWSEG_WORK/runs/unet3d-tasks-a100"           # CPU job
python scripts/task_heads_figures.py "$HWSEG_WORK/runs/unet3d-tasks-a100" --out figs --split heldout_slab
python -m hwseg.train.runrecord "$HWSEG_WORK/runs/unet3d-tasks-a100"        # path-free copy for docs/models/runs
```

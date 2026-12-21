# Self-supervised pretraining of the U-Net body (issue #14)

**Status: exploratory comparison; short budget, few seeds.** It does not close #14. There are no human labels. Every fine-tuning number below is
agreement with the rule-made weak labels that #12 trains on (source `program`, docs/labels/DECISION-pseudo-labels.md)
or self-consistency. **None of it is accuracy.**

**How much the numbers can carry.** Each held-out split is one independent unit: one donor (`heldout_subject`) or
one slab (`heldout_slab`). Every comparison rests on these two units and on 1-3 runs per cell (two label seeds at
1-10%, one at 30%, three training seeds at 100%, two for the level transfer, one for the stain transfer and the frozen
encoder). The ranges below are min-max over those runs, not confidence intervals. Differences of a few hundredths are
therefore **suggestive at best**; only the absence of a large (10-100x) label saving is a robust reading.

**In short.** (1) No 10-100x label saving: fine-tuned from either pretrained body, the U-Net agrees with the targets
within a few hundredths of training from scratch at every label share from 1% to 100%; which views carry labels
matters far more than the initialization.
(2) Suggestive: the pretrained features carry some information, since a frozen pretrained encoder beats a frozen
random one and comes close to full training at 10% labels (one run per cell). (3) Robustness, suggestive only: a small
gain at unlabeled coarse levels (+0.01 to +0.03 tissue Dice, two training runs, one donor and one slab), none across
stains (one run) or under contrast changes.

## What was run

- **Pretraining** (`train/configs/ssl_mae.yaml`, `ssl_mae_xscale.yaml`; code `src/hwseg/train/ssl.py`): the
  unet3d body of #12 (encoder and decoder, 5.5 M parameters) on the 2940 train-split views of snapshot bank v1,
  all 15 stains and levels 0-6, no labels. **MAE**: 60% of the 4 x 8 x 8-voxel blocks of each 16 x 64 x 64 crop are
  hidden and reconstructed; the loss is on hidden voxels with data. The target is standardized per crop, because
  instance norm hides a crop's offset and scale. **MAE + cross-scale**: each item is also a pair of crops of the same
  physical point at adjacent levels; an InfoNCE term (weight 0.1) pulls their pooled bottleneck features together.
  Both runs: 10,000 steps of 32 crops, AdamW 2e-3 cosine, bf16, one A100, about 10 minutes each.
- **Fine-tuning** (`ssl_finetune.yaml`): #12's first recipe, `unet_baseline_v1.yaml` (same config hash: 3000 steps, batch 16,
  same targets, augmentation and optimizer, training seed 12; also 13 and 14 where noted). Runs differ only in
  `seed`, `init.checkpoint` (none, MAE or MAE + cross-scale; the body is loaded, the heads start fresh),
  `init.freeze` and `data.label_subset`: a seeded random share of the training views that keep their labels (1, 3,
  10, 30, 100%, nested across shares; label seeds 0 and 1 at 1-10%, seed 0 above), or only the views of one stain
  (YO) or of levels 0-2. GPUs: A100, except the frozen-encoder runs, the training-seed-13 runs and the two
  pretrained training-seed-14 runs (RTX Pro 6000; the A100 queue was full).
- **Evaluation**: #12's `dense_eval` on every view of both held-out splits (subject SChmi53 and a MITU01 slab,
  147 views each, stains LEC, NN and YO; nuclei targets exist at levels 0-1 of NN and YO only), plus per-stain and
  per-level values (`hwseg.train.ssl_report groups`). The from-scratch run with all labels reproduces #12's
  `unet3d-a100pre` to three decimals on every number.

## Did pretraining learn anything?

Yes, within its task. Held-out reconstruction error of the hidden voxels (1 = predicting each crop's mean), next
to a blur fill from the visible voxels that knows nothing about the data:

| pretraining | hidden-voxel error, subject / slab | blur fill | same point found at the adjacent level (top-1) |
|---|---|---|---|
| MAE | 0.33 / 0.21 | 0.42 / 0.32 | - |
| MAE + cross-scale | 0.33 / 0.23 | 0.41 / 0.33 | 0.29 / 0.20 (chance 0.03) |

The gain is large at levels 3-6 (errors 0.04-0.19 against 0.15-0.26) and small at level 0 (0.77 against 0.87 on
the held-out subject), where the hidden blocks hold cell-scale detail.

## Label efficiency

![label efficiency](figs/ssl_label_efficiency.png)

Lines: mean of the two held-out splits over runs; bands: range over label seeds (1-10%) and training seeds (100%).
Table: held-out subject / slab; `runs` counts (label seed, training seed) pairs; the last two columns are #12's
consistency checks (tissue Dice under contrast perturbations; tissue-fraction difference between adjacent levels,
lower is better).

<!-- SWEEP -->
| labeled views | init | runs | tissue Dice | nuclei Dice | nuclei instance F1 | contrast: tissue Dice | scale: tissue fraction diff |
|---|---|---|---|---|---|---|---|
| 29 (1%) | from scratch | 2 | 0.764 / 0.865 | 0.410 / 0.400 | 0.240 / 0.172 | 0.920 / 0.900 | 0.247 / 0.127 |
| 29 (1%) | MAE | 2 | 0.770 / 0.864 | 0.398 / 0.386 | 0.247 / 0.181 | 0.920 / 0.889 | 0.210 / 0.127 |
| 29 (1%) | MAE + cross-scale | 2 | 0.755 / 0.845 | 0.404 / 0.396 | 0.251 / 0.185 | 0.917 / 0.918 | 0.202 / 0.130 |
| 88 (3%) | from scratch | 2 | 0.865 / 0.905 | 0.498 / 0.468 | 0.338 / 0.242 | 0.881 / 0.909 | 0.106 / 0.084 |
| 88 (3%) | MAE | 2 | 0.844 / 0.909 | 0.470 / 0.454 | 0.311 / 0.225 | 0.901 / 0.919 | 0.135 / 0.116 |
| 88 (3%) | MAE + cross-scale | 2 | 0.850 / 0.900 | 0.467 / 0.456 | 0.306 / 0.240 | 0.895 / 0.906 | 0.130 / 0.101 |
| 294 (10%) | from scratch | 2 | 0.908 / 0.934 | 0.547 / 0.504 | 0.371 / 0.263 | 0.848 / 0.916 | 0.070 / 0.032 |
| 294 (10%) | MAE | 2 | 0.908 / 0.931 | 0.552 / 0.509 | 0.383 / 0.262 | 0.886 / 0.890 | 0.081 / 0.037 |
| 294 (10%) | MAE + cross-scale | 2 | 0.911 / 0.931 | 0.546 / 0.504 | 0.362 / 0.256 | 0.877 / 0.884 | 0.091 / 0.039 |
| 882 (30%) | from scratch | 1 | 0.915 / 0.934 | 0.517 / 0.461 | 0.282 / 0.185 | 0.865 / 0.929 | 0.061 / 0.034 |
| 882 (30%) | MAE | 1 | 0.915 / 0.928 | 0.515 / 0.465 | 0.270 / 0.181 | 0.883 / 0.894 | 0.074 / 0.051 |
| 882 (30%) | MAE + cross-scale | 1 | 0.932 / 0.932 | 0.528 / 0.482 | 0.289 / 0.202 | 0.861 / 0.892 | 0.058 / 0.030 |
| 2940 (100%) | from scratch | 3 | 0.912 / 0.934 | 0.522 / 0.481 | 0.281 / 0.192 | 0.863 / 0.902 | 0.093 / 0.029 |
| 2940 (100%) | MAE | 3 | 0.920 / 0.936 | 0.525 / 0.491 | 0.288 / 0.207 | 0.873 / 0.918 | 0.089 / 0.031 |
| 2940 (100%) | MAE + cross-scale | 3 | 0.926 / 0.938 | 0.531 / 0.494 | 0.309 / 0.214 | 0.867 / 0.885 | 0.068 / 0.032 |
<!-- /SWEEP -->

**No 10-100x label saving.** With #12's recipe unchanged, both pretrained bodies match training from scratch
within a few hundredths at every label share. Which views keep their labels matters far more than the initialization: with 29 labeled views
(1%), nuclei instance F1 is 0.36-0.39 for label seed 0 and 0.05 for label seed 1, whatever the init. Up to 30%
labels, at a fixed label seed, the three inits differ by at most 0.03 in tissue and nuclei Dice and 0.04 in F1.
From scratch, tissue Dice reaches its plateau (0.91-0.93) with about 300 labeled views (10%), so these rule-made
targets leave little room to save labels. Nuclei agreement falls beyond 10% labels for every init alike: a property
of the targets or of the fixed 3000-step recipe (not investigated), not of pretraining. With all labels and three
training seeds, MAE + cross-scale is ahead by a margin that is suggestive, not established: tissue Dice
higher by 0.010-0.017 on the held-out subject (0.002-0.007 on the slab) in each of the three seeds (one donor, one
slab), and nuclei Dice up to +0.03 and F1 up to +0.06 with seeds 12 and 14 but 0.005-0.009 lower with seed 13.
MAE alone lies in between. These gains are of the size of the training-seed spread from scratch (subject: tissue
0.909-0.917, nuclei 0.514-0.531, F1 0.267-0.301).

## Robustness

Labels from one stain or a few levels only; agreement on the held-out groups that had no labels (unseen) and on
those that had (seen), mean of the per-group values and of the two held-out splits, next to the all-label runs:

<!-- TRANSFER -->
| labels from | init | tissue Dice, unseen stains (LEC, NN) | tissue Dice, seen (YO) | nuclei Dice, unseen | nuclei Dice, seen |
|---|---|---|---|---|---|
| stains YO (588 views) | from scratch | 0.890 | 0.957 | 0.408 | 0.600 |
| stains YO (588 views) | MAE | 0.887 | 0.965 | 0.402 | 0.623 |
| stains YO (588 views) | MAE + cross-scale | 0.885 | 0.962 | 0.387 | 0.643 |
| all (reference) (2940 views) | from scratch | 0.906 | 0.949 | 0.380 | 0.525 |
| all (reference) (2940 views) | MAE | 0.911 | 0.954 | 0.386 | 0.531 |
| all (reference) (2940 views) | MAE + cross-scale | 0.915 | 0.957 | 0.386 | 0.537 |

| labels from | init | tissue Dice, unseen levels (L3,L4,L5,L6) | tissue Dice, seen (L0,L1,L2) | nuclei Dice, unseen | nuclei Dice, seen |
|---|---|---|---|---|---|
| levels L0,L1,L2 (1260 views) | from scratch | 0.784 | 0.937 | - | 0.560 |
| levels L0,L1,L2 (1260 views) | MAE | 0.804 | 0.946 | - | 0.560 |
| levels L0,L1,L2 (1260 views) | MAE + cross-scale | 0.812 | 0.954 | - | 0.562 |
| all (reference) (2940 views) | from scratch | 0.918 | 0.930 | - | 0.518 |
| all (reference) (2940 views) | MAE | 0.922 | 0.937 | - | 0.523 |
| all (reference) (2940 views) | MAE + cross-scale | 0.922 | 0.945 | - | 0.527 |
<!-- /TRANSFER -->

- **Cross-scale: a small gain, suggestive only.** With labels from levels 0-2 only, both pretrained bodies agree
  better at the unseen levels 3-6 in both training runs (one donor and one slab, two seeds): 0.809 / 0.799 (MAE)
  and 0.827 / 0.798 (MAE + cross-scale) against 0.800 / 0.768 from scratch (seeds 12 / 13), i.e. +0.01 to +0.03
  tissue Dice. The cross-scale term adds over MAE only with seed 12. With all labels the inits tie at levels 3-6. The
  scale-consistency column of the sweep does not improve with pretraining.
- **Cross-stain:** with labels from YO only, no init helps on the unseen stains LEC and NN (tissue Dice
  0.885-0.890; NN nuclei Dice 0.39-0.41).
- **Contrast:** no consistent effect. Tissue Dice under #12's contrast perturbations moves by up to 0.09 between
  training seeds of the same init and split (0.85-0.95 with all labels), more than between inits.

## Frozen encoder

Encoder frozen after initialization, decoder and heads trained (random encoder for "from scratch"); a direct test of
whether the pretrained features carry segmentation-relevant information:

<!-- FROZEN -->
| labeled views | init, frozen part | tissue Dice | nuclei Dice | nuclei instance F1 |
|---|---|---|---|---|
| 29 (1%) | from scratch, enc frozen | 0.698 / 0.829 | 0.460 / 0.462 | 0.352 / 0.268 |
| 29 (1%) | MAE, enc frozen | 0.747 / 0.846 | 0.489 / 0.489 | 0.400 / 0.321 |
| 29 (1%) | MAE + cross-scale, enc frozen | 0.731 / 0.829 | 0.483 / 0.468 | 0.404 / 0.299 |
| 294 (10%) | from scratch, enc frozen | 0.887 / 0.927 | 0.517 / 0.487 | 0.328 / 0.239 |
| 294 (10%) | MAE, enc frozen | 0.915 / 0.928 | 0.556 / 0.513 | 0.432 / 0.304 |
| 294 (10%) | MAE + cross-scale, enc frozen | 0.910 / 0.923 | 0.540 / 0.504 | 0.384 / 0.272 |
<!-- /FROZEN -->

This suggests that the pretrained encoders carry useful features (one run per cell, so suggestive). Frozen, they beat
a frozen random encoder at both shares
(nuclei Dice +0.01-0.04, F1 +0.03-0.10, tissue Dice up to +0.05 on the held-out subject and about equal on the
slab; MAE best), and with 10% labels the frozen MAE encoder comes within 0.03 of training everything from scratch
(same label seed: tissue 0.929 / 0.931, nuclei 0.578 / 0.539, F1 0.460 / 0.324). Training everything reaches the
same point from a random start, so in the sweep the pretrained features bring no gain. Label seed 0, training seed
12 only.

## Weights and configs

Not committed (65-67 MB each); on ORCD in the run root of the training work directory (`$HWSEG_WORK/runs/`):

| run | checkpoint | sha256 | config hash |
|---|---|---|---|
| MAE | `ssl-mae-v2/checkpoints/ckpt-0010000.pt` | `eeaf2d5ecf2ba41c78cb41d450447ed9cf6125c842b27db31873c2ca03d3aadb` | `5cbcb7850f7b` |
| MAE + cross-scale | `ssl-mae-xscale-v2/checkpoints/ckpt-0010000.pt` | `4fc2f03765a7e7e440d1b604a74070ecd2dc40ddb222aa6d420c41721e4012a4` | `960276a46c1b` |

Fine-tuned runs are `runs/ssl-ft-<id>/` (ids like `mae-f010-s0`); `train/README.md` has the commands.

**Run records.** `docs/models/runs/` holds a path-free copy of every run's records (`python -m
hwseg.train.runrecord`): `ssl-mae-v1` (stopped), `ssl-mae-v2`, `ssl-mae-xscale-v2` and the 45 `ssl-ft-*` runs,
each with `config.yaml`, `run.json`, the training log, `eval.json`, `eval_groups.json` (fine-tuning runs) and
`RECORD.json` (sha256 of the copies and of the newest checkpoint). `docs/models/runs/ssl-summary.json` holds the
summary rows. The three tables above are made from those records alone, and `tests/test_ssl.py` checks that they
still are:

```bash
python -m hwseg.train.ssl_report tables docs/models/runs/ssl-ft-* --doc docs/models/SSL-PRETRAINING.md --check
python -m hwseg.train.ssl_report summary docs/models/runs/ssl-ft-* --json docs/models/runs/ssl-summary.json \
    --figure docs/models/figs/ssl_label_efficiency.png
```

From the run directories on ORCD: `python -m hwseg.train.ssl_report groups RUN...` (per-stain and per-level
values), then `runrecord` and the commands above. Twelve runs got their `eval_groups.json` later than the others,
from this branch's code after its rebase (`code_commit` and `code_tree` in the file); they feed no table.

**Code of the runs.** Each `run.json` names the commit the run trained at (`git_commit`): eight commits of this
branch from before later rebases. GitHub still holds all eight as unreachable commits, but a clone of the
repository cannot check them out; `docs/models/runs/patches-ssl/` and each run's `CODE.json` keep their code (next
section). Five runs (`ssl-mae-v1`, `ssl-ft-scratch-f001-s0`, `ssl-ft-scratch-f003-s0`, `ssl-ft-mae-f100-t14`,
`ssl-ft-xscale-f100-t14`) also record `git_dirty: true`: they ran with uncommitted changes in the checkout, which
were not recorded. The runs that load a pretrained body computed their config hashes before
`init.checkpoint` entered the hash by run and file name (`config.init_identity`, train/README.md); resume and
`hwseg.train.reeval` recognize the earlier rule (`config.recorded_hash`), so these runs keep their recorded hashes.
`ssl-mae-v1` also predates `ssl.norm_target`: its `config.yaml` has no such key, and it ran with
`ssl.norm_target=false` (the setting that gives its recorded hash), not the default.

## Code of the runs (issue #136)

**What is archived.** The eight run commits were rebased away, so this branch keeps their code instead:
`docs/models/runs/patches-ssl/` holds one patch per commit (`git diff --binary` of `src`, `train` and `scripts`),
each from the previous commit of the chain and the first from `ce8bf3e`, a commit on main. Every run record has a
`CODE.json`: its commit, the patches to apply in order to `ce8bf3e`, the git tree ids of the three paths at the run
commit, the patches' sha256 and the run's `git_dirty`. `scripts/run_code.py` writes these files (`chain`, the
multi-run form of #60's `make`) and checks them:

```bash
python scripts/run_code.py check docs/models/runs/ssl-*/
```

`check` applies the patches in a temporary worktree of the base and compares the tree ids. Tree ids name content,
so a match proves the rebuilt files are the commit's, byte for byte. It needs a full clone, which has `ce8bf3e`,
but not the run commits. `tests/test_ssl.py` runs it on every record when the clone has the base, and skips that part
in a shallow clone. A test repository whose run commits are garbage-collected covers the chain, a dirty run and a
file that names no commit. All 48 records give "code reproduced exactly" for their commit.

**Checked from a fresh clone.** On 2026-12-19, a new full-history clone of the repository from GitHub (`git clone`,
not shallow) had none of the eight run commits, nor `873f8c1` (`git cat-file -e` fails for each), and had `ce8bf3e`
and `8373996` on main. At `6c8d7a4`, the commit that added this archive, `check` on all 48 records gave: 14 exact;
29 exact, with the code of `eval_groups.json` not recorded; and the five dirty runs, whose commit's code is exact and
whose uncommitted changes were not recorded (four of them also without a recorded `eval_groups.json` code). The two
`run_code` tests in `tests/test_ssl.py` passed in that clone, with the full check, not skipped. That commit is
`5bb39cb` since the rebase onto main `12c244c` (2026-12-21; `6c8d7a4` is gone with the rebase). There, a clone of this
branch alone (`git clone --single-branch`: none of the run commits, nor `873f8c1` or `6c8d7a4`) gave the same 48
results, and the same tests passed.

| run commit | runs | uncommitted changes |
|---|---|---|
| `1bba869` | `ssl-mae-v1`, `ssl-ft-scratch-f001-s0`, `ssl-ft-scratch-f003-s0` | **not recorded** (`git_dirty`) |
| `2fcb1de` | `ssl-mae-v2`, `ssl-mae-xscale-v2`, `ssl-ft-scratch-` f010-s0, f030-s0, f100-s0 | none |
| `b949468` | `ssl-ft-xscale-f001-s0` | none |
| `79828b3` | `ssl-ft-mae-` f010-s0, f030-s0, f100-s0; `ssl-ft-xscale-` f003-s0, f010-s0, f030-s0, f100-s0 | none |
| `09b04bf` | `ssl-ft-mae-` f003-s0, f003-s1, lv012, yo; `ssl-ft-xscale-` f001-s1, lv012 | none |
| `b5bed6d` (same code as `09b04bf`) | `ssl-ft-mae-` f001-s0, f001-s1, f010-s1; `ssl-ft-scratch-` f001-s1, f003-s1, f010-s1, lv012, yo; `ssl-ft-xscale-` f003-s1, f010-s1, yo | none |
| `7b250b6` | the 13 `-t13`, `scratch-f100-t14` and `frozenenc` runs | none |
| `e77b012` | `ssl-ft-mae-f100-t14`, `ssl-ft-xscale-f100-t14` | **not recorded** (`git_dirty`) |

**What is missing, per record.**

- **Five dirty runs.** `git_dirty: true` means that `git status --porcelain --untracked-files=no` listed changed
  tracked files when the run started. Nothing saved those changes. The local clone's stashes, reflogs and
  unreachable objects hold no version of the code from those minutes (its one unreachable SSL `config.py` has keys
  of #13 that were added later), so no patch can be made for them, and none is offered. Their
  `CODE.json` says `uncommitted_changes: "not recorded"`, and `check` reports that their commit's code is rebuilt,
  not theirs. What is known does not show the content. The three `1bba869` runs started 5-10 minutes after that
  commit and 1-6 minutes before the next one (`2fcb1de`, which changed `ssl.py`, `loop.py` and `config.py`). The two
  `e77b012` runs started 19 minutes after that commit and 7 minutes before the next one (`03199e0`, which changed
  only this page and its figure). `git_dirty` also counts edits to docs, so whether the uncommitted changes touched
  code cannot be decided now.
- **`eval_groups.json`.** These files feed the two TRANSFER tables. 33 of the 45 name no commit: `ssl_report
  groups` wrote them from the branch's checkout between 2026-12-16 22:28 and 2026-12-17 02:26 UTC, and did not
  record that checkout. Their `CODE.json` marks this as `files: eval_groups.json: code: "not recorded"`. The other 12
  (`ssl-ft-mae-` f001-s0, f001-s1, f010-s1; `ssl-ft-scratch-f010-s1`; `ssl-ft-xscale-` f003-s1, f010-s1; and the six
  `frozenenc` runs) name `873f8c1`, an id from before this branch's latest rebase. Its code is rebuilt from
  `patches-ssl/873f8c18d9f0.patch` on main's `8373996` and checked the same way.
- `eval.json` comes from the training process itself, so its code is the run's code, with the same gap for the
  dirty runs. `git_dirty` does not cover untracked files. Checkpoints are on ORCD only, with their sha256 in
  `RECORD.json`.

**Not re-run.** No training was repeated for this. A decisive comparison (from scratch against MAE against MAE +
cross-scale at matched annotation budgets) needs runs from clean, reachable commits, with the config and weight
digests linked. That is the scope of #136 and #123, with grouped validation inside training (#122). GPU jobs on ORCD
have also been failing the group's allocation guard. Until then, the results above stay an exploratory comparison.
The dirty runs are the weakest records in it: the from-scratch 1% and 3% runs of label seed 0, and the
training-seed-14 pretrained runs with all labels. `ssl-mae-v1`, the stopped first pretraining run, feeds no table.

## Limits and next steps

- **Short and small.** One pretraining run per objective, 10,000 steps (10 minutes). Longer pretraining, other mask
  sizes and stronger contrastive setups (larger batches, more levels per item; retrieval is only 0.20-0.29) are untried.
- **No data beyond the labeled pool.** Pretraining used the same 2940 bank views that fine-tuning draws labels from.
  The case for self-supervision is unlabeled data at scale; streamed pretraining on DANDI 000108 (`data.kind=zarr`,
  `ZarrSSL`, unit-tested on synthetic strips) is implemented but was not run.
- **Recipe.** Fine-tuning reused #12's from-scratch recipe (lr 2e-3, 3000 steps). A lower learning rate for the body,
  layer-wise decay or a shorter schedule may keep more of the pretrained features; not tried.
- **Seeds.** Two label seeds at 1-10% and one at 30%; three training seeds with all labels, two for the level
  transfer and one elsewhere (stain transfer, frozen encoder). Differences below the seed spread are noise; the
  independent units are one held-out donor and one held-out slab, so no confidence interval can be given. Prevalence,
  balanced accuracy, MCC and PR-AUC (`hwseg.train.reeval`) were not computed for these runs.
- **Targets.** Agreement with rule-made targets rewards copying the rules. Pretraining may matter more against human
  labels, which do not exist yet; this study cannot say.
- A first MAE run (`runs/ssl-mae-v1`, unstandardized target) only matched predicting each crop's mean and was stopped
  at step 5593; standardizing the target per crop fixed it (`ssl.norm_target`).

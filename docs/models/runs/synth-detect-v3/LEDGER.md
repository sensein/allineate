# synth-detect-v3 ledger (issue #181)

Display-like augmentation and paired-view consistency for the synthetic nuclei detectors. Protocol, results and the
decision: [SYNTH-DETECT.md, round 3](../../SYNTH-DETECT.md#round-3-display-like-augmentation-and-paired-views-issue-181).

**Decision (2026-12-21): not published.** v3a passed the declared rule (no worse on seed-held-out synthetic truth and
CellSeg3D, more robust over display settings and on 000108 views) but lost 0.15 F1 against the registered v2 (0.10
against the single v2 retrain) on held-out-geometry synthetic truth, which the rule had left out. v2 stays the registered version (`synth-detect-v2/`).

Code: commit `4c32b41` (frozen copy for every job; `RECORD.json` `code_commit`). One GPU per run, 6000 steps, seed
157; restart-safe jobs (checkpoint every 250 steps).

| run | config | GPU | hwseg config hash | synth_hash | role |
|---|---|---|---|---|---|
| `det3d_v3a` | `det3d.yaml` | H100 | `ce43796e9632` | `1f27f17e6664` | v3a (display set) |
| `det2d_v3a` | `det2d.yaml` | H100 | `49e718a91009` | `f037205b04b5` | v3a |
| `det3d_v3b` | `det3d_pair.yaml` | H100 | `ce43796e9632` | `62a7660b2bb0` | v3b (display + paired consistency) |
| `det2d_v3b` | `det2d_pair.yaml` | H100 | `49e718a91009` | `a5d3ac31b2cc` | v3b |
| `det3d_v3b_feat` | `det3d_pair.yaml pair.feature_weight=0.1` | A100 | `ce43796e9632` | `a44a6a81c152` | ablation: feature-level term |
| `det3d_v3b_real` | `det3d_pair.yaml real.enabled=true` | A100 | `ce43796e9632` | `1730a2fe1ce9` | ablation: unlabeled 000108 agreement |
| `det3d_v2re` | `det3d.yaml synth.display=none` | H100 | `d7ac146db123` | `52632b670b0e` | diagnostic: v2 recipe retrained (run-to-run spread) |
| `det3d_nolc` | display set without `local_contrast` | H100 | `d7ac146db123` | `f5161bdba09e` | diagnostic: held-out geometry cause |

The `synth_hash` in each run's `DONE.json` was computed before the priors path was replaced by the priors file's
sha256 (it depends on the checkout location); the table gives the hash of the same `synth.yaml` under the current
`hwseg.synth.train.synth_hash`. `det3d_nolc` was run as `synth.display=none` with the three other display
augmentations listed in `synth.augment`, so it shares v2's hwseg config hash (`d7ac146db123`, which does not see
`synth.augment`) and its `DONE.json` records `display_ranges_sha256: null` although its `display` augmentation read
the ranges file; it used `contrast_ranges.json` sha256 `54cf3780531e`, as did every display run here. The current code
records the ranges sha256 whenever any applied augmentation is `display`. Every run resumed once from its checkpoint (one requeue each).

Files: `<run>/synth.yaml`, `config.yaml`, `DONE.json`, `metrics.jsonl`; `eval/params-<set>.json` (decoding
thresholds chosen on validation seeds), `eval/public.json` (CellSeg3D), `eval/robust-bank.json` (consistency on 84
held-out 000108 views). The synthetic evaluation and robustness JSONs (`synthetic.json`, `synthetic-heldout.json`,
`robust-val.json`, `robust-test.json`, 0.3-1.1 MB each) are identified by sha256 in `RECORD.json`, with the newest
checkpoint of each run. Evaluation sets pair the ablation and diagnostic `det3d` runs with `det2d_v3b` (ablations)
or `det2d_v3a` / v2's `det2d` (diagnostics); only their `det3d` rows are read.

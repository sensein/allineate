# synth-detect-v3, round 4 ledger (issue #225)

Widened synthetic geometry, nuclear stains only (YO, NN), display augmentation on. Protocol, results and the
decision: [SYNTH-DETECT.md, round 4](../../../SYNTH-DETECT.md#round-4-widened-geometry-nuclear-stains-only-issue-225).

**Decision (2026-12-21): not published.** Neither arm is no worse than v2 on truth: on v2's own ranges `det3d` loses
0.14 (wide-only, mean over seeds), 0.125 (mix, mean) and 0.11 (chosen seed) F1 at IoU 0.5 and `det2d` on single planes 0.04, and the chosen seed loses 0.12 CellSeg3D centroid F1 for
`det3d`. Both arms are more robust to display settings. On the new held-out geometry no model beats v2 at instances.
v2 stays the registered version (`synth-detect-v2/`).

Code: wide-only arm trained from commit `4924f2a`; mix arm, every evaluation, robustness and CellSeg3D run from
commit `583f2c0` (frozen copies made before the branch was rebased onto main, from `b3c9b74` and `b5f1ec7`; the
rebase brought in main's level-set and label changes only; `src/hwseg/synth/` and `train/` are the same; `RECORD.json`). One GPU per run, 6000 steps, final checkpoint; restart-safe jobs (no
run was requeued). Measured ranges: `ranges.json`.

| run | GPU | hwseg config hash | synth_hash | arm |
|---|---|---|---|---|
| `det3d_v3_s157` | H100 | `ce43796e9632` | `9c8f3e6396c9` | wide-only (`det3d_v3.yaml`) |
| `det3d_v3_s158` | H100 | `fc148d908b38` | `531244d9ce1e` | wide-only |
| `det3d_v3_s159` | A100 | `bc14b84db02d` | `eabda50d9ded` | wide-only |
| `det2d_v3_s157` | H100 | `49e718a91009` | `06c6edd2cadd` | wide-only (`det2d_v3.yaml`) |
| `det2d_v3_s158` | H100 | `aef967fdd961` | `1e7277d71f31` | wide-only |
| `det2d_v3_s159` | A100 | `5842e6444963` | `a645a1fbaf73` | wide-only |
| `det3d_v3mix_s157` | H100 | `ce43796e9632` | `3c529351f14f` | mix (`det3d_v3mix.yaml`) |
| `det3d_v3mix_s158` | H100 | `fc148d908b38` | `683174d1246f` | mix, **chosen seed** |
| `det3d_v3mix_s159` | A100 | `bc14b84db02d` | `ed9c68513664` | mix |
| `det2d_v3mix_s157` | A100 | `49e718a91009` | `02225c4b314c` | mix (`det2d_v3mix.yaml`) |
| `det2d_v3mix_s158` | A100 | `aef967fdd961` | `42b3273efcbc` | mix, **chosen seed** |
| `det2d_v3mix_s159` | H100 | `5842e6444963` | `d69069c1d7f0` | mix |

The hwseg config hash does not see the `synth` settings, so it differs by seed only and is shared by the two arms; `synth_hash` is the value in each run's
`DONE.json`, computed with the priors path of the frozen copy. Paths in the copied configs are written as
`${REPO}` (the frozen copy) and `${HWSEG_WORK}`.

Selection (pooled validation `train,wide`, mean of `det3d` and `det2d` F1 at IoU 0.5): wide-only 0.481 / 0.497 /
0.484, mix 0.489 / 0.503 / 0.499; v2 (its own validation) 0.530.

Files: `<run>/synth.yaml`, `config.yaml`, `DONE.json`, `metrics.jsonl`; `eval/params-<run>.json` (decoding
thresholds), `eval/negative-<run>.json` (LEC negative check), `eval/public-<run>.json` (CellSeg3D),
`eval/robust-bank-<run>.json` (consistency on 84 held-out 000108 YO / NN views). The synthetic evaluation JSONs
(`synthetic.json`, `synthetic-wide.json`, `synthetic-heldout.json`, `synthetic-heldout2.json`) and the robustness
curves (`robust-test.json`), 0.2-0.3 MB each, are identified by sha256 in `RECORD.json`, with each run's checkpoint.

**LEC vessels** (same round; [SYNTH-DETECT.md](../../../SYNTH-DETECT.md#lec-vessels-vessynth-zero-shot-and-fine-tuned-hwsegsynthvessels)):
`vessels.json` records the upstream commits (synthspline, VesSynth, cornucopia, oct_vesselseg), the sha256 of the five
VesSynth weight files and of the fine-tuned checkpoint (kept on the cluster, not published: the weights carry no
licence statement), and the dropped seeds; `vessels/` holds the evaluation JSONs (`_dark`: input inverted; real views at threshold 0.3, first run at 0.5 as
`-thr0.5`), the measured ranges, the ONNX
feasibility record and the fine-tuning history.

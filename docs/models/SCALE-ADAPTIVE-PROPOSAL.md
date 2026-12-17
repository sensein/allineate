# Scale-adaptive model (#13): design proposal

**Status: proposal for review by the model leads (needs-design).** No model code is part of it. The parameter, FLOP
and browser numbers come from throwaway probes (random weights, no training); how they were measured is in the
appendix. Everything said about labels is agreement with rule-made weak labels, not accuracy: there are no human labels
yet.

## In short

- **The question has narrowed.** #12's plain 3-D U-Net, trained across levels 0-6 with no scale input, already agrees
  with the tissue rule at Dice 0.88-0.97 at every level. What it cannot do is see past its 16 x 128 x 128 window, which
  is 0.3 x 0.5 mm at level 0, while cortex, white matter, sulci and the tissue edge are defined over 0.3-1 mm. #13 should
  test whether **context** (seeing beyond the window) and **scale information** (being told the voxel size) improve
  those classes and cross-level consistency, at an acceptable browser cost.
- **Candidate (a), built first:** #12's U-Net + FiLM on per-axis log2 voxel size + a small context U-Net on the same
  center at level L+2 (4x the extent), added at the encoder stage whose grid equals L+2's. 5.9-6.9 M parameters,
  42-67 GFLOPs per 16 x 128 x 128 tile against C2's 33.
- **Candidate (b), built second:** a hybrid hierarchical 3-D transformer: C2's convolutional stages at full and half
  resolution, three transformer stages (overlapped patch merging, spatial-reduction attention, Mix-FFN) at in-plane
  strides 4-16, and C2's decoder. 5.6 M parameters, 34 GFLOPs per tile. A pure SegFormer is ruled out: it predicts at a
  quarter of the in-plane resolution, too coarse for nuclei 2-4 voxels across.
- **Browser probe (onnxruntime-web 1.29, the version the demo pins), with a finding for #12 and #15:** the WebGPU
  provider rejects 3-D `ConvTranspose` and grouped 3-D `Conv`, so #12's exported U-Net does not run on WebGPU as it
  stands. An exact rewrite (1x1x1 conv + 3-D pixel shuffle) converts #12's trained weights with identical outputs, and a
  per-plane depthwise conv fixes (b). On an RTX PRO 6000 a 16 x 256 x 256 tile takes 228 ms (C2), 245 ms ((a)) and
  189 ms ((b)) on WebGPU, about 1-1.4 s on WASM with 8 threads: roughly 8-10 s per full view on that GPU. fp16 did not
  run (no `shader-f16` in headless Chromium 131 on Linux), so fp32 is the baseline.
- **Decision rule, declared before training:** a candidate replaces C2 only if it beats C2 on the context classes at
  levels 0-2 by more than the training-seed spread on both held-out splits, does not regress tissue, nuclei or the
  consistency checks, and passes the registry gates. If neither does, C2 stays and the negative result is recorded.
- **Budget:** about 35 GPU-hours on ORCD for 6 arms x 3 seeds x 2 training lengths, the conditional arms and the
  browser runs, with a 30 % margin.

## 1. The question

The pilot handled scale outside the model (level routing, `_x2/_x4/_x8` variants, display windows). C2 (#12) handles
it by randomization: one U-Net trained on every level, with no scale input. #13 asks whether a model that is told the
scale, sees more context, or both, does better than C2, at what cost in the browser, and whether to keep one, both or
neither. Three sub-questions, each with its own ablation:

- **Q1, scale information.** Does FiLM on the voxel size help beyond level randomization?
- **Q2, context.** Does seeing beyond the window help the classes defined over more than the window, at fine levels?
- **Q3, architecture.** With the same data, normalization and budget, does a hierarchical transformer beat the U-Net
  family, and is it worth its browser cost?

## 2. What the evidence says

| # | finding (source) | consequence for #13 |
|---|---|---|
| E1 | Acquisition explains 21-26 % of the variance in view median intensity, level 2-4 %; the held-out donor is 0.7-1.0 log units darker (#9, section 3). | Per-acquisition normalization and C2's intensity augmentation in every arm. |
| E2 | Per-acquisition beats per-view normalization: +0.10 to +0.12 balanced accuracy in #9's probe (partly circular with per-slab labels); in #12, tissue Dice 0.755 against 0.613, and the view-level head at chance with per-view normalization. | No per-view standardization. Rank normalization only per acquisition (section 3). |
| E3 | Level explains 36-43 % of the variance in dynamic range, noise and texture length (#9, section 3)... | Scale changes appearance, so conditioning has something to explain... |
| E4 | ...but a voxel-size feature added at most +0.015 balanced accuracy, with inconsistent sign; 4x and 15x data differ at the same voxel size (one acquisition) (#9, section 4). | FiLM stays a hypothesis with a mandatory off-ablation. |
| E5 | At 4x levels 0-1 (2.4-5 um voxels) a window shows 3-6-voxel cell texture; from level 2 (about 10 um) on, most windows are dominated by structure longer than the window can measure (#9, section 1; its "fixed physical size, then fixed voxel size" two-regime reading was withdrawn, the break near level 2 was not). | At levels 0-2 the window holds cells but not the tissue around them: context should matter most there, for region classes. |
| E6 | C2 agrees with the tissue rule at Dice 0.88-0.97 at every level with no trend; adjacent-level tissue-fraction difference 0.00-0.11; agreement under a global intensity scale is exact by instance norm, not learned (#12 card). | A strong control. The tissue rule (50 um smoothed Otsu) is local and cannot show the value of context: the comparison needs context-defined targets. |
| E7 | C2's nuclei are merged (0.4-0.7x the rule's density); level 1 / level 0 density ratio 0.67-0.74 for the model, 2.2-8.8 for the rule (#12 card). | Compare models with each other on nuclei consistency, not with the rule. |
| E8 | SSL pretraining saved no labels; +0.01 to +0.03 tissue Dice at unlabeled coarse levels (#14). | Not in the main comparison; an option if (b) underfits. |
| E9 | C2's theoretical receptive field is about 155 voxels in-plane (section 5), and instance norm couples every output to the whole tile. | In a 128-voxel crop attention adds no information. Context means a wider window: (a) gets it from level L+2, (b) only from larger crops. |
| E10 | The pilot's hierarchical WGSL programs take about 4 s per 401 x 401 x 13 tile on an L40S; with WebGPU default limits (128 MiB bindings) the cell and vessel programs fail coverage (#4; STATUS.md). | Keep a tile's largest tensor under 128 MiB; test on default limits. |
| E11 | The bank's zoom stacks crop the same center at levels 0-6 (bank README). | (a)'s L+2 context comes from the bank without new streaming (L of 0-4). |

## 3. What every arm shares

So that the comparison isolates the architecture and the inputs, every arm uses:

- **Data and splits.** Snapshot bank v1, train split (2940 views, 15 stains, levels 0-6, uniform rows, so random level),
  #12's simulated pyramid-level augmentation, and #12's SynthSeg-style intensity and resolution augmentation unchanged.
  Held-out subject and held-out slab for evaluation only. There is no validation split (#12 noted this). Proposed: hold
  out one train acquisition per main stain (YO, NN, LEC) as `val`, used only to choose the training length, the same
  for every arm.
- **Crop.** 16 x 128 x 128, the whole bank view, for every arm. #12 trained on 16 x 64 x 64 crops; a re-run of C2 at
  the new crop (`C2-128`) is the control, and #12's run stays as the reference point.
- **Normalization.** #12's per-acquisition normalization (tissue median and robust scale from levels 5-6). Optional
  second input channel, tested in (b) (the issue's "rank-normalization input transform from the pilot"): a
  **per-acquisition rank** `u = F(log I)`, where `F` is the empirical CDF of the acquisition's tissue voxels at levels 5-6,
  stored as a 1-D lookup table next to the median and scale. Like the pilot's front end, it is exactly invariant to any
  strictly increasing intensity map of the whole acquisition. Unlike it, it does not rank within the field of view, so
  it does not make the output depend on the tile. It is computed after the non-monotone augmentations (noise, bias
  field, blur) and is unchanged by the monotone ones (shift, scale, gamma).
- **Heads and labels.** #12's heads and rule-made targets (tissue on every view; nuclei on YO and NN at 5.25 um voxels or
  finer; the view-level stratum), plus #17's slab-context targets (tissue excluding sulci and holes, cortex against white
  matter, cortical depth) as soon as #17 provides them. Fallback if #17 is late: dense targets from the bank's own
  `tissue_masks`, computed per slab at level 5 and resampled to each view. All are source `program`, weight 0.1, under the
  pseudo-label decision; the label mix is recorded in every run.
- **Recipe.** #12's optimizer and schedule (AdamW 2e-3, cosine, bf16, batch 16), at #12's 3000 steps and at a longer
  budget (proposed 15 000 steps, chosen on `val`), three training seeds per arm.
- **Export.** ONNX opset 18 (dynamo exporter), fp32 plus an fp16 variant, the WebGPU-compatible rewrites of section 6,
  and #12's parity check.

## 4. Candidate (a): scale-conditioned multi-level U-Net

```
level L view (16x128x128) -> UNet3D encoder, FiLM(log2 voxel) at every stage -----------> decoder -> heads
                                    stage 2 (4x32x32, 64 ch) <- + 1x1x1 conv (zero init) <- center crop 4x32x32
level L+2 view (16x128x128, 4x extent) -> context U-Net, FiLM(log2 voxel + 2) -> 16 ch on the L+2 grid
```

- **Inputs.** `x`, the view at level L, normalized; `spacing`, per-axis log2 voxel size (z, y, x); `ctx`, the view at
  level L+2 with the same center and voxel shape, so it covers 4x the extent (about 0.16 x 1.8 x 1.3 mm at 4x level 0);
  `present`, 0 when L+2 does not exist (L of 5-6) or has no chunks.
- **Main network.** #12's `UNet3D` unchanged (width 16, 5 stages, strides [2,2,2], [2,2,2], [1,2,2], [1,2,2]) with its
  existing `spacing_input` FiLM, zero-initialized.
- **Context network.** A 4-stage U-Net of width 8 (proposed) or 16, strides [2,2,2], [1,2,2], [1,2,2], FiLM on the
  context's voxel size, 16 output channels on the L+2 grid.
- **Fusion.** The central 4 x 32 x 32 voxels of the context output are exactly the main window's footprint at level L+2.
  They are added, through a zero-initialized 1x1x1 conv, to the output of main encoder stage 2, which has the same grid
  (the first two stages pool every axis by 2). Zero initialization means (a) starts as C2 + FiLM: it can warm-start
  from a C2 checkpoint, and `present = 0` gives the "context off" ablation with the same weights.
- **Training.** Context dropout (`present = 0` with probability 0.2), so the model works when the coarse level is
  missing; this also covers L of 5-6.
- **Variants.** (a-thin) a 4-plane context, the same z extent as the main window, because at L+2 a 16-plane window
  reaches past a ~1 mm slab from level 3 on; (a3) levels L, L+1 and L+2, injected at stages 1 and 2, only if (a) beats C2.
- **Interfaces that change.** The bank dataset returns the L+2 view of the same zoom stack. #16's `EvalModel` takes
  `fn(volume, voxel_um)`; (a) needs the stack's L+2 view as well (an adapter change in #16). In the browser the runtime
  fetches a second box at L+2 per tile, with as many voxels as the tile; neighboring tiles share most of it. The context network depends only on L+2
  data, so a later optimization can run it once per view and crop per tile (two ONNX graphs); start with one graph.

## 5. Candidate (b): hierarchical 3-D transformer

- **Why hybrid.** SegFormer's patch embedding has stride 4 and its decoder predicts at a quarter of the input resolution.
  At levels 0-1 a nucleus (about 5 um radius) is 2-4 voxels across, so a quarter-resolution output cannot outline it. Swin-UNETR
  (about 62 M parameters, 7^3 windows that do not fit a 16-plane z axis after two merges) is too large for the browser,
  and UNETR's 16^3 patches are coarser still. So (b) keeps convolutions where the voxels are many and uses attention
  where the tokens are few.

| stage | operation | grid at 16 x 128 x 128 | channels | attention |
|---|---|---|---|---|
| 0 | ConvBlock (two 3^3 conv, instance norm, leaky ReLU) | 16 x 128 x 128 | 16 | - |
| 1 | ConvBlock, stride [2,2,2] | 8 x 64 x 64 | 32 | - |
| 2 | patch merging (3^3 conv, stride [2,2,2]), 2 transformer blocks | 4 x 32 x 32 = 4096 tokens | 64 | 2 heads, keys reduced [1,4,4] to 256 |
| 3 | patch merging (stride [1,2,2]), 2 blocks | 4 x 16 x 16 = 1024 tokens | 128 | 4 heads, keys reduced [1,2,2] to 256 |
| 4 | patch merging (stride [1,2,2]), 2 blocks | 4 x 8 x 8 = 256 tokens | 256 | 8 heads, full |
| dec | #12's decoder (upsampling + ConvBlock with skips), same heads | | | |

- **Blocks.** Pre-norm, spatial-reduction attention, Mix-FFN (linear 4x, per-plane depthwise 3x3 conv, GELU, linear;
  per-plane because WebGPU lacks grouped 3-D convs, section 6). No position embedding; the depthwise conv supplies
  position, as in SegFormer, so any tile size works. FiLM on voxel size after each stage, as in (a). Optional rank
  channel (section 3) as a second input channel.
- **Receptive field.** From stage 2 on, every token attends to the whole tile. C2's theoretical receptive field is
  already about 155 voxels in-plane (sum over its 3^3 convs and strides), more than the 128-voxel crop, and instance norm
  couples outputs to the whole tile. So at 16 x 128 x 128, (b) tests the architecture only; its context advantage needs
  larger crops.
- **(b-wide), conditional.** Train and infer on 16 x 256 x 256 crops. The bank's views are 16 x 128 x 128, so this needs
  a 16 x 256 x 256 extension of the same centers (about 7 GB in float16, one Slurm array like #8's) or streamed boxes
  with targets computed on the fly. Run only if (b) at 128 is at least as good as C2-128.
- **Tile dependence.** Global attention, like instance norm, makes a voxel's output depend on the rest of the tile.
  Train and infer at a fixed tile size and measure tiling consistency (section 8).

## 6. Cost: parameters, FLOPs, ONNX and the browser

FLOPs are 2 x the multiply-accumulates of conv and matmul layers (norms and activations not counted), per tile of one
16-plane input, for the WebGPU-compatible graphs. Browser times: onnxruntime-web 1.29.0 in headless Chromium 131,
hardware WebGPU on an NVIDIA RTX PRO 6000 Blackwell (ORCD node5103) and the WASM provider with 8 threads on the same
node; median of 6 runs after one warm-up, the input uploaded and every output read back on each run. The first run of a
session costs 100-600 ms more (shader compilation). Random weights; no tiling overlap, labeling or streaming.

| model | params | ONNX fp32 / fp16 | GFLOPs 16 x 128^2 / 16 x 256^2 | WebGPU ms 16 x 128^2 / 256^2 / 384^2 | WASM ms 16 x 128^2 / 256^2 |
|---|---|---|---|---|---|
| C2 (#12's U-Net, exact WebGPU rewrite) | 5.55 M | 22.3 / 11.3 MB | 33 / 132 | 73 / 228 / 504 | 254 / 998 |
| (a), context width 8 (proposed) | 5.90 M | 24.0 / 12.2 MB | 42 / 167 | 71 / 245 / 543 | 354 / 1367 |
| (a), context width 16 | 6.92 M | 28.1 / 14.3 MB | 67 / 270 | 122 / 428 / - | 535 / 2095 |
| (a-thin), 4-plane context, width 16 | 6.92 M | 28.1 / 14.3 MB | 46 / 186 | 88 / 301 / - | 358 / 1405 |
| (a3), levels L, L+1, L+2, width 16 | 8.28 M | - | 102 / 407 | not exported | - |
| (b) | 5.61 M | 23.1 / 12.0 MB | 34 / 146 | 68 / 189 / 428 | 278 / 1147 |
| (b) + rank channel | 5.61 M | - | 34 / 147 | not exported | - |
| SegFormer-like, MiT-B0 size (reference, not proposed) | 4.75 M | - | 13 / 66 | not exported | - |

What the probe found about operator support:

- **3-D `ConvTranspose` is not supported** by the WebGPU provider ("Only Conv2d or Conv1d are supported"); the session
  fails at run time instead of falling back to the CPU. Every U-Net in this repo upsamples with it: #12's exported
  `unet3d.onnx` (the trained `unet3d-a100pre` file) fails this way, in hardware and software WebGPU alike. **Exact fix:**
  a 1x1x1 conv to `cout x prod(stride)` channels followed by a 3-D pixel shuffle (reshape, transpose, reshape). Applied to
  #12's trained checkpoint it gives outputs identical to #12's own `unet3d.onnx` in onnxruntime (maximum difference 0.0
  at 16 x 128 x 128 and 16 x 256 x 256), and the converted graph runs on WebGPU. So #12's weights need no retraining;
  the rewrite belongs in #12's export and #15's checks. A cheaper non-exact variant (1x1x1 conv + nearest resize) is
  about 10 % faster at 16 x 256 x 256 and would need retraining.
- **Grouped (depthwise) 3-D `Conv` is not supported.** (b)'s Mix-FFN therefore uses a per-plane depthwise 3x3 `Conv2d`,
  with the planes folded into the batch; attention mixes along z.
- **fp16 did not run**: neither the RTX PRO 6000 nor the L40S (first probe round) nor SwiftShader exposes `shader-f16` in
  headless Chromium 131 on Linux/Vulkan, and fp16 graphs stop at their first cast. fp16 is an option for devices that
  report `shader-f16`, not the baseline.
- Everything else (3-D `Conv`, `InstanceNormalization`, `LayerNormalization`, `MatMul`, `Softmax`, `Erf`, `Gemm`,
  8-D `Reshape` and `Transpose`) ran on WebGPU, and every graph ran on the WASM provider unchanged.
- **WebGPU does not follow FLOPs**: with about the same FLOPs as C2, (b) is 7-17 % faster on WebGPU, while on WASM it is
  10-15 % slower. (a) with a width-8 context costs about the same as C2 at 16 x 128 x 128 and 7-8 % more at larger
  tiles; a width-16 context nearly doubles the cost.

**Memory.** The largest tensors of a tile, in fp32: C2's last decoder concat is 32 channels at full resolution, 128 MiB
at 16 x 256 x 256, exactly the WebGPU default binding limit; (b)'s stage-2 attention scores (2 heads x queries x keys)
are 2 MiB at 16 x 128 x 128, 128 MiB at 16 x 256 x 256 and 2 GiB at 16 x 512 x 512, so (b-wide) beyond 256 needs a
stronger key reduction at stage 2. The probe could not test default limits: onnxruntime-web ignored the default-limits
device it was given (16 x 384 x 384 tiles, whose largest tensor is 302 MB, still ran). This is a check for #15 on a real
laptop GPU.

**Per view.** A 1600 x 900 pixel panel at one voxel per pixel (the coarsest level whose voxel is not larger than a
pixel), 9 output planes, 16 x 256 x 256 tiles with a 32-voxel overlap is 8 x 5 = 40 tiles, one z tile. On the RTX PRO
6000 that is about 9 s for C2, 10 s for (a) with a width-8 context (17 s with width 16) and 8 s for (b), model only,
against the registry's 60 s time budget per view. With WASM on 8 cores it is 40 s (C2), 55 s ((a), width 8) and 46 s
((b)): usable without a GPU but close to the budget. A laptop GPU will be several times slower than this server-class
card; #15 measures that. For comparison, the pilot's `hier_vessels` needed 15-26 s per view on an L40S, streaming
included (#4).

## 7. Training plan

| arm | what it isolates | runs |
|---|---|---|
| C2-128 | control: #12's U-Net at the 16 x 128 x 128 crop | 3 seeds x 2 lengths |
| C2 + FiLM | Q1: conditioning alone | 3 x 2 |
| (a) without FiLM | Q2: context alone | 3 x 2 |
| (a) | Q1 + Q2 (primary candidate) | 3 x 2 |
| (b) | Q3: architecture at the same input | 3 x 2 |
| (b) + rank channel | the pilot's invariance, per acquisition | 3 x 2 |
| conditional: (a3), (a-thin), (b-wide), (b) from #14's MAE body, (a) warm-started from C2 | only if the core result calls for them | 1-3 each |

- **Random level and scale.** Uniform rows of the stratified bank give random levels 0-6 (both native resolutions); #12's
  level augmentation adds 2^k block means; FiLM receives the voxel size of the level actually fed, after simulated
  coarsening. Context dropout as in section 4.
- **Label sources.** No human labels exist. Rule targets of #12 and #17 at weight 0.1. When the first human labels
  arrive (#21 drawing tools, the gold set of docs/labels/QA.md), they enter at weight 1.0 and win where present; they
  are never used for model selection on the gold set itself.
- **Selection.** Fixed recipes, no tuning on held-out splits. `val` chooses the long-run length once, for every arm.

## 8. Evaluation plan and decision rule

Same evaluation as C2: #12's `dense_eval` and #16's harness (`python -m hwseg.evaluate run`) on every view of both held-out
splits, reported per level band (fine 0-1, mid 2-3, coarse 4-6), with paired differences against C2-128 on the same views
and 95 % CIs from a bootstrap over acquisitions.

| family | metric | where it should move |
|---|---|---|
| context classes | Dice and balanced accuracy against #17's slab-context targets (cortex / white matter, tissue excluding sulci, depth band) | (a) at fine levels |
| local classes | tissue Dice, nuclei Dice and instance F1 (levels 0-1) against #12's rules | must not regress |
| scale | #16 family 1: class-fraction difference and IoU between adjacent levels; nuclei density ratio level 1 / level 0 | FiLM may help or hurt |
| contrast, empty | #16 families 2 and 3 | must not regress |
| donor gap | held-out subject minus held-out slab | smaller is better |
| tiling | the same region predicted with two tile offsets (overlap blending): Dice between them | (b), and instance norm in all arms |
| cost | parameters, ONNX size, ms per tile and per view (WebGPU, WASM), largest tensor against 128 MiB | section 6 |
| gates | registry gates through #16's `gate_content` | must pass |

**Decision rule** (declared now; "beats" means the paired difference has a CI above zero on both held-out splits and is
larger than C2-128's spread over three seeds, at least 0.03 in Dice or balanced accuracy):

- **Choose (a)** if (a) beats C2-128 on the context classes at levels 0-2, does not regress local, scale, contrast or empty
  results beyond the seed spread, passes the gates, and costs at most 2x C2 per view in the browser.
- **Choose (b)** if (b) beats both C2-128 and (a) on the context or local classes, or matches (a) at a lower browser
  cost, with tiling consistency no worse than C2's.
- **Keep both** if they win on different tasks (for example (a) on regions, (b) on nuclei) and each passes the gates;
  the registry lists each with its declared band.
- **Neither** if no arm beats C2-128. C2 stays and the result is written up.
- **FiLM** stays only if (a) beats (a) without FiLM, or C2 + FiLM beats C2-128, or it improves scale consistency. The
  **rank channel** stays only if it improves contrast consistency without costing context or local agreement.
- Every decision on rule targets is provisional and is re-checked on the gold set once human labels exist.

## 9. Risks

- **Rule-label ceiling.** C2 already agrees with the tissue rule at 0.92-0.94 on held-out data; small real gains may be
  invisible. Mitigation: context classes, per-level-band reporting, and the gold-set re-check.
- **Context targets are circular.** #17's and the bank's region rules use per-slab Otsu thresholds, and every arm is
  normalized per acquisition (#9 flagged this circularity). The comparison between arms is still fair; absolute numbers
  are not accuracy.
- **Dependency on #17.** If its slab-context targets are late, the bank's `tissue_masks` fallback is weaker (100 um grid).
- **Browser operators.** Measured gaps (3-D `ConvTranspose`, grouped 3-D `Conv`, fp16) could recur with other ops or ORT
  versions. Mitigation: a headless WebGPU smoke run of every exported graph in CI or #15's checks.
- **Tile dependence and memory.** Instance norm and global attention depend on the tile; 128 MiB bindings cap the tile.
  Fixed tile size, tiling-consistency metric, and a default-limits run in the browser probe.
- **Data size for a transformer.** 2940 training views (420 centers x 7 levels) is small; (b) may underfit or overfit.
  Mitigation: `val` curves, #14's pretrained conv body for (b)'s stages 0-1, stronger augmentation.
- **Missing or empty context.** L+2 is absent for L of 5-6, sometimes chunkless, and past the slab in z for L of 3+.
  Context dropout, the `present` flag and the (a-thin) variant.
- **FiLM and scale consistency.** Instance norm made C2's scale agreement partly structural; per-level FiLM codes can
  break it. Measured by the scale family.

## 10. Compute budget on ORCD

| block | runs | per run | GPU-hours |
|---|---|---|---|
| core arms, 3000 steps | 6 arms x 3 seeds = 18 | about 13 min | 4 |
| core arms, 15 000 steps | 18 | about 45 min | 13.5 |
| conditional arms (section 7) | about 10 | about 45 min | 7.5 |
| browser rounds (section 6, M5) | 3 | 30 min | 1.5 |
| margin for preemption and reruns (30 %) | | | 8 |
| **total** | | | **about 35** |

- **Basis.** GPU compute alone (synthetic batches of 16 at 16 x 128 x 128, bf16, forward, backward and AdamW, RTX PRO 6000
  Blackwell, job 33367498): C2 456 samples/s, C2 + FiLM 441, (a) 276 (context width 8) to 225 (width 16), (a-thin) 356,
  (a3) 151, (b) 269; peak memory 2.5-7.2 GB. So 3000 steps need 2-4 minutes of GPU time. The data loader will bind
  first: #12 reached 559 samples/s at 16 x 64 x 64 with 14 workers, and a 16 x 128 x 128 sample has 4x the voxels to
  augment ((a) has two views). The table assumes 100 samples/s for every arm, plus about 5 minutes per run for start-up
  and the in-job evaluation (#12's whole A100 run took 6 min 20 s). Rule targets are computed once and cached for all
  arms (#12 needed 232 s per run for them).
- **Placement.** One GPU, 16 CPUs, 64 GB per run, on `mit_preemptable` (checkpoints every 250 steps already make runs
  preemption-safe). The group's allocation guard refused to start on the L40S nodes of `mit_normal_gpu` and on several
  A100 nodes during this probe (nodes 3407, 3505, 3511, 4203, 1918); it passed on the RTX PRO 6000 nodes (5101, and
  others in the logs of #12 and #14), which are fast enough for every arm here.

## 11. Milestones

- [ ] **M0** This proposal reviewed; open questions (section 12) answered.
- [ ] **M1 Plumbing**: the bank dataset returns the L+2 view and `present`, with context dropout; per-acquisition rank
  table; ShuffleUp in #12's U-Net and export (exact, needed by #15 anyway); #16 adapter that passes the context; tests.
- [ ] **M2 Targets**: #17's slab-context targets (or the `tissue_masks` fallback) in the label mix; cached for all arms.
- [ ] **M3 Core U-Net arms** (C2-128, C2 + FiLM, (a) without FiLM, (a)), 3 seeds, 3000 steps: first report table.
- [ ] **M4 Transformer arms** ((b), (b) + rank) and the long budget for every arm: second report table.
- [ ] **M5 Browser**: export every arm, WebGPU and WASM timing per tile and per view through #15's runtime path, default
  limits, tiling consistency.
- [ ] **M6 Decision**: apply section 8, run the gates, write the model card(s) and the side-by-side report against C2,
  register the chosen model(s) as experimental.
- [ ] **M7** Re-check the decision on the gold set when human labels exist.

## 12. Open questions for the model leads

1. Is agreement with #17's slab-context rules acceptable as the primary decision metric until the gold set exists, or
   should the decision wait for human labels?
2. Is 0.03 (Dice or balanced accuracy, above the seed spread) the right minimum difference?
3. Context: L+2 only (the survey's recommendation), or L+1 as well? 16-plane or 4-plane context in z?
4. Crop: 16 x 128 x 128 for every arm (proposed; it gives (b) a fair window), or C2's 16 x 64 x 64?
5. Is (b-wide) worth a 16 x 256 x 256 bank extension (about 7 GB), or should larger crops be streamed?
6. Which browser device class must the chosen model support? That sets the tile size (128 MiB default limits) and whether
   fp16 can be assumed (`shader-f16`).
7. Rank normalization: per acquisition (proposed, tile-independent) or the pilot's per field of view?
8. Should the comparison train (a) from scratch (proposed) and only the shipped model warm-start from C2?
9. Should the exact ShuffleUp rewrite go into #12's U-Net now, since #15 needs it for WebGPU regardless?
10. Beyond voxel size, should conditioning also see label-free statistics that differ between 4x and 15x data (per-view
    noise estimate, acquisition robust scale)?

## Appendix: how the numbers in this proposal were measured

- **Models.** Throwaway PyTorch definitions of C2 (#12's `UNet3D`, imported read-only), (a) and (b), with random weights;
  not committed (a copy, with the converted #12 graphs, is on ORCD in `allineate-work/scratch/issue13-probe/`).
  Parameters with `numel`; FLOPs with `torch.utils.flop_counter` on meta tensors.
- **ONNX.** `torch.onnx.export(..., opset_version=18, dynamo=True)` at static shapes; fp16 with
  `onnxruntime.transformers.float16.convert_float_to_float16` (instance norm, layer norm and softmax kept in fp32, as in
  #12). Parity against PyTorch in onnxruntime 1.32 (CPU): maximum difference 6e-6 to 1e-4 (fp32), 2e-3 to 4e-3 (fp16).
- **Browser.** onnxruntime-web 1.29.0 (the demo's pinned version) served locally with cross-origin isolation; Playwright
  Chromium 131 (the build #4's benchmarks use) with the flags of #4's `scripts/bench_runtime.mjs`. Slurm jobs: 33364549
  (first round, L40S node3407: the original graphs failed on WebGPU; this job ran without the group's allocation guard,
  an oversight corrected in every later GPU job), 33369706 (RTX PRO 6000 node5103: every number in the table), 33368493
  and 33370308 (SwiftShader on CPU nodes: operator support, and #12's real checkpoint before and after the rewrite).
- **Training speed.** Job 33367498 (RTX PRO 6000 node5101), synthetic batches, no data loader.
- **Receptive field.** Analytic sum over C2's 3^3 convs and strides along the path through the bottleneck. A gradient-based
  measurement is uninformative here, because instance norm makes every output depend on the whole tile.

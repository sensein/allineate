# Scale-adaptive model (#13): design proposal

**Status: proposal for review by the model leads (needs-design).** No model code is part of it. Parameter, FLOP and
browser numbers come from throwaway probes with random weights (appendix). Everything said about labels is agreement
with rule-made weak labels, not accuracy: there are no human labels yet.

## In short

- **The question has narrowed.** #12's plain 3-D U-Net (C2), trained across levels 0-6 with no scale input, already
  agrees with the tissue rule at Dice 0.87-0.97 at every level. What it cannot do is see past its 16 x 128 x 128
  window, 0.3 x 0.5 mm at level 0, while cortex, white matter, sulci and the tissue edge are defined over 0.3-1 mm. #13
  should test whether **context** and **scale information** improve those classes and cross-level consistency, at an
  acceptable browser cost.
- **(a), built first:** C2 + FiLM on per-axis log2 voxel size + a small context U-Net on the same center at level L+2
  (4x the extent), added at the encoder stage whose grid equals L+2's. 5.9 M parameters, 42 GFLOPs per
  16 x 128 x 128 tile (C2: 5.5 M, 33).
- **(b), built second:** a hybrid hierarchical 3-D transformer: C2's convolutional stages at full and half resolution,
  three transformer stages (patch merging, spatial-reduction attention, Mix-FFN) at in-plane strides 4-16, C2's
  decoder. 5.6 M parameters, 34 GFLOPs. A pure SegFormer is ruled out: its quarter-resolution output is too coarse for
  nuclei 2-4 voxels across.
- **Browser, measured with onnxruntime-web 1.29.0** (the demo's version when the probe ran): its WebGPU provider
  rejected 3-D `ConvTranspose` and grouped 3-D `Conv`. An exact rewrite converts #12's trained weights with identical
  outputs, and #12's export has used it since #47. With it, a 16 x 256 x 256 tile took 228 ms (C2), 245 ms ((a)) and
  189 ms ((b)) on one RTX PRO 6000, about 8-10 s per full view; 1.0-1.4 s per tile on WASM. fp16 did not run (no
  `shader-f16`), so fp32 is the baseline. **onnxruntime-web 1.31.1**, which #58 pins for the viewer, runs 3-D
  `ConvTranspose` on WebGPU: #12's original graph runs there as fast as the rewrite (#58). Grouped 3-D `Conv` still
  fails in 1.31.1 (#64's `export.webgpu_support`), so (b)'s design is unchanged (section 6).
- **Decision rule, declared before training:** a candidate replaces C2 only if it beats C2 on the context classes at
  levels 0-2 by more than the seed spread on both held-out splits, regresses nothing else and passes the gates.
  Otherwise C2 stays and the negative result is written up.
- **Budget:** about 35 GPU-hours on ORCD, margin included.

## 1. The question

The pilot handled scale outside the model (level routing, `_xN` variants, display windows); C2 handles it by
randomization. #13 asks whether a model that is told the scale, sees more context, or both, does better than C2, at
what browser cost, and whether to keep one, both or neither:

- **Q1, scale information.** Does FiLM on the voxel size help beyond level randomization?
- **Q2, context.** Does seeing beyond the window help classes defined over more than the window, at fine levels?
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
| E6 | C2 agrees with the tissue rule at Dice 0.87-0.97 at every level with no trend (both held-out splits); the tissue fraction of the same region at adjacent levels differs by 0.03-0.14 (held-out subject) and 0.00-0.07 (slab); agreement under a global intensity scale is exact by instance norm, not learned (#12 card). | A strong control. The tissue rule (50 um smoothed Otsu) is local and cannot show the value of context: the comparison needs context-defined targets. |
| E7 | C2 finds fewer nuclei than the rule (0.4-0.9x its density); level 1 / level 0 density ratio 1.29 / 1.63 for the model and 2.18 / 8.82 for the rule (held-out subject / slab; 10 pairs; #12 card). | Compare models with each other on nuclei consistency, not with the rule. |
| E8 | SSL pretraining saved no labels; +0.01 to +0.03 tissue Dice at unlabeled coarse levels (#14). | Not in the main comparison; an option if (b) underfits. |
| E9 | C2's theoretical receptive field is about 155 voxels in-plane (section 5), and instance norm couples every output to the whole tile. | In a 128-voxel crop attention adds no information. Context means a wider window: (a) gets it from level L+2, (b) only from larger crops. |
| E10 | The pilot's hierarchical WGSL programs take about 4 s per 401 x 401 x 13 tile on an L40S; with WebGPU default limits (128 MiB bindings) the cell and vessel programs fail coverage (#4; STATUS.md). | Keep a tile's largest tensor under 128 MiB; test on default limits. |
| E11 | The bank's zoom stacks crop the same center at levels 0-6 (bank README). | (a)'s L+2 context comes from the bank without new streaming (L of 0-4). |

## 3. What every arm shares

So that the comparison isolates architecture and inputs:

- **Data.** Snapshot bank v1 train split (2940 views, 15 stains, uniform rows, so random levels 0-6), #12's augmentation
  (SynthSeg-style intensity, bias, resolution and simulated pyramid level) unchanged. Held-out subject and slab for
  evaluation only. There is no validation split: hold out one train acquisition per main stain (YO, NN, LEC) as `val`,
  used only to choose the training length, once, for every arm.
- **Crop.** 16 x 128 x 128 (the whole bank view) for every arm. #12 trained on 16 x 64 x 64; C2 re-run at the new crop
  (`C2-128`) is the control.
- **Normalization.** #12's per-acquisition normalization (tissue median and robust scale from levels 5-6). Optional
  second channel, tested in (b) as the issue's "rank-normalization input transform": a **per-acquisition rank**
  `u = F(log I)`, `F` the empirical CDF of the acquisition's tissue voxels at levels 5-6, stored as a 1-D lookup table
  next to the median and scale. Like the pilot's front end it is exactly invariant to any increasing intensity map of the
  whole acquisition; unlike it, it does not rank within the field of view, so the output does not depend on the tile.
- **Labels.** #12's rule targets (tissue; nuclei on YO and NN at 5.25 um voxels or finer; view-level stratum) plus
  #17's slab-context targets (tissue excluding sulci and holes, cortex against white matter, depth) when #17 provides
  them; fallback: the bank's `tissue_masks` computed per slab at level 5 and resampled to each view. All source
  `program`, weight 0.1; the label mix is recorded in every run.
- **Recipe and export.** #12's optimizer and schedule (AdamW 2e-3, cosine, bf16, batch 16) at 3000 steps and at a longer
  budget (proposed 15 000, checked on `val`), three seeds per arm. ONNX opset 18, fp32 (+ fp16 variant), no grouped 3-D
  `Conv` (section 6), #12's parity check.

## 4. Candidate (a): scale-conditioned multi-level U-Net

```
level L view (16x128x128) -> UNet3D encoder, FiLM(log2 voxel) at every stage ----------> decoder -> heads
                                  stage 2 (4x32x32, 64 ch) <- + 1x1x1 conv (zero init) <- center crop 4x32x32
level L+2 view (16x128x128, 4x extent) -> context U-Net, FiLM(log2 voxel + 2) -> 16 ch on the L+2 grid
```

- **Inputs.** The level-L view; per-axis log2 voxel size; the level-L+2 view with the same center and voxel shape (4x
  the extent: about 0.16 x 1.8 x 1.3 mm at 4x level 0); `present`, 0 when L+2 does not exist (L of 5-6) or has no
  chunks.
- **Networks.** Main: #12's `UNet3D` unchanged (width 16, 5 stages, strides [2,2,2], [2,2,2], [1,2,2], [1,2,2]) with
  its existing zero-initialized FiLM (`spacing_input`). Context: a 4-stage U-Net of width 8 (width 16 as a variant),
  strides [2,2,2], [1,2,2], [1,2,2], FiLM on its own voxel size, 16 output channels.
- **Fusion.** The central 4 x 32 x 32 context voxels are exactly the main window's footprint at L+2. They are added,
  through a zero-initialized 1x1x1 conv, to main encoder stage 2, which has the same grid. So (a) starts as C2 + FiLM,
  can warm-start from a C2 checkpoint, and `present = 0` is the "context off" ablation with the same weights.
- **Training.** Context dropout (`present = 0` with probability 0.2), so the model works when the level is missing.
- **Variants.** (a-thin): a 4-plane context (the main window's z extent), since from level 3 on a 16-plane window at
  L+2 reaches past the ~1 mm slab. (a3): levels L, L+1, L+2, only if (a) beats C2.
- **Interfaces.** The bank dataset returns the stack's L+2 view; #16's `EvalModel` (`fn(volume, voxel_um)`) needs it too
  (adapter change); the browser runtime fetches a second box per tile at L+2, mostly shared between neighboring tiles.
  The context network depends only on L+2 data, so it can later run once per view (two ONNX graphs).

## 5. Candidate (b): hierarchical 3-D transformer

**Why hybrid.** SegFormer embeds patches with stride 4 and predicts at a quarter of the input resolution; at levels 0-1
a nucleus (about 5 um radius) is 2-4 voxels across, so its output cannot outline nuclei. Swin-UNETR (about 62 M
parameters; 7^3 windows that do not fit a 16-plane z axis after two merges) is too large for the browser, and UNETR's
16^3 patches are coarser still. (b) keeps convolutions where voxels are many and attention where tokens are few.

| stage | operation | grid at 16 x 128 x 128 | channels | attention |
|---|---|---|---|---|
| 0 | ConvBlock (two 3^3 conv, instance norm, leaky ReLU) | 16 x 128 x 128 | 16 | - |
| 1 | ConvBlock, stride [2,2,2] | 8 x 64 x 64 | 32 | - |
| 2 | patch merging (3^3 conv, stride [2,2,2]), 2 blocks | 4 x 32 x 32 = 4096 tokens | 64 | 2 heads, keys reduced [1,4,4] to 256 |
| 3 | patch merging (stride [1,2,2]), 2 blocks | 4 x 16 x 16 = 1024 tokens | 128 | 4 heads, keys reduced [1,2,2] to 256 |
| 4 | patch merging (stride [1,2,2]), 2 blocks | 4 x 8 x 8 = 256 tokens | 256 | 8 heads, full |
| dec | #12's decoder (upsampling + ConvBlock with skips), same heads | | | |

- **Blocks.** Pre-norm, spatial-reduction attention, Mix-FFN (linear 4x, per-plane depthwise 3x3 conv, GELU, linear;
  per-plane because onnxruntime-web's WebGPU provider, 1.29.0 and 1.31.1 alike, has no grouped 3-D conv). No position
  embedding (the depthwise conv supplies position, as in SegFormer), so any tile size works. FiLM on voxel size after
  each stage, as in (a); optional rank channel.
- **Receptive field.** From stage 2 on, every token attends to the whole tile. But C2's theoretical receptive field is
  already about 155 voxels in-plane (sum over its 3^3 convs and strides through the bottleneck), more than the crop, and
  instance norm couples outputs to the whole tile. At 16 x 128 x 128, (b) tests the architecture only.
- **(b-wide), conditional.** 16 x 256 x 256 crops, which need a bank extension of the same centers (about 7 GB in
  float16, one Slurm array like #8's) or streamed boxes with targets computed on the fly. Only if (b) matches C2-128.
- **Tile dependence.** Global attention, like instance norm, makes outputs depend on the rest of the tile: fixed tile
  size in training and inference, and a tiling-consistency metric (section 8).

## 6. Cost: parameters, FLOPs, ONNX and the browser

FLOPs are 2 x the multiply-accumulates of conv and matmul layers, per tile, for the WebGPU-compatible graphs. Browser
times (all measured with onnxruntime-web 1.29.0, the demo's version at the time; see the 1.31.1 note below the operator
list): headless Chromium 131, hardware WebGPU on an NVIDIA RTX PRO 6000 Blackwell (ORCD)
and the WASM provider with 8 threads on the same machine; median of 6 runs after a warm-up, input upload and
readback of every output included. The first run of a session costs 100-600 ms more (shader compilation). No tiling
overlap, labeling or streaming.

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

**Operator support in onnxruntime-web 1.29.0** (what the probe found):

- **3-D `ConvTranspose` was not supported** by 1.29.0's WebGPU provider ("Only Conv2d or Conv1d are supported"); the
  session failed at run time rather than falling back to the CPU. Every U-Net in this repo upsamples with it, and #12's
  first export, `unet3d-a100pre/onnx/unet3d.onnx`, failed this way in hardware and software WebGPU. **Exact fix:** a
  1x1x1 conv to `cout x prod(stride)` channels, then a 3-D pixel shuffle (reshape, transpose, reshape). Applied to #12's
  checkpoint it reproduces #12's own ONNX outputs exactly (maximum difference 0.0 in onnxruntime at 16 x 128 x 128 and
  16 x 256 x 256), and the converted graph ran on WebGPU. #12's export has used it since #47
  (`hwseg.train.export.webgpu_graph`). A non-exact variant (1x1x1 conv + nearest resize) is about 10 % faster but
  would need retraining.
- **Grouped (depthwise) 3-D `Conv` is not supported**, hence (b)'s per-plane depthwise `Conv2d` (planes folded into the
  batch; attention mixes along z).
- **fp16 did not run**: no adapter tried (RTX PRO 6000, L40S, SwiftShader) exposes `shader-f16` in headless Chromium 131
  on Linux, and fp16 graphs stop at their first cast. fp16 is an option for devices that report it, not the baseline.
- Everything else (3-D `Conv`, `InstanceNormalization`, `LayerNormalization`, `MatMul`, `Softmax`, `Erf`, `Gemm`, 8-D
  `Reshape`/`Transpose`) ran on WebGPU, and every graph ran on WASM unchanged.
- **Time does not follow FLOPs.** At about C2's FLOPs, (b) is 7-17 % faster than C2 on WebGPU but 10-15 % slower on WASM.
  (a) with a width-8 context costs about as much as C2 at 16 x 128 x 128 and 7-8 % more at larger tiles; a width-16
  context nearly doubles the cost.

**onnxruntime-web 1.31.1** (pinned by #58 for the viewer) changes the first point. It runs 3-D `ConvTranspose` on
WebGPU: #12's original graph has all 121 nodes on the WebGPU provider and takes 86.6 ms per 16 x 128 x 128 tile on an
L40S, against 86.4 ms for the rewrite, whose outputs differ by at most 1.4e-6 (#58's docs/dev/ONNX-BROWSER.md).
The rewrite is now harmless but not required. Grouped 3-D `Conv` still fails at run time in 1.31.1 ("Conv3D does not
support grouped convolution"); #64's `export.webgpu_support` checks every exported graph against the operators verified
on 1.31.1. The table above was not re-measured on 1.31.1 (#58 timed only C2, on another GPU), so the comparison
between candidates is a 1.29.0 result until M5 measures it again.

**Memory.** C2's largest fp32 tensor (the last decoder concat, 32 channels at full resolution) is 128 MiB at
16 x 256 x 256, exactly the WebGPU default binding limit; (b)'s stage-2 attention scores are 2 MiB at 16 x 128 x 128,
128 MiB at 16 x 256 x 256 and 2 GiB at 16 x 512 x 512, so (b-wide) beyond 256 needs a stronger key reduction. The probe
could not test default limits: onnxruntime-web ignored the default-limits device it was given (16 x 384 x 384 tiles,
whose largest tensor is 302 MB, still ran). That check is for #15 on a real laptop GPU.

**Per view.** A 1600 x 900 pixel panel at one voxel per pixel, 9 output planes, 16 x 256 x 256 tiles with a 32-voxel
overlap is 8 x 5 = 40 tiles. On the RTX PRO 6000: about 9 s (C2), 10 s ((a), width 8; 17 s with width 16) and 8 s ((b)),
model only, against the registry's 60 s budget per view. WASM on 8 cores: 40 s, 55 s and 46 s, usable without a GPU but
close to the budget. Laptop GPUs will be several times slower than this server card (#15 measures them). The pilot's
`hier_vessels` took 15-26 s per view on an L40S, streaming included (#4).

## 7. Training plan

| arm | isolates | runs |
|---|---|---|
| C2-128 | control | 3 seeds x 2 lengths |
| C2 + FiLM | Q1: conditioning alone | 3 x 2 |
| (a) without FiLM | Q2: context alone | 3 x 2 |
| (a) | Q1 + Q2 (primary candidate) | 3 x 2 |
| (b) | Q3: architecture at the same input | 3 x 2 |
| (b) + rank channel | the pilot's invariance, per acquisition | 3 x 2 |
| conditional: (a3), (a-thin), (b-wide), (b) from #14's MAE body, (a) warm-started from C2 | only if the core result calls for them | 1-3 each |

- **Random level and scale.** Uniform rows of the stratified bank give random levels 0-6 at both native resolutions;
  #12's level augmentation adds 2^k block means, and FiLM receives the voxel size actually fed.
- **Labels.** No human labels exist; rule targets at weight 0.1. When human labels arrive (#21 drawing tools, the gold
  set of docs/labels/QA.md) they enter at weight 1.0 and win where present, never from the gold set itself.
- **Selection.** Fixed recipes; no tuning on held-out splits.

## 8. Evaluation plan and decision rule

As for C2: #12's `dense_eval` and #16's harness (`python -m hwseg.evaluate run`) on every view of both held-out splits,
per level band (fine 0-1, mid 2-3, coarse 4-6), as paired differences against C2-128 on the same views with 95 % CIs from
a bootstrap over acquisitions.

| family | metric | expectation |
|---|---|---|
| context classes | Dice and balanced accuracy against #17's slab-context targets (cortex / white matter, tissue excluding sulci, depth band) | (a) gains at fine levels |
| local classes | tissue Dice; nuclei Dice and instance F1 at levels 0-1, against #12's rules | no regression |
| scale | #16 family 1: class-fraction difference and IoU between adjacent levels; nuclei density ratio level 1 / level 0 | FiLM may help or hurt |
| contrast, empty views | #16 families 2 and 3 | no regression |
| donor gap | held-out subject minus held-out slab | smaller is better |
| tiling | the same region predicted with two tile offsets (overlap blending): Dice between them | watch (b), and instance norm everywhere |
| cost | ms per tile and per view (WebGPU, WASM), ONNX size, largest tensor against 128 MiB | section 6 |
| gates | registry gates through #16's `gate_content` | must pass |

**Decision rule.** "Beats" means a paired difference whose CI is above zero on both held-out splits and that exceeds
C2-128's spread over three seeds, and at least 0.03 in Dice or balanced accuracy.

- **(a)** if it beats C2-128 on the context classes at levels 0-2, regresses no other family beyond the seed spread,
  passes the gates and costs at most 2x C2 per view in the browser.
- **(b)** if it beats both C2-128 and (a) on the context or local classes, or matches (a) at a lower browser cost, with
  tiling consistency no worse than C2's.
- **Both** if they win on different tasks (say (a) on regions, (b) on nuclei) and each passes the gates.
- **Neither** if no arm beats C2-128: C2 stays, and the result is written up.
- **FiLM** stays only if (a) beats (a) without FiLM, or C2 + FiLM beats C2-128, or it improves scale consistency. The
  **rank channel** stays only if it improves contrast consistency without costing context or local agreement.
- Decisions on rule targets are provisional and are re-checked on the gold set once human labels exist.

**What this rule can and cannot carry.** The bootstrap resamples acquisitions inside one held-out donor and one
held-out slab: few independent units. And #17's targets are rules, so a win is agreement with the rules (consistency),
not accuracy. The lab's norms for a claim that one model is better are stricter: grouped (by donor or slab) or nested
cross-validation, prevalence and PR-AUC reported next to Dice and balanced accuracy, and at least 30 positives per
stratum. Proposed here: report prevalence and PR-AUC per stratum (level band and split; `hwseg.train.reeval`, as #12's
card does) and flag strata with fewer than 30 positive views. Grouped cross-validation over the training donors would
multiply the core budget by the number of folds (section 10); whether to pay for it or wait for more held-out donors
is open question 2. Until then the decision is a screening result, and the model card must say so.

## 9. Risks

- **Rule-label ceiling and circularity.** C2 agrees with the tissue rule at Dice 0.90 / 0.93 on the held-out subject /
  slab (mean of three seeds, #12 card), so real gains may be invisible; the region rules use per-slab Otsu thresholds,
  which per-acquisition normalization partly mirrors. Arms are still compared fairly, but nothing here is accuracy.
  Mitigation: context classes, level bands, gold-set check.
- **Dependency on #17.** If its slab-context targets are late, the `tissue_masks` fallback is coarser (100 um grid).
- **Browser operators.** Operator support changes between onnxruntime-web versions (1.29.0 rejected 3-D `ConvTranspose`,
  1.31.1 runs it; both reject grouped 3-D `Conv`). Mitigation: #64's `export.webgpu_support` in every export's sidecar,
  and a headless WebGPU run of every exported graph in #15's checks (#58).
- **Tile dependence and memory.** Instance norm and global attention depend on the tile, and 128 MiB bindings cap it.
- **Data size for a transformer.** 2940 training views (420 centers x 7 levels); (b) may under- or overfit. Mitigation:
  `val` curves, #14's pretrained body for (b)'s convolutional stages, stronger augmentation.
- **Missing context.** L+2 is absent for L of 5-6, sometimes chunkless, and past the slab in z from L of 3: context
  dropout, `present`, (a-thin).
- **FiLM against scale consistency.** Instance norm made C2's scale agreement partly structural; per-level FiLM codes can
  break it. The scale family measures this.

## 10. Compute budget on ORCD

| block | runs | per run | GPU-hours |
|---|---|---|---|
| core arms, 3000 steps | 6 arms x 3 seeds = 18 | about 13 min | 4 |
| core arms, 15 000 steps | 18 | about 45 min | 13.5 |
| conditional arms | about 10 | about 45 min | 7.5 |
| browser rounds (M5) | 3 | 30 min | 1.5 |
| margin for preemption and reruns (30 %) | | | 8 |
| **total** | | | **about 35** |

- **Basis.** GPU compute alone (batches of 16 at 16 x 128 x 128, bf16, forward, backward and AdamW; RTX PRO 6000, job
  33367498): C2 456 samples/s, C2 + FiLM 441, (a) 276 (context width 8) to 225 (width 16), (a-thin) 356, (a3) 151,
  (b) 269; peak memory 2.5-7.2 GB. The data loader will bind first: #12 reached 559 samples/s at 16 x 64 x 64 with 14
  workers, and a 16 x 128 x 128 sample has 4x the voxels to augment ((a) two views). The table assumes 100 samples/s
  for every arm plus about 5 minutes per run for start-up and in-job evaluation (#12's whole A100 run took 6 min 20 s),
  with rule targets computed once and cached for all arms (#12 spent 232 s per run on them).
- **Placement.** One GPU, 16 CPUs, 64 GB per run on `mit_preemptable` (checkpoints every 250 steps make runs
  preemption-safe). The probes ran on RTX PRO 6000 GPUs, which are fast enough for every arm.

## 11. Milestones

- [ ] **M0** Proposal reviewed; open questions answered.
- [ ] **M1 Plumbing**: bank dataset returns the L+2 view and `present`, with context dropout; per-acquisition rank
  table; #16 adapter for the context; tests. (The exact `ConvTranspose` rewrite is in #12's export since #47, and
  onnxruntime-web 1.31.1 does not need it.)
- [ ] **M2 Targets**: #17's slab-context targets (or the `tissue_masks` fallback) in the label mix, cached for all arms.
- [ ] **M3 Core U-Net arms** (C2-128, C2 + FiLM, (a) without FiLM, (a)), 3 seeds, 3000 steps: first report table.
- [ ] **M4 Transformer arms** ((b), (b) + rank) and the long budget for every arm: second report table.
- [ ] **M5 Browser**: export every arm; WebGPU and WASM time per tile and per view through #15's runtime path, with the
  onnxruntime-web version it pins (1.31.1 at this writing); default limits; tiling consistency.
- [ ] **M6 Decision**: apply section 8, run the gates, write the model card(s) and the side-by-side report against C2,
  register the chosen model(s) as experimental.
- [ ] **M7** Re-check the decision on the gold set when human labels exist.

## 12. Open questions for the model leads

1. Is agreement with #17's slab-context rules acceptable as the primary decision metric until the gold set exists, or
   should the decision wait for human labels?
2. Is 0.03 above the seed spread the right minimum difference? And should the decision use grouped or nested
   cross-validation over donors (the lab's norm, section 8) rather than a bootstrap within two held-out units?
3. Context: L+2 only (the survey's recommendation) or L+1 too? 16-plane or 4-plane context in z?
4. Crop: 16 x 128 x 128 for every arm (proposed; a fair window for (b)), or C2's 16 x 64 x 64?
5. Is (b-wide) worth a 16 x 256 x 256 bank extension (about 7 GB), or should larger crops be streamed?
6. Which browser devices must the chosen model support? That sets the tile size (128 MiB default limits) and whether
   fp16 can be assumed.
7. Rank normalization per acquisition (proposed, tile-independent) or per field of view as in the pilot?
8. Beyond voxel size, should conditioning see label-free statistics that differ between 4x and 15x data (per-view noise,
   acquisition robust scale)?

## Appendix: how the numbers were measured

- **Models.** Throwaway PyTorch definitions of C2 (#12's `UNet3D`, imported read-only), (a) and (b), random weights; not
  committed (kept on ORCD with the converted #12 graphs). The committed counterparts: #64's candidates
  (`hwseg.train.model`), whose export checks the graph against onnxruntime-web 1.31.1 (`export.webgpu_support`), and
  #58's WebGPU node placement and timing of #12's graph (`scripts/onnx_webgpu_placement.mjs`). Parameters
  by `numel`; FLOPs by `torch.utils.flop_counter` on meta tensors (norms and activations not counted).
- **ONNX.** `torch.onnx.export(..., opset_version=18, dynamo=True)` at static shapes; fp16 by
  `onnxruntime.transformers.float16.convert_float_to_float16` with instance norm, layer norm and softmax kept in fp32.
  Parity against PyTorch in onnxruntime 1.32 (CPU): at most 1.1e-4 (fp32) and 4.3e-3 (fp16).
- **Browser.** onnxruntime-web 1.29.0 served locally with cross-origin isolation; Playwright Chromium 131 (the build #4's
  benchmarks use) with the flags of #4's `scripts/bench_runtime.mjs` (#51). All timings come from one server GPU;
  laptop GPUs are #15's to measure. Slurm jobs: 33369706 (RTX PRO 6000,
  every number in the table); 33368493 and 33370308 (SwiftShader on CPU nodes: operator support, and #12's real
  checkpoint before and after the rewrite); 33364549 (first round, L40S: the original graphs failed on
  WebGPU).
- **Training speed.** Job 33367498 (RTX PRO 6000), synthetic batches, no data loader.
- **Receptive field.** Analytic sum over C2's 3^3 convs and strides along the path through the bottleneck. Gradients
  are uninformative here, because instance norm makes every output depend on the whole tile.

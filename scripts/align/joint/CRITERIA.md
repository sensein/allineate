Joint fit of all sections: criteria, written before any joint fit (22 December 2026)

Slabs: the 93 that pass in stack/verdict.json (the "stack"). Block normal m = median normal of the 104 fits.
Sheet of a slab: 0.953 mm thick around its fitted plane, over its photo tissue mask (the thickness used by the published stack); second version with the slab's own thickness times 0.953/1.01.
Before = data/transforms_all.json (affine parts). All numbers from the same code for before and after.

A. Overlap volume between neighbors with consecutive numbers (and, separately, between all pairs up to 3 apart): goal at least 80 % less; no pair with overlap deeper than 0.25 mm over more than 1 % of the shared area.
B. Gaps between consecutive numbers: volume of space above 0.953 mm; goal: not larger than before.
C. Spread of tilt: SD of the tilt difference between consecutive numbers, both directions; goal: at most half.
D. Shift test inside the slabs (r of zflow, same code, NN or the fitted stain): median |r| not lower by more than 0.02; at least 93 pass (r < -0.15 and 3 of 4 quadrants).
E. Held-out fifth: 19 of the 93, drawn with seed 239. Their own placement in the MRI is removed; the joint fit predicts it from neighbors (E1: with the face-to-face links; E2: without any data of the slab). Compared with the slab's own measured plane: RMS distance over its tissue, and height/tilt. Reference: straight interpolation of the old planes of the two nearest neighbors. Goal: better than the reference, median at most 0.35 mm.
   Settings of the fit are chosen on the other 74 only (cross-validation inside them).
F. Five checked sections (37, 60, 73, 99, 128): blind points, in-plane, affine only; goal: median not above the value before.
G. Agreement of the MRI pattern with photo (affine score): reported; mean loss at most 0.01.
A slab without its own usable data in the MRI is labeled "placed by neighbors".
Samples 155 to 157 and donor SChmi53 are not read.
Tue Dec 22 08:26:18 UTC 2026

Changes made after the review of #244, still before any joint fit was judged:
- The stack is now 92 slabs (81 is out: the slab is another section than its photo). Its photo still places section 81 and may be used as data for the plane of number 81, but the slab may not.
- 158 and 159 are taken in the order 159, 158 (faces and MRI agree). 165 and 166: decided by the data, see results.
- Held-out fifth: 18 of 92, seed 239, drawn after removing 81.
Tue Dec 22 10:19:39 UTC 2026
- Choice of settings (before opening the held-out slabs): the stiffest setting whose cross-validated error on the 74 training slabs is within one standard error (paired, against the best) of the best.

Changed after the review of #250, after the held-out slabs had been opened: slabs 150 and 151, and 165 and 166, show each other's section, so their own planes were given to the other number. Nothing else in the fit changed. 151, 165 and 166 are among the held-out slabs.

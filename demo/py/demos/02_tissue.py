# Tissue vs background: smooth, Otsu threshold. The smoothing is set in micrometres (a few screen pixels), so it suits any zoom.
# Only voxels with image data count: the strip padding and the area outside a stitched slab (no data, NaN in v.data) are neither
# smoothed in nor part of the histogram, and are labelled 0.
import numpy as np

v = await ng.read(depth=3)
if not v.valid[v.plane].any():                         # nothing but no data on this plane (outside the strips)
    print(v)
    print("no image data on this plane: nothing to do")
else:
    sig_um = max(3.0 * v.um_per_px, 2.0 * max(v.spacing_um))
    g = ng.util.gaussian(v.data, ng.util.sigma_vox(v, sig_um))
    t = ng.util.otsu(g[v.plane], mask=v.valid[v.plane])
    mask = (v.valid & (g > t)).astype(np.uint32)
    vp = v.valid[v.plane]
    print(v)
    print("smoothing %.0f um, threshold %.2f (log), no data %.1f%% of the plane, tissue fraction %.1f%% (of the voxels with data)"
          % (sig_um, t, 100 * (1 - vp.mean()), 100 * mask[v.plane][vp].mean()))
    await ng.segmentation(mask, view=v, name="tissue (Otsu)")

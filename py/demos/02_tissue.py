# Tissue vs background: smooth, Otsu threshold. The smoothing is set in micrometres (a few screen pixels), so it suits any zoom.
import numpy as np

v = await ng.read(depth=3)
sig_um = max(3.0 * v.um_per_px, 2.0 * max(v.spacing_um))
g = ng.util.gaussian(v.data, ng.util.sigma_vox(v, sig_um))
t = ng.util.otsu(g[v.plane])
mask = (g > t).astype(np.uint32)
print(v)
print("smoothing %.0f um, threshold %.2f (log), tissue fraction %.1f%%" % (sig_um, t, 100 * mask[v.plane].mean()))
await ng.segmentation(mask, view=v, name="tissue (Otsu)")

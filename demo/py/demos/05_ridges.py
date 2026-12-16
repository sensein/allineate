# Tube / ridge detector (in-plane Hessian, bright on dark): vessels when zoomed in, fibre bundles or sulcal lines when zoomed out.
import numpy as np

v = await ng.read(depth=3)
width_um = ng.util.feature_size_um(v, nominal=8.0)
sy, sx = (width_um / 2.0) / v.spacing_um[1], (width_um / 2.0) / v.spacing_um[2]
r = ng.util.ridge_inplane(v.data, (sy, sx))
t = np.percentile(r[v.plane], 90)
mask = (r > t).astype(np.uint32)
print(v)
print("tube width ~%.0f um, ridge threshold %.4f, marked %.1f%% of the plane" % (width_um, t, 100 * mask[v.plane].mean()))
await ng.segmentation(mask, view=v, name="ridges")

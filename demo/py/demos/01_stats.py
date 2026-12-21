# Intensity statistics of the view, a text histogram and a suggested display window (log scale). Writes nothing to the viewer.
import numpy as np

v = await ng.read(depth=1)
a = v.data[v.plane][v.valid[v.plane]]                  # the plane's voxels with image data (no-data voxels are NaN)
print(v)
if not a.size:
    print("no image data on this plane")
else:
    lo, med, hi = np.percentile(a, [1, 50, 99.5])
    print("percentiles (log): 1%% %.2f   50%% %.2f   99.5%% %.2f   -> suggested lo/hi window %.2f .. %.2f" % (lo, med, hi, lo, hi))
    h, e = np.histogram(a, bins=24)
    for c, x in zip(h, e):
        print("%5.2f | %s" % (x, "#" * int(60 * c / max(h.max(), 1))))

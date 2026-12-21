# Blob detection (difference of Gaussians) with the object size in micrometres: nuclei when zoomed in, larger structures when zoomed out.
import numpy as np

v = await ng.read(depth=5)
if not v.valid[v.plane].any():                         # nothing but no data on this plane (outside the strips)
    print(v)
    print("no image data on this plane: nothing to do")
else:
    size_um = ng.util.feature_size_um(v, nominal=10.0)
    s = ng.util.sigma_vox(v, size_um / 2.8)
    dog = ng.util.gaussian(v.data, s) - ng.util.gaussian(v.data, tuple(1.6 * x for x in s))
    k = 2.0 * np.nanstd(dog)                               # over voxels with data (NaN marks no data)
    pts = ng.util.peaks(dog, tuple(max(3, int(round(size_um / sp))) for sp in v.spacing_um), k)
    print(v)
    print("looking for objects of ~%.0f um: %d blobs above %.3f" % (size_um, len(pts), k))
    if len(pts):
        r = tuple(size_um / 2.0 / sp for sp in v.spacing_um)
        await ng.segmentation(ng.util.balls(v.data.shape, pts, r), view=v, name="blobs (DoG)")
        await ng.annotations(pts, view=v, radii_um=size_um / 2.0, name="blob centres")

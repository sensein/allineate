# Local-contrast segmentation: voxels brighter than their surroundings at a scale given in micrometres.
import numpy as np

v = await ng.read(depth=3)
if not v.valid[v.plane].any():                         # nothing but no data on this plane (outside the strips)
    print(v)
    print("no image data on this plane: nothing to do")
else:
    size_um = ng.util.feature_size_um(v, nominal=12.0)
    fg = ng.util.gaussian(v.data, ng.util.sigma_vox(v, size_um / 3.0))
    bg = ng.util.gaussian(v.data, ng.util.sigma_vox(v, size_um * 1.5))
    d = fg - bg
    vp = v.valid[v.plane]                                  # voxels with data; no data is NaN and labelled 0
    t = 0.5 * d[v.plane][vp].std()
    mask = (v.valid & (d > t)).astype(np.uint32)
    print(v)
    print("scale %.0f um, contrast threshold %.3f, foreground %.1f%%" % (size_um, t, 100 * mask[v.plane][vp].mean()))
    await ng.segmentation(mask, view=v, name="local contrast")

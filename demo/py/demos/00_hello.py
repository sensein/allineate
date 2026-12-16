# Hello: show what the view contains and mark its centre. Works on any image at any zoom.
import numpy as np

v = await ng.read(depth=3)
print(v)
print("intensity log(I+1): min %.2f  median %.2f  max %.2f" % (v.data.min(), np.median(v.data), v.data.max()))
zc, yc, xc = v.plane, v.data.shape[1] // 2, v.data.shape[2] // 2
await ng.annotations([[zc, yc, xc]], view=v, radii_um=max(20.0, 4 * v.um_per_px), name="view centre")
print("marked the centre of the view")

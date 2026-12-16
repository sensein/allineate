# Self-test: no image needed. Builds a tiny synthetic volume and checks the helpers; prints PASS or FAIL for each check.
import numpy as np

rng = np.random.default_rng(0)
z, y, x = np.mgrid[0:16, 0:64, 0:64]
vol = rng.normal(0, 0.05, (16, 64, 64)).astype(np.float32)
centres = [(8, 16, 16), (8, 40, 20), (8, 30, 48)]
for c in centres:
    vol += 2.0 * np.exp(-(((z - c[0]) / 2.5) ** 2 + ((y - c[1]) / 3.0) ** 2 + ((x - c[2]) / 3.0) ** 2) / 2).astype(np.float32)
checks = []
g = ng.util.gaussian(vol, (1.0, 2.0, 2.0)); checks.append(("gaussian keeps shape/float", g.shape == vol.shape and g.dtype == np.float32))
pts = ng.util.peaks(g, (5, 9, 9), 0.5); checks.append(("peaks finds the 3 blobs (found %d)" % len(pts), len(pts) == 3))
t = ng.util.otsu(vol); checks.append(("otsu between background and blobs (%.2f)" % t, 0.1 < t < 2.0))
lab = ng.util.balls(vol.shape, pts, (2, 3, 3)); checks.append(("balls labels 3 objects", int(lab.max()) == 3 and (lab > 0).sum() > 100))
r = ng.util.ridge_inplane(vol, (1.5, 1.5)); checks.append(("ridge filter runs (%.3f max)" % r.max(), r.shape == vol.shape and r.max() > 0))
for name, ok in checks:
    print(("PASS  " if ok else "FAIL  ") + name)
print("ALL PASS" if all(ok for _, ok in checks) else "SOME FAILED")

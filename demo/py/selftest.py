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
# no data (NaN, as ng.read() gives it outside the strips and in their padding): skipped, never smoothed in or counted
nd = np.full((4, 48, 64), 5.0, np.float32); nd[:, 12:36, 16:48] = 7.0; nd[:, :, 52:] = np.nan
gn = ng.util.gaussian(nd, (0, 3.0, 3.0)); ok_v = np.isfinite(gn[:, :, :52]).all() and np.isnan(gn[:, :, 52:]).all()
checks.append(("gaussian skips no-data voxels (edge value %.3f)" % gn[0, 2, 51], ok_v and abs(float(gn[0, 2, 51]) - 5.0) < 1e-3))
tn = ng.util.otsu(gn); checks.append(("otsu ignores no-data voxels (%.2f)" % tn, 5.0 < tn < 7.0))
mx = ng.util.maxfilter(nd, 5); checks.append(("maxfilter skips no-data voxels", np.isnan(mx[:, :, 52:]).all() and float(np.nanmax(mx)) == 7.0))
big = np.concatenate([np.full(150000, 2.0), np.full(250000, 5.0)]).astype(np.float32) + rng.normal(0, 0.6, 400000).astype(np.float32)
tb = ng.util.otsu(big); checks.append(("otsu on 400k voxels, no integer overflow (%.2f)" % tb, 3.0 < tb < 4.0))
for name, ok in checks:
    print(("PASS  " if ok else "FAIL  ") + name)
print("ALL PASS" if all(ok for _, ok in checks) else "SOME FAILED")

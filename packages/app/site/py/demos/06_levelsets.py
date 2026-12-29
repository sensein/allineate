# Tissue, inner region and depth from level sets (issue #188 pipeline, docs/models/LEVELSET-PIPELINE.md): normalization (tile
# steps, slow bias field, edge falloff, robust z-score), features at scales in micrometres, then multiphase Chan-Vese for the
# tissue and for an inner region nested in it. Built for views of several mm (it was tested at bank levels 5-6); NumPy and
# SciPy only (packages/app/site/py/levelsets_lite.py, a port of src/allineate/levelsets kept equal to it by tests/test_levelsets_lite.py).
import numpy as np
import levelsets_lite as ls

FEATURES = "intensity"        # "intensity": the 150 um-smoothed intensity (the #188 default); "stack": intensity, local variance,
                              # structure-tensor coherence and, where nuclei are resolvable, nuclear density. The default is open.
STAIN = "auto"                # "auto": the stain of the image read; or YO, NN, LEC (white matter dimmer), MBP, SMI312 (brighter)
MAX_PX = 384                  # the pipeline runs on at most this many voxels per in-plane axis (block means of a larger view)
ITERS_TISSUE, ITERS_INNER = 60, 300   # evolution caps (the package defaults; both stop early when the phases settle)

v = await ng.read(depth=3)
print(v)
if STAIN == "auto":                                   # the stain of the image read (the site's asset list, kept with the layer)
    STAIN, how = (v.stain, "of the image read") if v.stain else ("unknown", "not found: set STAIN")
else:
    how = "set in the code"
if STAIN in ls.WM_DIMMER_STAINS + ls.WM_BRIGHTER_STAINS:
    print("stain %s (%s): white matter would be %s than the rest of the tissue" % (STAIN, how, "dimmer" if STAIN in ls.WM_DIMMER_STAINS else "brighter"))
else:
    print("stain %s (%s): no naming rule, inner region left unnamed" % (STAIN, how))
if not v.valid[v.plane].any():                         # nothing but no data on this plane (outside the strips)
    print("no image data on this plane: nothing to do")
else:
    ext = (v.data.shape[1] * v.spacing_um[1] / 1000.0, v.data.shape[2] * v.spacing_um[2] / 1000.0)
    r = ls.run(v.data, v.spacing_um, valid=v.valid, stain=STAIN, features=FEATURES, max_px=MAX_PX,
               iters_tissue=ITERS_TISSUE, iters_wm=ITERS_INNER)
    rec = r["record"]
    ws, wsp = rec["work_shape"], rec["work_spacing_um"]
    print("view %.2f x %.2f mm; features %s -> %s" % (ext[0], ext[1], FEATURES, ", ".join(rec["stack"]) or "-"))
    print(("downsampled %dx in-plane (block means of the voxels with data) to " % rec["factor"] if rec["factor"] > 1 else "ran at ")
          + "%d x %d x %d voxels of %.0f x %.0f x %.0f um" % (ws[0], ws[1], ws[2], wsp[0], wsp[1], wsp[2])
          + (" (the result of an earlier identical run, reused)" if rec.get("cached") else ""))
    it = rec["iterations"]
    print("iterations: tissue %s, inner %s (caps %d, %d); tile steps removed: %d; edge falloff measured over %s um; %s"
          % ((it["tissue"] or {}).get("iterations", "-"), (it["inner"] or {}).get("iterations", "-"), ITERS_TISSUE, ITERS_INNER,
             len(rec["steps"]), "%.0f" % rec["edge"]["edge_um"] if rec.get("edge") else "-",
             ", ".join("%s %.1f s" % kv for kv in rec["seconds"].items())))
    if max(ext) < 3.0:
        print("note: this view is under 3 mm across; the pipeline's scales (300 um edge band, 1.5 mm initial depth) were set "
              "for views of several mm (bank levels 5-6), so zoom out for tissue and white-matter boundaries")
    reg = r["regions"]
    vp = v.valid[v.plane]
    if not (reg > 0).any():
        print("no tissue found (%s): nothing written; zoom out (tissue components under 0.2 mm^2 are dropped)" % (rec.get("reason") or "-"))
    else:
        frac = lambda k: 100.0 * float((reg[v.plane][vp] == k).mean())
        wm = r["white_matter"] == "white_matter"
        inner = "white matter (stain rule)" if wm else "inner region (unnamed)"
        print("labels: 1 edge band (no class decision) %.1f%%, 2 outer tissue %.1f%%, 3 %s %.1f%% of the plane's voxels with data"
              % (frac(1), frac(2), inner, frac(3)))
        nm = rec.get("naming") or {}
        if nm.get("effect") is not None:
            print("stain rule (%s, %s): inner - outer = %.2f robust SD -> %s" % (nm["rule"], nm["stain"], nm["effect"],
                  "named white matter" if wm else "not named"))
        elif rec.get("reason"):
            print("no inner region: %s" % rec["reason"])
        if wm:
            print("WARNING: the white-matter name is unvalidated: the stain rule is partly circular (it tests the intensity "
                  "that drove the split) and has documented false positives (YO view c, the MBP/SMI312 cross-check slab)")
        await ng.segmentation(reg, view=v, name="level sets: tissue, edge band, " + ("white matter?" if wm else "inner region"))
        dep = r["depth"]
        if (dep > 0).any():
            print("depth bands: every %.0f um from the tissue edge (band 1 = the edge band), %d bands, the last open-ended"
                  % (rec["depth_step_um"], int(dep.max())))
            await ng.segmentation(dep, view=v, name="level sets: depth bands (%.0f um)" % rec["depth_step_um"])
        else:
            print("no depth bands: no tissue edge in the view (depth is measured from a real tissue edge, not the view's border)")
    print("limits: accuracy was measured on synthetic phantoms only; white-matter naming is an unvalidated rule; the edge band "
          "(%.0f um) gets no class decision and white matter shallower than it is never found" % (rec.get("band_um") or 300.0))

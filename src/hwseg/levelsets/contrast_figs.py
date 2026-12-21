"""Figures for docs/models/CONTRAST.md (issue #180): the YO A/B regions without saturation, viewer-sweep montages,
and multi-structure level sets across display settings. Small PNGs (72-90 dpi)."""
from __future__ import annotations

import json
import os

import numpy as np

from . import contrast as C

# the YO views of LEVELSETS.md ("YO band: what to look at"): A (bright core) and B (dim strip under the surface), as
# (row, col) = (y, x) voxels of the box at plane 8, the points the arrows of the #156 figures point at
YO_AB = {
    "0032-sulci-0-L6": dict(fig="a", A=(75, 45), B=(25, 113)),
    "0032-cortex-0-L6": dict(fig="b", A=(44, 42), B=(50, 92)),
    "0032-cortex-0-L5": dict(fig="c", A=(60, 30), B=(90, 76)),
}
PLANE = 8


def _plt():
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    return plt


def linear_auto(l, low=1.0, high=99.0, mask=None):
    """Neuroglancer's invlerp auto range on linear counts (``I = exp(l) - 1``): gray = (I - p_low) / (p_high - p_low)
    over the view's voxels with data (Neuroglancer computes it over the data drawn on screen)."""
    i = np.expm1(np.asarray(l, np.float64))
    m = C.valid_mask(l) if mask is None else mask
    a, b = np.percentile(i[m], [low, high])
    return np.clip((i - a) / max(b - a, 1e-6), 0, 1), (float(a), float(b))


def profile(img, a, b, extend=0.35, n=160):
    """Values of ``img`` along the segment from point a to point b (row, col), extended past b by ``extend`` of
    its length (bilinear). Returns (t in [0, 1 + extend], values, rows, cols)."""
    from scipy.ndimage import map_coordinates
    a, b = np.asarray(a, float), np.asarray(b, float)
    t = np.linspace(0, 1 + extend, n)
    pts = a[:, None] + (b - a)[:, None] * t
    pts[0] = np.clip(pts[0], 0, img.shape[0] - 1)
    pts[1] = np.clip(pts[1], 0, img.shape[1] - 1)
    return t, map_coordinates(np.asarray(img, np.float64), pts, order=1), pts[0], pts[1]


def yo_ab_figure(v, sp, vid, out, phis=None, rec=None):
    """One YO view: four unsaturated renderings with A and B marked, the in-tissue class boundaries of three
    settings, and the log-count profile from A through B to the outside."""
    plt = _plt()
    ab = YO_AB[vid]
    img = v[PLANE]
    win = C.windows(v)
    lin, rng = linear_auto(v)
    panels = [
        ("viewer default\n(log 4-9, gamma 1)", C.display(img, 4, 9)),
        (f"Neuroglancer auto 1-99%\n(linear, {rng[0]:.0f}-{rng[1]:.0f} counts)", lin[PLANE]),
        ("tissue window 'upper'\n(log p50-p99.9), gamma 2.15", C.display(img, *win["upper"], 2.15)),
        ("CLAHE (2 mm tiles)\non log p1-p99.5", C.clahe(C.display(v, *win["p1-99.5"]), sp)[PLANE]),
    ]
    ny, nx = img.shape
    ext = [0, nx * sp[2] / 1e3, ny * sp[1] / 1e3, 0]

    def mm(rc):
        return ((rc[1] + 0.5) * sp[2] / 1e3, (rc[0] + 0.5) * sp[1] / 1e3)
    fig = plt.figure(figsize=(10.0, 8.6), dpi=72)
    gs = fig.add_gridspec(2, 4, height_ratios=[1.25, 1])
    for j, (title, im) in enumerate(panels):
        ax = fig.add_subplot(gs[0, j])
        ax.imshow(im, cmap="gray", vmin=0, vmax=1, extent=ext, interpolation="nearest")
        for key, col in (("A", "#ff2bd6"), ("B", "#00e5ff")):
            x, y = mm(ab[key])
            ax.plot([x], [y], marker="o", ms=9, mfc="none", mec=col, mew=2)
            ax.text(x + 0.6, y - 0.6, key, color=col, fontsize=11, weight="bold")
        xa, ya = mm(ab["A"])
        xb, yb = mm(ab["B"])
        ax.plot([xa, xa + 1.35 * (xb - xa)], [ya, ya + 1.35 * (yb - ya)], color="y", lw=0.8, ls="--")
        ax.set_title(title, fontsize=7)
        ax.tick_params(labelsize=6)
        if j == 0:
            ax.set_ylabel("y (mm, box frame)", fontsize=7)
    # boundaries of three settings
    ax = fig.add_subplot(gs[1, 0])
    ax.imshow(C.display(img, *win["upper"], 2.15), cmap="gray", vmin=0, vmax=1, extent=ext, interpolation="nearest")
    X = np.linspace(ext[0], ext[1], nx + 1)[:-1] + sp[2] / 2e3
    Y = np.linspace(0, ext[2], ny + 1)[:-1] + sp[1] / 2e3
    cols = {"p1-99.5/g1": "#ffb000", "upper/g1": "#ff2bd6", "p1-99.5/g2.2": "#00e5ff"}
    if phis:
        for name, c in cols.items():
            for j, ph in enumerate(phis.get(name, [])[1:]):
                p = ph[PLANE]
                if p.min() < 0 < p.max():
                    ax.contour(X, Y, p, [0], colors=c, linewidths=0.9 if j == 0 else 0.6,
                               linestyles="solid" if j == 0 else "dashed")
    ax.set_title("in-tissue level sets, boundary 1 solid, 2 dashed\norange: p1-99.5 g1, magenta: upper g1,\ncyan: p1-99.5 g2.2",
                 fontsize=7)
    ax.tick_params(labelsize=6)
    # profile in log counts
    ax = fig.add_subplot(gs[1, 1:])
    t, val, rr, cc = profile(img, ab["A"], ab["B"])
    dist = t * np.hypot((ab["B"][0] - ab["A"][0]) * sp[1], (ab["B"][1] - ab["A"][1]) * sp[2]) / 1e3
    ax.plot(dist, val, color="k", lw=1.2, label="log counts, plane 8")
    vz = v[max(0, PLANE - 2):PLANE + 3].mean(0)
    ax.plot(dist, profile(vz, ab["A"], ab["B"])[1], color="0.5", lw=0.8, label="mean of planes 6-10")
    dB = np.hypot((ab["B"][0] - ab["A"][0]) * sp[1], (ab["B"][1] - ab["A"][1]) * sp[2]) / 1e3
    ax.axvline(0, color="#ff2bd6", lw=1)
    ax.axvline(dB, color="#00e5ff", lw=1)
    ax.text(0, ax.get_ylim()[1], " A", color="#ff2bd6", va="top", fontsize=9, weight="bold")
    ax.text(dB, ax.get_ylim()[1], " B", color="#00e5ff", va="top", fontsize=9, weight="bold")
    if rec is not None:
        for name, c in cols.items():
            r = rec["channels"].get(name)
            if r and name.startswith("p1-99.5"):
                lo, hi = r["settings"]["lo"], r["settings"]["hi"]
                g = r["settings"]["gamma"]
                for th in r["thresholds"][1:]:          # display thresholds -> log counts
                    ax.axhline(lo + (hi - lo) * th ** (1.0 / g), color=c, lw=0.6, ls=":")
    ax.set_xlabel("distance from A along A->B, extended past B (mm); dotted: in-tissue class thresholds (log)", fontsize=7)
    ax.set_ylabel("log(counts + 1)", fontsize=7)
    ax.tick_params(labelsize=6)
    ax.legend(fontsize=6, frameon=False, loc="lower left")
    fig.suptitle(f"{vid} (YO, figure {ab['fig']} of LEVELSETS.md), plane {PLANE} of 16, no saturation", fontsize=9)
    fig.tight_layout()
    path = os.path.join(out, f"yo-ab-{ab['fig']}-{vid}.png")
    fig.savefig(path)
    plt.close(fig)
    return path, dict(view_id=vid, linear_auto_counts=rng, profile_log=[float(x) for x in val[::8]])


def bank_grid_figure(v, sp, vid, out, stain, level):
    """Rows: windows; columns: gamma; exact viewer renderings of plane 8 from the bank view (log counts)."""
    plt = _plt()
    win = C.windows(v)
    gs = (0.3, 0.65, 1.0, 1.47, 2.15, 3.0)
    rows = ("p1-99.5", "upper", "lower")
    asp = sp[1] / sp[2]
    fig, axs = plt.subplots(len(rows) + 1, len(gs), figsize=(1.5 * len(gs), 1.5 * asp * (len(rows) + 1)), dpi=72)
    for i, w in enumerate(rows):
        for j, g in enumerate(gs):
            axs[i, j].imshow(C.display(v[PLANE], *win[w], g), cmap="gray", vmin=0, vmax=1, aspect=asp,
                             interpolation="nearest")
            axs[i, j].set_title(f"{w} g{g:g}", fontsize=6)
    extra = [("default 4-9", C.display(v[PLANE], 4, 9)), ("NG auto 1-99", linear_auto(v)[0][PLANE]),
             ("p5-95 g1", C.display(v[PLANE], *win["p5-95"])),
             ("local z 300um", C.unit_from_z(C.local_contrast(v, sp, 300))[PLANE]),
             ("local z 1mm", C.unit_from_z(C.local_contrast(v, sp, 1000))[PLANE])]
    try:
        extra.append(("CLAHE 2mm", C.clahe(C.display(v, *win["p1-99.5"]), sp)[PLANE]))
    except ImportError:
        pass
    for j in range(len(gs)):
        ax = axs[-1, j]
        if j < len(extra):
            ax.imshow(extra[j][1], cmap="gray", vmin=0, vmax=1, aspect=asp, interpolation="nearest")
            ax.set_title(extra[j][0], fontsize=6)
    for ax in axs.ravel():
        ax.set_xticks([])
        ax.set_yticks([])
        ax.set_frame_on(False)
    fig.suptitle(f"{vid}: {stain}, level {level}, plane {PLANE}", fontsize=8)
    fig.tight_layout()
    path = os.path.join(out, f"grid-{vid}.png")
    fig.savefig(path)
    plt.close(fig)
    return path


def sweep_montage(sweep_dir, vid, out, names, labels, width=220):
    """A row of viewer screenshots (contrast_sweep.mjs output) for one view, each cropped to its central square
    and scaled to ``width`` pixels."""
    from PIL import Image, ImageDraw
    tiles = []
    for n, lab in zip(names, labels):
        p = os.path.join(sweep_dir, vid, n + ".png")
        if not os.path.exists(p):
            continue
        im = Image.open(p).convert("L")
        s = min(im.size)
        x0, y0 = (im.width - s) // 2, (im.height - s) // 2
        im = im.crop((x0, y0, x0 + s, y0 + s)).resize((width, width), Image.LANCZOS)
        d = ImageDraw.Draw(im)
        d.rectangle((0, 0, width, 13), fill=0)
        d.text((3, 1), lab, fill=255)
        tiles.append(im)
    if not tiles:
        return None
    m = Image.new("L", (width * len(tiles) + 2 * (len(tiles) - 1), width), 255)
    for i, t in enumerate(tiles):
        m.paste(t, (i * (width + 2), 0))
    path = os.path.join(out, f"viewer-{vid}.png")
    m.save(path, optimize=True)
    return path


def load_phis(npz, vid):
    z = np.load(npz)
    out = {}
    for k in z.files:
        v_, name, j = k.split("|")
        if v_ == vid:
            out.setdefault(name, {})[int(j)] = z[k]
    return {n: [d[j] for j in sorted(d)] for n, d in out.items()}


def make_all(manifest, bank, stability_dir, sweep_dir, out, assets_path=None):
    os.makedirs(out, exist_ok=True)
    man = C.read_manifest(manifest)
    with open(os.path.join(stability_dir, "contrast_stability.json")) as f:
        rep = json.load(f)
    npz = os.path.join(stability_dir, "levelsets.npz")
    made, extra = [], {}
    for vid in YO_AB:
        r = man[vid]
        v = C.bank_view(bank, r)
        sp = C.view_spacing(r)
        p, info = yo_ab_figure(v, sp, vid, out, load_phis(npz, vid), rep["views"].get(vid))
        made.append(p)
        extra[vid] = info
        if assets_path:
            with open(assets_path) as f:
                assets = json.load(f)
            p, zi = yo_zoom_figure(r, assets, vid, out)
            made.append(p)
            extra[vid]["zoom"] = zi
        if sweep_dir and os.path.isdir(sweep_dir):
            p = viewer_ab_figure(sweep_dir, r, vid, out)
            if p:
                made.append(p)
    for vid in ("0032-cortex-0-L6", "0032-cortex-0-L3", "0031-white_matter-0-L5", "0030-vessels-0-L4"):
        r = man[vid]
        made.append(bank_grid_figure(C.bank_view(bank, r), C.view_spacing(r), vid, out, r["stain"], int(r["level"])))
    if sweep_dir and os.path.isdir(sweep_dir):
        names = ["app-default", "ng-auto-1-99", "app-p1-99.5-g1", "app-p1-99.5-g0.44", "app-p1-99.5-g2.15",
                 "app-upper-g1", "app-upper-g2.15", "app-lower-g1"]
        labels = ["app default", "NG auto 1-99%", "p1-99.5 g1", "p1-99.5 g0.44", "p1-99.5 g2.15", "upper g1",
                  "upper g2.15", "lower g1"]
        for vid in C.SWEEP_VIEWS:
            p = sweep_montage(sweep_dir, vid, out, names, labels)
            if p:
                made.append(p)
    with open(os.path.join(out, "figures.json"), "w") as f:
        json.dump(dict(figures=[os.path.basename(p) for p in made], yo=extra), f, indent=1)
    return made


def fetch_zoom(row, assets, rc, level, half_mm=2.0, planes=3):
    """A crop of the view's slab at a finer ``level`` (log counts, strips stitched and equalized like the bank,
    ``data.StreamedSlab``), centred on box voxel ``rc`` (row, col) of plane 8, ``half_mm`` each way in y and x,
    ``planes`` planes around the box's plane 8. Returns (array, spacing_um, (y0, x0) of the crop in um)."""
    from ..data import StreamedSlab
    slab = StreamedSlab(C.slab_strips(row, assets), equalize=True)
    sp_v = C.view_spacing(row)
    org = np.array([float(row[f"origin_{a}_um"]) for a in "zyx"])
    c = org + (np.array([PLANE, rc[0], rc[1]]) + 0.5) * sp_v
    L = slab.levels[level]
    sp, tr = np.asarray(L.spacing_um), np.asarray(L.tr)
    ci = (c - tr) / sp - 0.5
    h = [planes // 2, int(round(half_mm * 1e3 / sp[1])), int(round(half_mm * 1e3 / sp[2]))]
    box = [(max(0, int(round(ci[a])) - h[a]), min(L.shape[a], int(round(ci[a])) + h[a] + 1)) for a in range(3)]
    v = slab.crop(level, *box)
    corner = tr + (np.array([b[0] for b in box]) + 0.5) * sp
    return v, sp, corner, c


def yo_zoom_figure(row, assets, vid, out, levels=(3, 4), half_mm=None):
    """Across B at finer levels: renderings (log p1-p99.5 g1, 'upper' g2.15, local z 100 um) of a crop centred on B
    and the log-count profile along A->B (through B to the outside), per level."""
    plt = _plt()
    ab = YO_AB[vid]
    sp_v = C.view_spacing(row)
    org = np.array([float(row[f"origin_{a}_um"]) for a in "zyx"])
    A_um = org[1:] + (np.array(ab["A"]) + 0.5) * sp_v[1:]
    B_um = org[1:] + (np.array(ab["B"]) + 0.5) * sp_v[1:]
    dAB = float(np.linalg.norm(B_um - A_um)) / 1e3                   # mm
    u = (B_um - A_um) / np.linalg.norm(B_um - A_um)
    half_mm = half_mm or 0.5 * dAB + 1.0
    mid = tuple((np.array(ab["A"]) + np.array(ab["B"])) / 2.0)
    fig, axs = plt.subplots(len(levels), 4, figsize=(12.0, 3.2 * len(levels)), dpi=72,
                            gridspec_kw=dict(width_ratios=[1, 1, 1, 1.6]))
    info = {}
    for i, lev in enumerate(levels):
        v, sp, corner, c = fetch_zoom(row, assets, mid, lev, half_mm)
        img = v[v.shape[0] // 2]
        win = C.windows(v)
        ext = [0, img.shape[1] * sp[2] / 1e3, img.shape[0] * sp[1] / 1e3, 0]
        bpx = ((B_um - corner[1:]) / sp[1:])                          # B in crop voxels (row, col)
        rend = [("log p1-p99.5, gamma 1", C.display(img, *win["p1-99.5"])),
                ("'upper' (p50-p99.9), gamma 2.15", C.display(img, *win["upper"], 2.15)),
                ("local z-score, 100 um", C.unit_from_z(C.local_contrast(v, sp, 100.0))[v.shape[0] // 2])]
        for j, (t, im) in enumerate(rend):
            ax = axs[i, j]
            ax.imshow(im, cmap="gray", vmin=0, vmax=1, extent=ext, interpolation="nearest")
            bx, by = (bpx[1] + 0.5) * sp[2] / 1e3, (bpx[0] + 0.5) * sp[1] / 1e3
            ax.plot([bx], [by], marker="o", ms=10, mfc="none", mec="#00e5ff", mew=1.5)
            ax.plot([bx - dAB * u[1]], [by - dAB * u[0]], marker="o", ms=10, mfc="none", mec="#ff2bd6", mew=1.5)
            ax.annotate("", xy=(bx + 0.8 * u[1], by + 0.8 * u[0]), xytext=(bx - dAB * u[1], by - dAB * u[0]),
                        arrowprops=dict(arrowstyle="-|>", color="y", lw=0.8))
            ax.set_title(f"level {lev} ({sp[2]:.0f} x {sp[1]:.0f} um): {t}", fontsize=7)
            ax.tick_params(labelsize=6)
        # profile along A->B through B, from A to 0.8 mm outside B
        from scipy.ndimage import map_coordinates
        s = np.linspace(-dAB - 0.3, 0.8, 600)
        pts_um = B_um[:, None] + u[:, None] * s * 1e3
        rc = (pts_um - corner[1:, None]) / sp[1:, None]
        prof = map_coordinates(img.astype(np.float64), rc, order=1, mode="nearest")
        pm = map_coordinates(v.mean(0).astype(np.float64), rc, order=1, mode="nearest")
        ax = axs[i, 3]
        ax.plot(s, prof, "k", lw=1, label=f"level {lev}, middle plane")
        ax.plot(s, pm, color="0.55", lw=0.8, label=f"mean of {v.shape[0]} planes")
        ax.axvline(0, color="#00e5ff", lw=1)
        ax.text(0, ax.get_ylim()[1], " B", color="#00e5ff", va="top", weight="bold")
        ax.axvline(-dAB, color="#ff2bd6", lw=1)
        ax.text(-dAB, ax.get_ylim()[1], " A", color="#ff2bd6", va="top", weight="bold")
        ax.set_xlabel("distance along A->B from B (mm; negative = toward A)", fontsize=7)
        ax.set_ylabel("log(counts + 1)", fontsize=7)
        ax.tick_params(labelsize=6)
        ax.legend(fontsize=6, frameon=False, loc="lower left")
        inside = prof > 0.5 * (np.percentile(prof, 90) + np.percentile(prof, 5))
        edge = float(s[np.nonzero(inside)[0].max()]) if inside.any() else float("nan")
        info[lev] = dict(spacing_um=[float(x) for x in sp], A_to_B_mm=dAB, tissue_edge_from_B_mm=edge,
                         profile_mm=[float(x) for x in s[::25]], profile_log=[float(x) for x in prof[::25]])
    fig.suptitle(f"{vid}: across B at finer levels (same plane, strips stitched and equalized as in the bank)",
                 fontsize=9)
    fig.tight_layout()
    path = os.path.join(out, f"yo-zoom-{ab['fig']}-{vid}.png")
    fig.savefig(path)
    plt.close(fig)
    return path, info


def viewer_ab_figure(sweep_dir, row, vid, out, zoom=2.0,
                     shots=(("app-p1-99.5-g1", "app shader, log p1-p99.5, gamma 1"),
                            ("ng-auto-1-99", "Neuroglancer auto 1-99% (linear)"),
                            ("app-upper-g2.15", "app shader, log p50-p99.9, gamma 2.15"),
                            ("app-lower-g1", "app shader, log p0.5-p60, gamma 1"))):
    """Viewer screenshots (contrast_sweep.mjs, stitched slab) of one YO view, cropped to the bank box, with A and B
    marked. The sweep centres the panel on the box centre at ``zoom`` screen pixels per voxel of the level in x
    (y scaled by the voxel aspect)."""
    from PIL import Image, ImageDraw
    ab = YO_AB[vid]
    sp = C.view_spacing(row)
    sh = [int(s) for s in row["shape"].split("x")]
    sy = zoom * sp[1] / sp[2]
    tiles = []
    for name, label in shots:
        p = os.path.join(sweep_dir, vid, name + ".png")
        if not os.path.exists(p):
            continue
        im = Image.open(p).convert("RGB")
        cx, cy = im.width / 2.0, im.height / 2.0

        def px(rc, cx=cx, cy=cy):
            return cx + (rc[1] + 0.5 - sh[2] / 2) * zoom, cy + (rc[0] + 0.5 - sh[1] / 2) * sy
        x0, y0 = px((-0.5, -0.5))
        x1, y1 = px((sh[1] - 0.5, sh[2] - 0.5))
        box = tuple(int(round(v)) for v in (max(0, x0), max(0, y0), min(im.width, x1), min(im.height, y1)))
        d = ImageDraw.Draw(im)
        for key, col in (("A", (255, 43, 214)), ("B", (0, 229, 255))):
            x, y = px(ab[key])
            d.ellipse((x - 7, y - 7, x + 7, y + 7), outline=col, width=2)
            d.text((x + 9, y - 14), key, fill=col)
        im = im.crop(box)
        d = ImageDraw.Draw(im)
        d.rectangle((0, 0, im.width, 12), fill=(0, 0, 0))
        d.text((3, 0), label, fill=(255, 255, 255))
        tiles.append(im)
    if not tiles:
        return None
    w = sum(t.width for t in tiles) + 3 * (len(tiles) - 1)
    m = Image.new("RGB", (w, max(t.height for t in tiles)), (255, 255, 255))
    x = 0
    for t in tiles:
        m.paste(t, (x, 0))
        x += t.width + 3
    path = os.path.join(out, f"yo-viewer-{ab['fig']}-{vid}.png")
    m.save(path, optimize=True)
    return path

"""A smooth bend of the MRI onto each slab, on top of its affine place, with FireANTs (Apache 2.0). Used by labels.py, step `bends`.

Three steps: (1) a small tilt and depth of the plane, at most a few degrees and millimeters, with an affine change inside it; (2) a coarse bend that compares
only tissue present in both images; (3) a finer bend on top, with the map of missing tissue made again after (2), so that a lobe that moved is not taken for
missing. The bend itself lies in the plane, the same at all depths; only the tilt and depth of (1) move through it.
Tissue that is missing on one side is found first (`missing_map`), from the affine place and the images alone. It is left out of the measure of likeness on
both sides, with a margin. Inside it the bend only follows its surroundings. The label files are never read here."""
import logging
import sys
import time
from importlib import metadata
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi

sys.path.insert(0, str(Path(__file__).resolve().parent))
import even  # noqa: E402
import labels as A  # noqa: E402

PX = A.PX / 1000                                               # mm
APART = 2.5                                                    # mm: tissue farther than this from any tissue of the other image is missing, nearer may be displaced
NEAR = 5.0                                                     # mm: missing tissue with extra tissue on the other side this near is "unsure": it may have moved
COARSE = dict(scales=[16, 8, 4], iterations=[200, 200, 100], kernel=9, lr=.25, sigma_grad=3.0, sigma_warp=1.5, stiff=1.0, limit=8.0)
FINE = dict(scales=[8, 4, 2], iterations=[100, 100, 100], kernel=9, lr=.25, sigma_grad=3.0, sigma_warp=1.5, stiff=1.0, limit=3.0)
SETTINGS = dict(plane="after", gain=.0, passes=1, coarse=COARSE, fine=FINE, margin=.5, remap=True)      # chosen on known bends only, never with the labels
KINDS = {1: "tissue in both", 2: "MRI tissue missing in the slab", 3: "slab tissue missing in the MRI plane", 4: "edges displaced, up to 2.5 mm", 5: "unsure: missing or moved", 6: "MRI tissue where the slab has no image", 7: "gap in the slab inside MRI tissue: cut, tear or opened sulcus"}


# ---------------------------------------------------------------------------------------------------------------- what is missing
def clean(m, least=1.0):
    """without islands and holes below ``least`` mm2"""
    for v in (True, False):
        l, _ = ndi.label(m == v)
        small = np.bincount(l.ravel()) * PX ** 2 < least
        small[0] = False
        m = np.where(small[l], not v, m)
    return m


def tissue_of(I, usual=None, share=.35):
    J = ndi.gaussian_filter(I, 1.5)
    return clean(J > share * (usual or np.median(I[I > .2 * np.percentile(I, 95)])))


def near(m, mm):
    return ndi.distance_transform_edt(~m) * PX <= mm if m.any() else np.zeros(m.shape, bool)


def missing_map(T, B, seen):
    """T: slab tissue, B: MRI tissue in the affine place, seen: the slab has an image. Returns kinds (see KINDS) and a list of regions.
    Thin mismatches along edges are what a wrong place or a bend makes, so they are "displaced"; only tissue far from any tissue of the other side is missing"""
    far = lambda m: ndi.distance_transform_edt(~m) * PX
    K = np.where(T & B, 1, 0).astype(np.uint8)
    mo, so = B & ~T & seen, T & ~B
    K[mo | so] = 4
    lost, extra = mo & (far(T) > APART), so & (far(B) > APART)
    gap = mo & (ndi.distance_transform_edt(B) * PX > APART) & ~near(lost, APART)      # deep inside MRI tissue: no small displacement puts it outside
    for core, kind, room in ((gap, 7, mo), (lost, 2, mo), (extra, 3, so)):
        K[near(core, APART + .3) & room] = kind
    K[B & ~seen] = 6
    rows = []
    for kind in (2, 3, 6, 7):
        l, n = ndi.label(K == kind)
        for i, b in enumerate(ndi.find_objects(l), 1):
            m = l == i
            area = m.sum() * PX ** 2
            if area < 1:
                K[m] = 4 if kind != 6 else 6
                continue
            k = kind
            if kind in (2, 3):
                other = (extra if kind == 2 else lost) & near(m, NEAR)
                if other.sum() * PX ** 2 > .3 * area:
                    k = 5
            rows.append(dict(kind=KINDS[k], mm2=round(float(area), 1), mask=m, k=k))
    for r in rows:
        K[r["mask"]] = r["k"]
    return K, rows


def weights(K, seen, margin):
    """1 where the two images may be compared"""
    return ~near(np.isin(K, (2, 3, 5, 6, 7)) | ~seen, margin)


# ---------------------------------------------------------------------------------------------------------------- FireANTs
def masked_lncc(kernel, stiff, shape, limit=4.0):
    """The measure given to FireANTs. Its own mask is only multiplied with the finished map, so windows near the mask still see what is masked. Here the
    local means and variances come from valid voxels only. Channels: images, tissue, weight (last)."""
    import torch
    import torch.nn.functional as F

    class Loss(torch.nn.Module):
        def forward(self, moved, fixed):
            n = moved.shape[1] - 2
            hard = lambda w: ((w - .5) * 2).clamp(0, 1)
            w0 = hard(moved[:, -1:]) * hard(fixed[:, -1:])
            inside = w0 * hard(moved[:, -2:-1]) * hard(fixed[:, -2:-1])
            box = lambda v: F.avg_pool2d(v, kernel, 1, kernel // 2, count_include_pad=True)
            total = 0
            for w in (w0, inside):                            # with the outer edge of the tissue, and gray against white alone
                s = box(w)
                ok = (s > .3).float() * w
                k = 1 / s.clamp(min=.05)
                a, b = moved[:, :n], fixed[:, :n]
                ma, mb = box(a * w) * k, box(b * w) * k
                va, vb, ab = box(a * a * w) * k - ma ** 2, box(b * b * w) * k - mb ** 2, box(a * b * w) * k - ma * mb
                cc = ab ** 2 / (va.clamp(min=0) * vb.clamp(min=0) + 2e-7)
                total = total - (cc * ok).sum() / (ok.sum() * n + 1)
            return total

    def hold(u):
        """u: [1, H, W, 2], -1..1. Area and shape changes cost; beyond ``limit`` mm the length costs too"""
        H, W = u.shape[1:3]
        full = torch.tensor([shape[1] - 1, shape[0] - 1], device=u.device) * PX / 2
        d, px = u * full, torch.tensor([shape[0] * PX / H, shape[1] * PX / W], device=u.device)
        gy, gx = (d[:, 1:] - d[:, :-1]) / px[0], (d[:, :, 1:] - d[:, :, :-1]) / px[1]
        return stiff * ((gy ** 2).mean() + (gx ** 2).mean()) + (d.norm(dim=-1) - limit).clamp(min=0).pow(2).mean()
    return Loss(), hold


def fit(fixed, moving, settings=FINE):
    """fixed, moving: lists of channels [images..., tissue, weight] on the same grid. Returns u (H, W, 2; x, y in mm): a point p of the fixed image shows
    what the moving image shows at p + u(p)"""
    import SimpleITK as sitk
    import torch
    import torch.nn.functional as F
    from fireants.io.image import BatchedImages, Image
    from fireants.registration.greedy import GreedyRegistration
    for n in list(logging.root.manager.loggerDict):
        if n.startswith("fireants"):
            logging.getLogger(n).setLevel(logging.ERROR)
    dev, shape, s = "cuda" if torch.cuda.is_available() else "cpu", fixed[0].shape, settings
    im = [BatchedImages(Image(sitk.GetImageFromArray(np.stack(v, -1).astype(np.float32), isVector=True), device=dev, spacing=[PX, PX])) for v in (fixed, moving)]
    loss, hold = masked_lncc(s["kernel"], s["stiff"], shape, s["limit"])
    r = GreedyRegistration(s["scales"], s["iterations"], im[0], im[1], optimizer_lr=s["lr"], smooth_grad_sigma=s["sigma_grad"], smooth_warp_sigma=s["sigma_warp"], displacement_reg=hold,
                           tolerance=1e-7, max_tolerance_iters=20, progress_bar=False, loss_type="custom", custom_loss=loss)
    r.optimize()
    g = r.warp.get_warp().detach().permute(0, 3, 1, 2)
    g = F.interpolate(g, size=shape, mode="bilinear", align_corners=True)[0].permute(1, 2, 0).float().cpu().numpy()
    return g * (np.array([shape[1] - 1, shape[0] - 1]) * PX / 2)


def move(I, u, order=1):
    y, x = np.indices(I.shape, np.float32)
    return ndi.map_coordinates(I.astype(np.float32), [y + u[..., 1] / PX, x + u[..., 0] / PX], order=order, mode="nearest")


def area(u):
    """how the area changes, per point (Jacobian): 1 none, 0 or less a fold"""
    (xy, xx), (yy, yx) = np.gradient(u[..., 0], PX), np.gradient(u[..., 1], PX)
    return (1 + xx) * (1 + yy) - xy * yx


def likeness(a, b, w, k=25):
    """local correlation (squared) from valid points only, 2.5 mm windows"""
    w = w.astype(np.float32)
    f = lambda v: ndi.uniform_filter(v * w, k)
    s = np.maximum(ndi.uniform_filter(w, k), .05)
    ma, mb = f(a) / s, f(b) / s
    return (f(a * b) / s - ma * mb) ** 2 / (np.maximum(f(a * a) / s - ma ** 2, 0) * np.maximum(f(b * b) / s - mb ** 2, 0) + 1e-6)


# ---------------------------------------------------------------------------------------------------------------- tilt and depth
DEEP, VOL = 5.0, .25                                           # mm: how far through the plane the MRI is looked at; voxels of that block


def height(c, shape):
    """mm through the plane, c = (depth, slope along x, slope along y), slopes from the middle of the picture"""
    y, x = np.indices(shape, np.float32)
    return c[0] + c[1] * (x - shape[1] / 2) * PX + c[2] * (y - shape[0] / 2) * PX


def plane(ims, T, seen, block, tis, u0=None):
    """tilt and depth, and an affine change in the plane, that make the MRI most like the slab. ``block``, ``tis``: MRI and its tissue around the plane
    (height, row, column) with VOL mm voxels; ``u0``: a bend that is there already. Starts from several depths; tilt beyond 5 degrees and depth beyond 3 mm are held back"""
    import torch
    import torch.nn.functional as F
    H, W = T.shape
    size = [int(H * PX / VOL), int(W * PX / VOL)]
    to = lambda v: F.interpolate(torch.tensor(ndi.gaussian_filter(v.astype(np.float32), VOL / PX / 2))[None, None], size=size, mode="bilinear", align_corners=True)
    f = torch.cat([to(v) for v in ims] + [to(T), to(seen)], 1)
    ux, uy = (to(u0[..., i])[0, 0] for i in (0, 1)) if u0 is not None else (0, 0)
    n, V = len(ims), torch.tensor(np.stack([block, tis]).astype(np.float32))[None]
    loss, _ = masked_lncc(17, 0, T.shape)
    y, x = torch.meshgrid(torch.linspace(-1, 1, size[0]), torch.linspace(-1, 1, size[1]), indexing="ij")
    hw, hh = W * PX / 2, H * PX / 2

    def cost(q):
        """q: depth mm, slopes, in-plane affine (matrix - 1) and shift mm"""
        X = x * hw * (1 + q[3]) + y * hh * q[4] + q[5] + ux
        Y = x * hw * q[6] + y * hh * (1 + q[7]) + q[8] + uy
        h = q[0] + q[1] * X + q[2] * Y
        g = torch.stack([X / hw, Y / hh, h / DEEP], -1)[None, None]
        m = F.grid_sample(V, g, align_corners=True)[:, :, 0]
        moved = torch.cat([m[:, :1]] * n + [m[:, 1:], torch.ones_like(m[:, :1])], 1)
        return loss(moved, f), (q[1:3].abs() - .09).clamp(min=0).sum() * 20 + (q[0].abs() - 3).clamp(min=0) + 20 * (q[[3, 4, 6, 7]] ** 2).sum() + .01 * (q[[5, 8]] ** 2).sum()
    scale = torch.tensor([1., .02, .02, .02, .02, 1., .02, .02, 1.])

    def go(q, steps, lr):
        q = (q / scale).clone().requires_grad_()
        o = torch.optim.Adam([q], lr)
        for _ in range(steps):
            o.zero_grad()
            a, b = cost(q * scale)
            (a + b).backward()
            o.step()
        with torch.no_grad():
            return float(sum(cost(q * scale))), (q * scale).detach()
    zero = torch.zeros(9)
    tries = [go(torch.cat([torch.tensor([float(h)]), torch.zeros(8)]), 40, .1) for h in (-2, -1, 0, 1, 2)]
    ok = [go(q, 120, .05) for _, q in sorted(tries, key=lambda t: t[0])[:2]]
    best = min(ok, key=lambda t: t[0])
    with torch.no_grad():
        before = float(cost(zero)[0])
    flat = go(zero, 1, 0)                                      # only for the record
    q = best[1].numpy()
    yy, xx = np.indices(T.shape, np.float32)
    X, Y = (xx - (W - 1) / 2) * PX, (yy - (H - 1) / 2) * PX
    u = np.stack([X * q[3] + Y * q[4] + q[5], X * q[6] + Y * q[7] + q[8]], -1).astype(np.float32)
    return q[:3], u, dict(depth_mm=round(float(q[0]), 2), tilt_degrees=[round(float(np.degrees(np.arctan(v))), 2) for v in q[1:3]], affine_in_plane=[round(float(v), 4) for v in q[3:]], likeness_before_after=[round(-before, 3), round(-best[0], 3)], cost_at_start=round(flat[0], 3))


def after(u, w):
    """first w, then u: the bend of a picture that u has bent already"""
    return w + np.stack([move(u[..., i], w) for i in (0, 1)], -1)


def solve(ims, T, seen, get, block, tis, S=SETTINGS):
    """all steps. ``get(c)``: (MRI, its tissue) in the plane with tilt and depth c. Returns c, u, map of missing tissue, weights, record"""
    n, rec, c, u = len(ims), {}, np.zeros(3), np.zeros((*T.shape, 2), np.float32)
    f0 = channels(dict(enumerate(ims)), T, seen)
    m, B = get(c)
    one = np.ones(T.shape, np.float32)
    moved = lambda u: (move(m, u), move(B, u))

    def coarse(u):
        a, b = moved(u)
        return after(u, fit(f0, [a] * n + [b, one], S["coarse"]))
    if S["plane"] == "first":
        c, u, rec["plane"] = plane(ims, T, seen, block, tis)
        m, B = get(c)
    if S["coarse"]:
        for _ in range(S.get("passes", 1)):
            u = coarse(u)
    if S["plane"] == "after":                                  # a bend in the plane looks like a tilt, so the tilt is looked for when most of the bend is known
        c1, _, rec["plane"] = plane(ims, T, seen, block, tis, u)
        x = rec["plane"]["likeness_before_after"]
        if x[1] - x[0] > S["gain"]:
            c = c1
            m, B = get(c)
            u = coarse(u)
        else:
            rec["plane"]["used"] = False
    a, b = moved(u)
    K, rows = missing_map(T, b > .5, seen) if S["remap"] or not S["coarse"] else missing_map(T, B > .5, seen)
    w = weights(K, seen, S["margin"])
    f = channels(dict(enumerate(ims)), T, w)
    g = [a] * n + [b, w.astype(np.float32)]
    v = fit(f, g, S["fine"])
    if S.get("check", True):
        back = fit(g, f, S["fine"])
        rec["both"] = np.linalg.norm(np.stack([move(back[..., i], v) for i in (0, 1)], -1) + v, axis=-1)
    return c, after(u, v), K, rows, w, m, B, rec


# ---------------------------------------------------------------------------------------------------------------- a slab
def flat(I, T, mm=5.0):
    """even brightness inside the tissue, for the fit and for the check of borders"""
    w = ndi.gaussian_filter(T.astype(np.float32), mm / PX)
    return np.where(T, I / np.maximum(ndi.gaussian_filter(np.where(T, I, 0), mm / PX) / np.maximum(w, .02), .05), np.minimum(I, .3)).astype(np.float32)


def mri_plane(work, e):
    """the MRI at points e, evened with the field (see even.py): white matter about 1; and its tissue"""
    v, t = A.mri_at(work, e), even.level("tissue_above")
    B = clean(ndi.gaussian_filter(v, 1.0) > t)
    return np.where(B, v / np.maximum(even.field_at(work, e), .05), np.minimum(v, t) / 80).astype(np.float32), B


def images(S, work):
    e = A.view(S)
    x, y = S.from_plane(e)
    ims = {st: A.stain_image(S, st, x, y) for st in A.used(S)}
    st = next(iter(ims))
    T, seen = tissue_of(ims[st], 1.0), S.imaged(x, y)
    mri = A.mri_at(work, e)
    n = np.cross(*[(v / np.linalg.norm(v)) for v in (e[0, 1] - e[0, 0], e[1, 0] - e[0, 0])])
    k = int(round(VOL / PX * 2)) // 2
    hs = np.arange(-DEEP, DEEP + .01, VOL)
    sub = [np.linspace(0, q - 1, int(q * PX / VOL)).round().astype(int) for q in T.shape]
    g = e[np.ix_(*sub)]
    planes = [mri_plane(work, g + h * 1000 * n) for h in hs]
    ev, B = mri_plane(work, e)
    get = lambda c: mri_plane(work, e + (height(c, T.shape) * 1000)[..., None] * n)
    return dict(e=e, x=x, y=y, ims=ims, even={s: flat(v, T) for s, v in ims.items()}, mri=mri, mri_even=ev, T=T, B=B, seen=seen, n=n, get=get, block=np.stack([p[0] for p in planes]), tis=np.stack([p[1] for p in planes]), k=k)


def channels(ims, T, w):
    v = [np.clip(ims[st], 0, 2) for st in ims]
    return v + [T.astype(np.float32), w.astype(np.float32)]


def bend(d, settings=SETTINGS):
    """the bend for a slab, and what is known about it"""
    t, use = time.time(), list(d["even"].values())
    c, u, K, rows, w, m, B, rec = solve(use, d["T"], d["seen"], d["get"], d["block"], d["tis"], settings)
    t = time.time() - t
    ok = w & d["T"] & (move(B, u) > .5)
    like = lambda q: np.mean([likeness(v, q, w) for v in use], 0)
    before, late = like(d["mri_even"]), like(move(m, u))
    s = ndi.gaussian_filter(ok.astype(np.float32), 25)
    gain = ndi.gaussian_filter(np.where(ok, late - before, 0).astype(np.float32), 25) / np.maximum(s, .02)
    return dict(u=u, c=np.array(c), h=move(height(c, u.shape[:2]), u), K=K, rows=rows, w=w, back=rec["both"], ok=ok, before=before, after=late, worse=(gain < -.03) & ok, gain=gain, kept=np.zeros(K.shape, bool), seconds=t, plane=rec.get("plane"), mri=m, B=B)


def facts(d, b):
    T, u = d["T"], b["u"]
    J, n = area(u), np.linalg.norm(u, axis=-1)
    q = lambda v, m: [round(float(z), 2) for z in np.percentile(v[m], [50, 90, 99])] if m.any() else None
    by = near(np.isin(b["K"], (2, 3, 5, 6, 7)), 5) & T
    return dict(tissue_cm2=round(float(T.sum() * PX ** 2 / 100), 1), displacement_mm_50_90_99=q(n, T), area_change=dict(least=round(float(J[T].min()), 2), most=round(float(J[T].max()), 2), folds=int((J <= 0).sum()),
                share_below_0_7=round(float((J[T] < .7).mean()), 4), share_above_1_4=round(float((J[T] > 1.4).mean()), 4), within_5_mm_of_missing_50_90_99=q(abs(np.log(np.maximum(J, .01))), by), elsewhere_50_90_99=q(abs(np.log(np.maximum(J, .01))), T & ~by)),
                there_and_back_mm_50_90_99=q(b["back"], b["ok"]), likeness=dict(before=round(float(b["before"][b["ok"]].mean()), 3), after=round(float(b["after"][b["ok"]].mean()), 3)),
                less_alike_than_with_the_affine_share_of_tissue=round(float((b["worse"] & T).sum() / T.sum()), 4), left_out_of_the_measure_share_of_tissue=round(float((~b["w"] & T).sum() / T.sum()), 3),
                mm2={KINDS[k]: round(float((b["K"] == k).sum() * PX ** 2), 1) for k in KINDS}, tilt_and_depth=b["plane"], regions=[{q: v for q, v in r.items() if q in ("kind", "mm2")} for r in sorted(b["rows"], key=lambda r: -r["mm2"])][:25], seconds=round(b["seconds"], 1))


def version():
    import torch
    return dict(program="FireANTs", url="https://github.com/rohitrango/FireANTs", version=metadata.version("fireants"), license="Apache-2.0", torch=torch.__version__, device=torch.cuda.get_device_name() if torch.cuda.is_available() else "cpu")

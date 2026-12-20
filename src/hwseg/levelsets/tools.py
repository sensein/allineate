"""Adapters for the external laminar tools (issue #156): LAYNII ``LN2_LAYERS`` and CBS Tools volumetric layering.

Both are built from source (``pipelines/levelsets/build_tools.sh``); nothing here installs them. Paths come from the
environment: ``LAYNII_DIR`` (directory with the ``LN2_LAYERS`` binary) and ``CBSTOOLS_CP`` (Java class path with the
compiled CBS Tools classes, its ``lib/*.jar`` and the ``LayeringDriver`` class), plus ``JAVA`` (default ``java``)
and ``CBSTOOLS_XMX`` (the Java heap limit, default ``4g``).

- LAYNII takes a *rim* NIfTI: 1 = outer boundary (CSF side of the pial surface), 2 = inner boundary (white-matter
  side), 3 = gray matter. Its metric is 0 at the inner boundary and 1 at the outer one; it is flipped here to the
  package's convention (0 pial, 1 white matter). LAYNII uses the voxel sizes in the header.
- CBS Tools (the Java code behind nighres ``volumetric_layering``) takes the inner (white-matter) and outer (pial)
  level sets in voxel units and returns a continuous depth, 0 at the inner and 1 at the outer surface ("outward"
  direction); it is flipped too. CBS Tools assumes isotropic voxels: anisotropic grids are passed with their true
  voxel sizes but the method's distances are voxel-based, so results there are approximate.

A minimal NIfTI-1 writer and reader are included so no extra dependency is needed."""
from __future__ import annotations

import glob
import os
import shutil
import struct
import subprocess
import tempfile

import numpy as np

from . import core as L

_DT = {np.dtype(np.uint8): (2, 8), np.dtype(np.int16): (4, 16), np.dtype(np.int32): (8, 32),
       np.dtype(np.float32): (16, 32), np.dtype(np.float64): (64, 64)}
_DT_INV = {2: np.uint8, 4: np.int16, 8: np.int32, 16: np.float32, 64: np.float64, 512: np.uint16, 256: np.int8}


def write_nifti(path, vol_zyx, spacing_zyx):
    """Write a (z, y, x) array as NIfTI-1 (x fastest on disk, pixdim = (dx, dy, dz)), identity-scaled affine."""
    a = np.ascontiguousarray(vol_zyx)
    if a.dtype not in _DT:
        a = a.astype(np.float32)
    code, bits = _DT[a.dtype]
    nz, ny, nx = a.shape
    dz, dy, dx = (float(s) for s in spacing_zyx)
    h = bytearray(348)
    struct.pack_into("<i", h, 0, 348)
    struct.pack_into("<8h", h, 40, 3, nx, ny, nz, 1, 1, 1, 1)
    struct.pack_into("<hh", h, 70, code, bits)
    struct.pack_into("<8f", h, 76, 1.0, dx, dy, dz, 1.0, 1.0, 1.0, 1.0)
    struct.pack_into("<f", h, 108, 352.0)                     # vox_offset
    struct.pack_into("<ff", h, 112, 1.0, 0.0)                 # scl_slope, scl_inter
    struct.pack_into("<B", h, 123, 2)                         # xyzt_units: mm (values are as given)
    struct.pack_into("<hh", h, 252, 0, 1)                     # qform 0, sform 1 (scanner)
    for row, vals in zip((280, 296, 312), ((dx, 0, 0, 0), (0, dy, 0, 0), (0, 0, dz, 0))):
        struct.pack_into("<4f", h, row, *vals)
    h[344:348] = b"n+1\0"
    with open(path, "wb") as f:
        f.write(bytes(h) + b"\0\0\0\0" + a.tobytes())


def read_nifti(path):
    """(array (z, y, x), spacing (dz, dy, dx)) of a NIfTI-1 file (.nii or .nii.gz), applying scl_slope/inter."""
    if path.endswith(".gz"):
        import gzip
        with gzip.open(path, "rb") as f:
            b = f.read()
    else:
        with open(path, "rb") as f:
            b = f.read()
    dims = struct.unpack_from("<8h", b, 40)
    code = struct.unpack_from("<h", b, 70)[0]
    pix = struct.unpack_from("<8f", b, 76)
    off = int(struct.unpack_from("<f", b, 108)[0])
    slope, inter = struct.unpack_from("<ff", b, 112)
    nx, ny, nz = dims[1], dims[2], max(dims[3], 1)
    a = np.frombuffer(b, _DT_INV[code], nx * ny * nz, off).reshape(nz, ny, nx).astype(np.float32)
    if slope not in (0.0, 1.0) or inter != 0.0:
        a = a * (slope or 1.0) + inter
    return a, (pix[3], pix[2], pix[1])


def rim_from_levelsets(phi_pial, phi_wm, spacing):
    """LAYNII rim labels: 3 gray matter; 1 one-voxel shell outside the pial surface (CSF side, inside the box); 2
    one-voxel shell inside the white matter next to the gray matter. Box faces get no boundary label."""
    from scipy import ndimage as ndi
    gm = L.gray_matter(phi_pial, phi_wm)
    near = ndi.binary_dilation(gm, structure=ndi.generate_binary_structure(3, 1))
    rim = np.zeros(gm.shape, np.int16)
    rim[near & (phi_pial >= 0)] = 1
    rim[near & (phi_wm < 0)] = 2
    rim[gm] = 3
    return rim


def laynii_available():
    d = os.environ.get("LAYNII_DIR", "")
    return bool(d) and os.access(os.path.join(d, "LN2_LAYERS"), os.X_OK)


def laynii_layers(phi_pial, phi_wm, spacing, n_layers=6, equivol=True, workdir=None, extra=()):
    """LAYNII LN2_LAYERS on the rim made from two level sets. Returns depth (0 pial, 1 white matter; NaN outside the
    gray matter) from ``*_metric_equivol`` (or ``*_metric_equidist`` with ``equivol=False``)."""
    exe = os.path.join(os.environ.get("LAYNII_DIR", ""), "LN2_LAYERS")
    rim = rim_from_levelsets(phi_pial, phi_wm, spacing)
    own = workdir is None
    wd = tempfile.mkdtemp(prefix="laynii-") if own else workdir
    try:
        p = os.path.join(wd, "rim.nii")
        sp = np.asarray(spacing, np.float64)
        write_nifti(p, rim, sp / sp.min())                    # voxel units (LAYNII is tuned for mm-scale voxels)
        cmd = [exe, "-rim", p, "-nr_layers", str(int(n_layers)), *(["-equivol"] if equivol else []), *extra]
        subprocess.run(cmd, check=True, cwd=wd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        key = "metric_equivol" if equivol else "metric_equidist"
        hits = sorted(glob.glob(os.path.join(wd, f"rim_{key}.nii*")))
        if not hits:
            raise FileNotFoundError(f"LN2_LAYERS wrote no {key} in {wd}: {sorted(os.listdir(wd))}")
        m, _ = read_nifti(hits[0])
    finally:
        if own:
            shutil.rmtree(wd, ignore_errors=True)
    out = np.full(rim.shape, np.nan)
    gm = rim == 3
    out[gm] = np.clip(1.0 - m[gm], 0, 1)
    return out


def cbstools_available():
    return bool(os.environ.get("CBSTOOLS_CP"))


def cbstools_layering(phi_pial, phi_wm, spacing, n_layers=6, method="volume-preserving", curv_scale=3,
                      workdir=None):
    """CBS Tools ``LaminarVolumetricLayering`` (via ``LayeringDriver``). Level sets go in voxel units of the
    smallest voxel. Returns depth (0 pial, 1 white matter; NaN outside the gray matter)."""
    sp = np.asarray(spacing, np.float64)
    h = float(sp.min())
    gm = L.gray_matter(phi_pial, phi_wm)
    big = 1e3
    inner = np.clip(np.nan_to_num(phi_wm / h, posinf=big, neginf=-big), -big, big).astype("<f4")
    outer = np.clip(np.nan_to_num(phi_pial / h, posinf=big, neginf=-big), -big, big).astype("<f4")
    own = workdir is None
    wd = tempfile.mkdtemp(prefix="cbs-") if own else workdir
    try:
        fi, fo, fd = (os.path.join(wd, n) for n in ("inner.f32", "outer.f32", "depth.f32"))
        inner.tofile(fi)                                      # C order of (z, y, x) = x fastest, as nighres passes
        outer.tofile(fo)
        nz, ny, nx = inner.shape
        xmx = os.environ.get("CBSTOOLS_XMX", "4g")
        cmd = [os.environ.get("JAVA", "java"), f"-Xmx{xmx}", "-cp", os.environ["CBSTOOLS_CP"], "LayeringDriver",
               str(nx), str(ny), str(nz), *(f"{v / h:.6g}" for v in (sp[2], sp[1], sp[0])), fi, fo, fd,
               str(int(n_layers)), method, str(int(curv_scale))]
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        d = np.fromfile(fd, "<f4").reshape(inner.shape).astype(np.float64)
    finally:
        if own:
            shutil.rmtree(wd, ignore_errors=True)
    out = np.full(gm.shape, np.nan)
    out[gm] = np.clip(1.0 - d[gm], 0, 1)
    return out

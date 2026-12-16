// Run planning for the Neuroglancer hook, as pure functions (no DOM, no network, no GPU): which pyramid level, which voxel box
// and which tiles a model run uses for a given view. ng-hook.js calls these to run a model; the acceptance gates
// (scripts/model_gates/coverage.mjs) call the same functions to check whether a run covers the whole field of view.
import { haloFor } from './engine.js';
import { haloHier } from './hier.js';
import { scaledModel, FAMILIES } from './route.js';

export const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
export const MAXT = 100;            // most tiles a programmed-model run uses (centre first)
export const REF_MAXT = 36;         // most tiles a reference-model (onnxruntime-web) run uses
export const HAL = 32;              // in-plane overlap of programmed-model tiles (voxels at the run level)
export const ZOOM_LIMIT = { program: 16, ref: 8 };   // um per screen pixel above which a non-hierarchical run is refused ("zoom in first")

// z / y / x halo (voxels) a program needs around an output voxel. hier1 programs cap the z context at meta.zhalo_um.
export function haloOf(prog, sp) {
  if (!prog.hier) return haloFor(prog, sp);
  const h = haloHier(prog, sp); h[0] = Math.min(h[0], Math.ceil((prog.meta.zhalo_um ?? 40) / sp[0])); return h;
}
// tokens a WebGPU device can hold per buffer for a d-channel stream (GPUEngine.maxTokens)
export const maxTokens = (limits, d) => Math.floor(Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize ?? Infinity) / 4 / d);
// side of a programmed-model tile so that (z slab + z halo) tokens fit the device buffer
export function tileSide(limits, d, zin, hal = HAL) { return Math.max(96 + 2 * hal, Math.min(512, Math.floor(Math.sqrt(maxTokens(limits, d) * 0.8 / zin)))); }
// cut a voxel box [y0,y1,x0,x1] into abutting tiles of `core`, centre first; the first maxT are run
export function tilePlan(box, core, maxT) {
  const cy = (box[0] + box[1]) >> 1, cx = (box[2] + box[3]) >> 1, tiles = [];
  for (let ty = box[0]; ty < box[1]; ty += core) for (let tx = box[2]; tx < box[3]; tx += core) tiles.push([ty, Math.min(ty + core, box[1]), tx, Math.min(tx + core, box[3])]);
  tiles.sort((p, q) => Math.hypot((p[0] + p[1]) / 2 - cy, (p[2] + p[3]) / 2 - cx) - Math.hypot((q[0] + q[1]) / 2 - cy, (q[2] + q[3]) / 2 - cx));
  return { tiles, use: tiles.slice(0, maxT) };
}
// the reference models' tile core (voxels) and the coarsest level at which the declared object spans >= 4 voxels in x
export const refCore = (M) => (M.kind === 'vessels' ? 128 : M.dims === 2 ? 160 : 192);
export function refLevel(levels, diamUm) { let l0 = 0; for (let l = 0; l <= Math.min(2, levels.length - 1); l++) if (diamUm / levels[l].sp[2] >= 4) l0 = l; return l0; }
// level-local voxel box of a level-0 global range (gx, gy are padded level-0 global voxel ranges, off the source offset)
export function boxAt(levels, level, gx, gy, off) {
  const f = 2 ** level, L = levels[level];
  return [clamp(Math.floor((gy[0] - off[1]) / f), 0, L.shape[1] - 1), clamp(Math.ceil((gy[1] - off[1]) / f), 1, L.shape[1]), clamp(Math.floor((gx[0] - off[2]) / f), 0, L.shape[2] - 1), clamp(Math.ceil((gx[1] - off[2]) / f), 1, L.shape[2])];
}
// z slab [zA,zB) of nzWant planes centred on the displayed plane, plus margin planes [zA2,zB2)
export function zSlab(L, lz, f, nzWant, M = null) {
  const zl = clamp(Math.floor(lz / f), 0, L.shape[0] - 1), zA = clamp(zl - (nzWant >> 1), 0, Math.max(0, L.shape[0] - nzWant)), zB = Math.min(L.shape[0], zA + nzWant), nz = zB - zA;
  const mz = nz > 1 || (M && M.dims === 3) ? Math.min(4, Math.ceil(10 / L.sp[0])) : 0; let zA2 = Math.max(0, zA - mz), zB2 = Math.min(L.shape[0], zB + mz);
  if (M && M.zCtx) { zA2 = Math.max(0, zA - M.zCtx); zB2 = Math.min(L.shape[0], zB + M.zCtx); }
  if (M && M.zPatch) { const need = M.zPatch; zA2 = clamp(zl - (need >> 1), 0, Math.max(0, L.shape[0] - need)); zB2 = Math.min(L.shape[0], zA2 + need); }
  return { zl, zA, zB, zA2, zB2 };
}

// Plan a whole run the way the hook does it. view = { gx: [x0,x1], gy: [y0,y1] } visible level-0 global voxel ranges (unpadded),
// lz = displayed plane (level-0 local), fovW = panel width in CSS px, off = source offset (level-0 voxels).
// key = menu key; prog = parsed program for programmed models (or the largest-d component for 'regions'); M = REF entry for reference models.
// Returns { accepted, reason, level, box, tiles, used, covers, ... }: covers = every tile of the padded field of view is run.
export function planRun({ key, prog = null, progs = null, M = null, levels, view, lz = 0, fovW, off = [0, 0, 0], limits, nz = 9, diamUm = 10 }) {
  const pad = ([a, b]) => { const m = 0.15 * (b - a); return [a - m, b + m]; };
  const gx = pad(view.gx), gy = pad(view.gy), L0 = levels[0], umPerPx = ((gx[1] - gx[0]) * L0.sp[2]) / fovW;
  const fovBox = (lv) => boxAt(levels, lv, view.gx, view.gy, off);
  const coversBox = (box, lv) => { const b = fovBox(lv); return box[0] <= b[0] && box[1] >= b[1] && box[2] <= b[2] && box[3] >= b[3]; };
  const top = levels.length - 1;
  if (key === 'regions' || key === 'hier_regions') {                            // one pass over the whole FOV at the coarsest level that fits
    const ps = progs || [prog], hierR = key === 'hier_regions';
    const d = hierR ? Math.max(...ps[0].d) : Math.max(...ps.map((p) => p.d)), frac = hierR ? 0.5 : 0.6;
    let level = hierR ? scaledModel('hier_regions', umPerPx, { levels, top }).level : scaledModel('fable_cortex_wm', umPerPx, { levels, top }).level, box, fits = false;
    for (;;) {
      const L = levels[level], hz = Math.max(...ps.map((p) => (hierR ? haloOf(p, L.sp) : haloFor(p, L.sp))[0]));
      box = boxAt(levels, level, gx, gy, off); fits = (2 * hz + 1) * (box[1] - box[0]) * (box[3] - box[2]) <= Math.floor(maxTokens(limits, d) * frac);
      if (fits || level >= top) break; level++;
    }
    return { accepted: true, umPerPx, level, box, tiles: 1, used: fits ? 1 : 0, fits, covers: fits && coversBox(box, level), onePass: true };
  }
  const ref = !!M, hier = !ref && !!(FAMILIES[key] && FAMILIES[key].hier);
  if (umPerPx > (ref ? ZOOM_LIMIT.ref : ZOOM_LIMIT.program) && !hier) return { accepted: false, umPerPx, reason: `zoom in first (${umPerPx.toFixed(1)} um/px)`, covers: false };
  const level = ref ? refLevel(levels, diamUm) : scaledModel(key, umPerPx, { levels, top }).level, f = 2 ** level, L = levels[level];
  const box = boxAt(levels, level, gx, gy, off), z = zSlab(L, lz, f, Math.max(1, nz), M);
  let core, maxT;
  if (ref) { core = refCore(M); maxT = REF_MAXT; }
  else { const [hz] = haloOf(prog, L.sp), zin = Math.min(L.shape[0], (z.zB2 - z.zA2) + 2 * hz); core = tileSide(limits, prog.hier ? prog.d[0] + 2 : prog.d, zin) - 2 * HAL; maxT = MAXT; }
  const { tiles, use } = tilePlan(box, core, maxT);
  return { accepted: true, umPerPx, level, box, core, tiles: tiles.length, used: use.length, covers: use.length === tiles.length && coversBox(box, level), ...z };
}

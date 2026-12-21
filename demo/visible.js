// Field-of-view visibility, first pass (issue #158): which structures a person can see at the current scale. Pure: no DOM,
// no network. The label table and its scale rules come from models/fov_labels.json (written by `python -m hwseg.fov
// labels-json` from src/hwseg/fov/labels.py; docs/models/FOV-LABELS.md). A label passes its scale rule when the pixel size
// (micrometers per CSS pixel) is at most max_um_per_px and the field of view (micrometers along the shorter side) is at
// least min_fov_um. The rule says a structure *could* be seen at this scale; whether it is in view needs the image. When a
// model has run on this view (same level and place), its output checks the labels it covers (hierarchical regions: tissue,
// cortex, white matter; regions: tissue, white matter; cell or vessel models: cells or vessels); the line names which labels
// the run checked and which are by scale only. The trained visibility CNN (ONNX) is not wired in: its weights are not hosted.

/** True when the label's scale rule allows it at this pixel size and field of view. */
export function scaleVisible(label, umPerPx, fovUm) {
  const max = label.max_um_per_px == null ? Infinity : label.max_um_per_px;
  return umPerPx <= max && fovUm >= label.min_fov_um;
}

/**
 * Pixel size, field of view and centre of the viewer's cross-section panel from a Neuroglancer state: crossSectionScale is
 * voxels of x per CSS pixel and dimensions.x[0] the x voxel in meters; the centre is the state's position (global voxels)
 * by dimension name. Null when the state cannot give the scale.
 */
export function viewScale(state, panel) {
  const dims = (state && state.dimensions) || {}, dx = dims.x && dims.x[0];
  const s = state && state.crossSectionScale;
  if (!(dx > 0) || !(s > 0) || !panel || !(panel.width > 0) || !(panel.height > 0)) return null;
  const umPerPx = s * dx * 1e6, pos = (state && state.position) || [], keys = Object.keys(dims);
  const at = (k) => (keys.indexOf(k) >= 0 && Number.isFinite(pos[keys.indexOf(k)]) ? pos[keys.indexOf(k)] : null);
  const center = at('x') !== null && at('y') !== null && at('z') !== null ? { x: at('x'), y: at('y'), z: at('z') } : null;
  return { umPerPx, fovUm: umPerPx * Math.min(panel.width, panel.height), center };
}

/**
 * True when the last model run was on the current view: the same resolution level (pixel size within a factor of 2^0.5 of
 * the run's) and the same place (the view centre inside the run's field of view, on the plane it ran on). A run without
 * that record (zG, umPerPx, fovG, level) never matches: the line then falls back to the scale rules.
 */
export function runMatchesView(last, view) {
  if (!last || !view || !view.center || !(last.umPerPx > 0) || !Array.isArray(last.fovG) || typeof last.zG !== 'number') return false;
  if (Math.abs(Math.log2(view.umPerPx / last.umPerPx)) >= 0.5) return false;
  const [gx, gy] = last.fovG, c = view.center, f = 2 ** (last.level || 0);
  const inside = (v, r) => Array.isArray(r) && v >= Math.min(r[0], r[1]) && v <= Math.max(r[0], r[1]);
  return inside(c.x, gx) && inside(c.y, gy) && c.z >= last.zG - 0.5 && c.z <= last.zG + f + 0.5;
}

const sum = (a) => a.reduce((x, y) => x + y, 0);

/**
 * Content evidence from a model run (the shell's hook.last): tissue, white matter, cortex, cell and vessel evidence where
 * the model gives them, and `checked`, the label ids that run actually checks. Null when there is no usable run.
 */
export function contentFromRun(last) {
  if (!last) return null;
  if (last.hregions && Array.isArray(last.counts)) {
    const c = last.counts, n = sum(c) || 1;
    return { tissue: sum(c.slice(1)) / n, wm: (c[7] || 0) / n, cortex: sum(c.slice(1, 7)) / n, level: last.level, checked: ['background', 'cortex', 'white_matter'] };
  }
  if (last.regions) return { tissue: last.tissuePct / 100, wm: last.wmPct / 100, level: last.level, checked: ['background', 'white_matter'] };
  const model = String(last.model || '');
  if (typeof last.n === 'number' && /vessel/i.test(model)) return { vessels: last.n, level: last.level, checked: ['vessels'] };
  if (typeof last.n === 'number' && /cell|blob|nuclei|cellpose|stardist|cellfinder/i.test(model)) return { cells: last.n, level: last.level, checked: ['cells'] };
  return null;
}

/**
 * Visible labels at this scale: { labels: [{ id, text, term }], basis: 'scale' | 'scale+model', checked: [text],
 * scaleOnly: [text], unchecked: [text], stale }. Labels that need the brain region (needs_region: brain, hemisphere,
 * brainstem, cerebellum, striatum) are never claimed here: the browser has no region source, so they go to `unchecked`
 * when their scale rule passes. With content from a model run on this view, labels the run contradicts are dropped (no
 * tissue: only "nothing / background"; under 2 % white matter: no white matter; cortical bands under 2 %: no cortex, under
 * 5 %: no laminae; no detections: no cells or vessels), and background is shown when there is no tissue. Each shown label
 * is `checked` when the run checks that label (content.checked) and `scaleOnly` otherwise. Without content, background is
 * never claimed (the scale alone cannot say a view is empty). `stale` marks a last run that was on another view and was
 * not used.
 */
export function visibleLabels(rules, { umPerPx, fovUm, content = null, stale = false }) {
  const out = [], unchecked = [];
  for (const l of rules.labels) {
    if (!scaleVisible(l, umPerPx, fovUm)) continue;
    if (l.needs_region) { unchecked.push(l.text); continue; }   // brain regions: no source in the browser yet (the CNN is not wired)
    if (l.id === 'background') {
      if (content && content.tissue !== undefined && content.tissue < 0.01) out.push(l);
      continue;
    }
    if (content) {
      if (content.tissue !== undefined && content.tissue < 0.01) continue;
      if (l.id === 'white_matter' && content.wm !== undefined && content.wm < 0.02) continue;
      if (l.id === 'cortex' && content.cortex !== undefined && content.cortex < 0.02) continue;
      if (l.id === 'laminae' && content.cortex !== undefined && content.cortex < 0.05) continue;
      if (l.id === 'cells' && content.cells !== undefined && content.cells === 0) continue;
      if (l.id === 'vessels' && content.vessels !== undefined && content.vessels === 0) continue;
    }
    out.push(l);
  }
  const ran = new Set((content && content.checked) || []);
  return {
    labels: out.map((l) => ({ id: l.id, text: l.text, term: l.term })),
    basis: content ? 'scale+model' : 'scale',
    checked: out.filter((l) => ran.has(l.id)).map((l) => l.text),
    scaleOnly: out.filter((l) => !ran.has(l.id)).map((l) => l.text),
    unchecked,
    stale: !content && !!stale,
  };
}

/**
 * The text of the info line after "Visible": the label names, then how each was decided, e.g. "cerebral cortex, white
 * matter, layer of neocortex (cerebral cortex, white matter checked by the last run; layer of neocortex by scale only)".
 */
export function visibleText(res) {
  const names = res.labels.length ? res.labels.map((l) => l.text).join(', ') : 'nothing at this scale';
  const regions = res.unchecked && res.unchecked.length ? '; brain regions not checked' : '';
  if (res.basis !== 'scale+model') {
    const why = res.stale ? 'the last model run was on another view' : 'run a model to check the content';
    return `${names} (by scale only; ${why}${regions})`;
  }
  const checked = res.checked || [], scaleOnly = res.scaleOnly || res.labels.map((l) => l.text), parts = [];
  if (checked.length || !res.labels.length) parts.push(`${checked.length ? checked.join(', ') + ' ' : ''}checked by the last run`);
  if (scaleOnly.length) parts.push(`${scaleOnly.join(', ')} by scale only`);
  return `${names} (${parts.join('; ')}${regions})`;
}

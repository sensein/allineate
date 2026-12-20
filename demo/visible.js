// Field-of-view visibility, first pass (issue #158): which structures a person can see at the current scale. Pure: no DOM,
// no network. The label table and its scale rules come from models/fov_labels.json (written by `python -m hwseg.fov
// labels-json` from src/hwseg/fov/labels.py; docs/models/FOV-LABELS.md). A label passes its scale rule when the pixel size
// (micrometers per CSS pixel) is at most max_um_per_px and the field of view (micrometers along the shorter side) is at
// least min_fov_um. The rule says a structure *could* be seen at this scale; whether it is in view needs the image. When a
// model has run on the view, its output checks the content (tissue, white matter, cortical bands, cells); otherwise the
// line says the answer is by scale only. The trained visibility CNN (ONNX) is not wired in: its weights are not hosted.

/** True when the label's scale rule allows it at this pixel size and field of view. */
export function scaleVisible(label, umPerPx, fovUm) {
  const max = label.max_um_per_px == null ? Infinity : label.max_um_per_px;
  return umPerPx <= max && fovUm >= label.min_fov_um;
}

/**
 * Pixel size and field of view of the viewer's cross-section panel from a Neuroglancer state: crossSectionScale is voxels of
 * x per CSS pixel and dimensions.x[0] the x voxel in meters. Null when the state cannot give them.
 */
export function viewScale(state, panel) {
  const dx = state && state.dimensions && state.dimensions.x && state.dimensions.x[0];
  const s = state && state.crossSectionScale;
  if (!(dx > 0) || !(s > 0) || !panel || !(panel.width > 0) || !(panel.height > 0)) return null;
  const umPerPx = s * dx * 1e6;
  return { umPerPx, fovUm: umPerPx * Math.min(panel.width, panel.height) };
}

const sum = (a) => a.reduce((x, y) => x + y, 0);

/**
 * Content evidence from the last model run on this view (the shell's hook.last): tissue, white matter, cortex and cells
 * shares where the model gives them. Null when there is no usable run.
 */
export function contentFromRun(last) {
  if (!last) return null;
  if (last.hregions && Array.isArray(last.counts)) {
    const c = last.counts, n = sum(c) || 1;
    return { tissue: sum(c.slice(1)) / n, wm: (c[7] || 0) / n, cortex: sum(c.slice(1, 7)) / n, level: last.level };
  }
  if (last.regions) return { tissue: last.tissuePct / 100, wm: last.wmPct / 100, level: last.level };
  if (typeof last.n === 'number' && /cell|blob|nuclei|cellpose|stardist|cellfinder/i.test(String(last.model || ''))) return { cells: last.n, level: last.level };
  return null;
}

/**
 * Visible labels at this scale: { labels: [{ id, text, term }], basis: 'scale' | 'scale+model', unchecked: [text] }. Labels
 * that need the brain region (needs_region: brain, hemisphere, brainstem, cerebellum, striatum) are never claimed here: the
 * browser has no region source, so they go to `unchecked` when their scale rule passes. With content from a model
 * run, labels the run contradicts are dropped (no tissue: only "nothing / background"; under 2 % white matter: no white
 * matter; cortical bands under 2 %: no cortex, under 5 %: no laminae; no detections: no cells), and background is shown
 * when there is no tissue. Without it, background is never claimed (the scale alone cannot say a view is empty).
 */
export function visibleLabels(rules, { umPerPx, fovUm, content = null }) {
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
    }
    out.push(l);
  }
  return { labels: out.map((l) => ({ id: l.id, text: l.text, term: l.term })), basis: content ? 'scale+model' : 'scale', unchecked };
}

/** The text of the info line after "Visible": the label names, then how they were decided. */
export function visibleText(res) {
  const names = res.labels.length ? res.labels.map((l) => l.text).join(', ') : 'nothing at this scale';
  const how = res.basis === 'scale' ? 'by scale only; run a model to check the content' : 'by scale and the last model run';
  return `${names} (${how}${res.unchecked && res.unchecked.length ? '; brain regions not checked' : ''})`;
}

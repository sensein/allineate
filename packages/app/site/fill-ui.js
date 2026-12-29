// How the annotations are filled on screen, below "Regions" in the Display panel: a view of them, never a change of a shape or a file.
// With the fill off a cut-out has a red outline, as while it is drawn, because the hole it leaves cannot be seen then.
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  e.append(...kids);
  return e;
}

export const FILL_START = Object.freeze({ on: true, alpha: 55 });
/** the choice of a link or a project file; `old`: the one opacity that a link of before had for results and annotations */
export function readFill(x, old) {
  const o = x && typeof x === 'object' && !Array.isArray(x) ? x : {}, pct = (v) => (/^\d{1,3}$/.test(String(v)) && +v <= 100 ? +v : null);
  return { on: o.on !== false, alpha: pct(o.alpha) ?? pct(old) ?? FILL_START.alpha };
}

/** `o.root`: the Display panel; `o.trace()`: the annotations of the viewer, or null; `o.tell(text)`: a line for the person */
export function installFill(o) {
  let now = { ...FILL_START }, shown = null;
  const on = el('input', { type: 'checkbox', id: 'annots-fill' }), alpha = el('input', { type: 'range', id: 'annots-alpha', min: 10, max: 100, 'aria-label': 'Opacity of the fill of annotations' });
  const why = el('p', { class: 'note', id: 'annots-note' });
  const row = el('div', { id: 'annots', hidden: '' }, el('div', { class: 'ci-bar' }, el('b', {}, 'Annotations'), el('label', { title: 'Show or hide the fill of all annotations (Shift + H). The shapes stay as they are' }, on, ' Fill'), el('label', {}, 'Opacity ', alpha)), why);
  o.root.append(row);
  document.head.append(el('style', {}, `
#annots { margin-top:8px; padding-top:6px; border-top:1px solid var(--line, #8884); } #annots[hidden], #annots-note:empty { display:none; }
#annots .ci-bar { gap:4px 12px; } #annots b { font-size:12.5px; } #annots input[type=range] { width:110px; margin:0; vertical-align:middle; }
@media (pointer:coarse) { #annots .ci-bar label { min-height:44px; } #annots input[type=range] { height:44px; } }`));
  function render() {
    const t = o.trace(), n = t ? t.filled() : null; row.hidden = !(n && n.shapes + n.loose);
    on.checked = now.on; alpha.disabled = !now.on; if (document.activeElement !== alpha) alpha.value = String(now.alpha);
    const text = now.on || !n ? '' : [n.cuts ? 'Cut-outs have a red outline.' : '', n.loose ? 'Labels of a file that have no outline are not shown.' : ''].filter(Boolean).join(' '); if (why.textContent !== text) why.textContent = text;
  }
  function apply() { const t = o.trace(); if (t) { t.setFillShown(now.on, now.alpha / 100); shown = t; } render(); }
  on.onchange = () => { now = { ...now, on: on.checked }; apply(); if (why.textContent) why.scrollIntoView({ block: 'nearest' }); };
  alpha.oninput = () => { now = { ...now, alpha: +alpha.value }; apply(); };
  setInterval(() => { if (o.trace() && o.trace() !== shown) apply(); else render(); }, 400);
  return {
    state: () => ({ ...now }),
    restore(x, old) { now = readFill(x, old); apply(); },
    toggle() { if (row.hidden) return o.tell('There are no annotations here yet.'); now = { ...now, on: !now.on }; apply(); o.tell(now.on ? 'The fill is shown.' : 'Only the outlines are shown. Shift + H shows the fill again.'); },
  };
}

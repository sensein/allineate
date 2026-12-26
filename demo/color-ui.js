// The Channels panel (#374): the same controls for every image, a slab with its stains, a color slide, an MRI, an X-ray volume or separate
// channels. Always there: show, color, black and white point, gamma, "Auto" and "Reset"; "More" holds the rest, the color around the image and
// the results of models. The values are the shader controls of the image layers (packages/core/src/color.ts, gray.ts, and for the stains of a
// slab packages/app/src/channels.ts), so links and project files carry them. A stack of color images keeps them per contrast: the panel acts
// on the contrast of the image on screen, and names it. Of images that are open together it acts on the first, or on the one chosen with
// "Adjust". Docs: docs/user/CHANNELS.md.
import { applyPreset, countsAt, isShown, LOG_TRACK, openedDisplay, paletteColor, setBlend, setDisplay, setOverlay, setShown, showOnly, STAIN_NOTES } from './channels.js';
import { apartName, besideName, COLOR_DEFAULT, COLOR_GRAYS, COLOR_RANGE, colorDisplay, colorSetName, colorSetOf, contrastsOf, FILE_CHANNELS_MAX, GRAY_RANGE, grayDisplay, grayTrack, isAsStored, isColorShader, isColorStack, isGrayShader, withColorDisplay, withGrayDisplay, withGrayOpened } from './core.js';

const CSS = `
#chanpanel .ch-grid { display:grid; gap:1px 6px; align-items:center; margin-top:4px; font-size:11.5px; color:var(--muted); }
#chanpanel .ch-grid input[type=range] { width:100%; margin:0; }
#chanpanel .ch-grid output { font:11px ui-monospace, monospace; text-align:right; }
#chanpanel button.on { background:var(--accent); color:#fff; border-color:var(--accent); }
#chanpanel .ci-res { display:flex; align-items:center; gap:6px; margin-top:5px; font-size:12px; }
#chanpanel .ci-res input[type=checkbox] { width:auto; margin:0; } #chanpanel .ci-res input[type=range] { width:90px; margin:0; }
#chanpanel .ci-res span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
#chanpanel :is(.ci-bar, .ci-hd) { display:flex; gap:4px 6px; align-items:center; margin-top:6px; font-size:12.5px; }
#chanpanel .ci-bar { flex-wrap:wrap; }
#chanpanel :is(.ci-bar, .ci-hd) :is(button, select, input[type=color]) { width:auto; margin:0; padding:2px 8px; font-size:12px; }
#chanpanel :is(.ci-bar, .ci-hd) input[type=color] { width:30px; height:24px; padding:0 1px; flex:none; }
#chanpanel .ci-bar label { display:inline-flex; gap:4px; align-items:center; margin:0; color:var(--ink); font-size:12.5px; }
#chanpanel :is(.ci-bar, .ci-hd) input[type=checkbox] { width:auto; margin:0; flex:none; }
#chanpanel .ci-hd .ci-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:600; color:var(--ink); }
#chanpanel .ci-hd button.ci-name { text-align:left; background:none; border-color:transparent; padding:2px 0; font-size:12.5px; }
#chanpanel .ci-name span { font-weight:400; color:var(--muted); }
#chanpanel .ci-act button { flex:1; }
#chanpanel #ci-of { font-weight:600; font-size:12.5px; margin-top:6px; }
#chanpanel #ci .ch-grid { grid-template-columns:72px minmax(0, 1fr) 52px 46px; }
#chanpanel #ci .ch-grid input[type=text] { width:100%; box-sizing:border-box; margin:0; padding:1px 4px; font-size:11.5px; text-align:right; }
#chanpanel #ci .ch-grid output { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
#chanpanel #ci-more > summary { cursor:pointer; font-weight:600; font-size:12.5px; margin-top:6px; }
#chanpanel .ci-why { color:var(--muted); font-size:11.5px; }
#chanpanel #ci [hidden], #chanpanel #ci[hidden] { display:none; }
#darknote { position:absolute; left:50%; transform:translateX(-50%); top:34px; width:max-content; max-width:calc(100% - 40px); box-sizing:border-box; margin:0; padding:5px 10px;
  border:1px solid #777; border-radius:8px; background:rgba(20,21,26,.95); color:#eee; font-size:13px; z-index:5; }
#darknote[hidden], #imagenote:not([hidden]) ~ #darknote { display:none; }
#darknote button { width:auto; margin:0 0 0 8px; padding:1px 8px; }
`;
const part = (v) => `${+(v * 100).toFixed(1)}%`, signed = (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`;
/** the sliders: key, name, how a value reads, and what a number that is typed in is divided by; the last three are behind "More" */
const SLIDERS = [['black', 'Black point', part, 100], ['white', 'White point', part, 100], ['gamma', 'Gamma', (v) => v.toFixed(2), 1], ['saturation', 'Saturation', part, 100], ['brightness', 'Brightness', signed, 100], ['contrast', 'Contrast', (v) => `× ${v.toFixed(2)}`, 1], ['opacity', 'Opacity', (v) => `${Math.round(v * 100)}%`, 100]];
const POINTS = ['black', 'white'], BEHIND = ['brightness', 'contrast', 'opacity'], PRESETS = [['gray', 'Gray'], ['fire', 'Fire'], ['red-green', 'Red-green'], ['composite', 'Composite']];
const GROUND_KEY = 'allineate.background', MORE_KEY = 'allineate.display.more';      // kept for the tab, and in the browser
const GROUNDS = [['#000000', 'Black'], ['#808080', 'Gray'], ['#ffffff', 'White']];
const plainName = (im) => im.name.replace(/\.ome\.zarr$/, '');
const GAP = 0.004;                                                              // black point and white point do not meet
const NEUTRAL = { brightness: 0, contrast: 1 };
const OPACITY = [0, 1, 0.01], SETS = 'What the views show is chosen above the image. Choose "Channels" there to use this.';
const whole = (dtype) => dtype !== 'float32', number = (v, dtype) => (whole(dtype) ? Math.round(v).toLocaleString('en-US') : v.toLocaleString('en-US', { maximumSignificantDigits: 4 }));
/** an element with attributes (strings) and children (elements or text, never parsed as markup) */
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  e.append(...kids);
  return e;
}

/** o.root: the <details> of the panel; o.main: where the image is; o.hook(): the Neuroglancer page's window.__hwNg; o.image(): the opened image on
 * screen, or null; o.slab(): the stains of the slab on screen (channels-ui.js), or null; o.sets(): several views show the stains (#306);
 * o.plane(): the plane of an opened image; o.log(message, kind) */
export function installColor(o) {
  document.head.append(el('style', {}, CSS));
  const auto = el('button', { type: 'button', id: 'ci-auto', title: 'Sets the black and the white point from the part of the image in view' }, 'Auto');
  const reset = el('button', { type: 'button', id: 'ci-reset', title: 'Shows it as the image opened' }, 'Reset');
  const gray = el('select', { id: 'ci-gray', title: 'Shows one of the colors in gray' }, ...COLOR_GRAYS.map((t, i) => el('option', { value: i }, i ? t : 'Off')));
  const invert = el('input', { type: 'checkbox', id: 'ci-invert' }), needs = el('span', { class: 'ci-why' }, 'needs gray');
  const grays = el('div', { class: 'ci-bar', id: 'ci-grays' }, el('label', {}, 'Gray ', gray), el('label', {}, invert, 'Invert'), needs);
  const rows = SLIDERS.map(([k, label, text, per]) => {
    const input = el('input', { type: 'range', id: `ci-${k}`, title: label, 'aria-label': label }), typed = el('input', { type: 'text', inputmode: 'decimal', id: `ci-${k}-v`, 'aria-label': `${label}, number` });
    input.oninput = () => slide(k, +input.value);
    typed.onchange = () => { const v = parseFloat(typed.value.replace(/[^0-9.+-]/g, '')); typed.blur(); if (Number.isFinite(v)) slide(k, Math.min(+input.max, Math.max(+input.min, v / per))); else render(); };
    return { k, input, typed, text, stored: el('output', { id: `ci-${k}-stored`, title: 'the stored value' }), label: el('span', {}, label) };
  }), row = (k) => rows.find((r) => r.k === k), grid = (all) => el('div', { class: 'ch-grid' }, ...all.flatMap((r) => [r.label, r.input, r.typed, r.stored]));
  const said = el('p', { class: 'note', id: 'ci-status', role: 'status' }), of = el('div', { id: 'ci-of' }), other = el('p', { class: 'note', id: 'ci-other', hidden: '' });
  const set = el('div', { id: 'ci-set' }, grid(rows.filter((r) => !BEHIND.includes(r.k))), grays, el('div', { class: 'ci-bar ci-act' }, auto, reset), said), list = el('div', { id: 'ci-rows' }, set);
  const luts = PRESETS.map(([p, t]) => { const b = el('button', { type: 'button', 'data-preset': p }, t); b.onclick = () => preset(p); return b; }), two = el('span', { class: 'ci-why' }, 'the last two need two channels');
  const colors = el('div', { class: 'ci-bar', id: 'ci-colors', role: 'group', 'aria-label': 'Colors' }, el('span', {}, 'Colors'), ...luts, two);
  const add = el('input', { type: 'checkbox', id: 'ci-add' }), one = el('span', { class: 'ci-why' }, 'one channel is shown');
  const adds = el('div', { class: 'ci-bar', id: 'ci-adds', title: 'Off: each channel covers the ones before it' }, el('label', {}, add, 'Add the channels up'), one), results = el('div', { id: 'ci-results' });
  const color = el('input', { type: 'color', id: 'bg-color', title: 'Another color', 'aria-label': 'Another background color' });
  const grounds = GROUNDS.map(([c, t]) => { const b = el('button', { type: 'button', 'data-ground': c }, t); b.onclick = () => ground(c); return b; });
  color.oninput = () => ground(color.value);
  const around = el('div', { class: 'ci-bar', id: 'bgrow', role: 'group', 'aria-label': 'Background' }, el('span', {}, 'Background'), ...grounds, color);
  const whose = el('p', { class: 'note' }), behind = el('div', {}, whose, grid(rows.filter((r) => BEHIND.includes(r.k))), colors, adds), more = el('details', { id: 'ci-more' }, el('summary', {}, 'More'), behind, around, results);
  try { more.open = localStorage.getItem(MORE_KEY) === '1'; } catch (e) { /* no storage: closed */ }
  more.ontoggle = () => { try { localStorage.setItem(MORE_KEY, more.open ? '1' : '0'); } catch (e) { /* no storage: for this page only */ } };
  o.root.append(el('summary', { style: 'cursor:pointer;font-weight:600' }, 'Channels ', el('span', { id: 'ch-sum', style: 'font-weight:400;color:var(--muted)' })),
    el('div', { id: 'ci' }, other, of, list, more, el('p', { class: 'note' }, 'Only the picture changes, never the data.')));
  const text = el('span'), brighten = el('button', { type: 'button', id: 'dark-fix' }, 'Brighten it'), away = el('button', { type: 'button', id: 'dark-no', title: 'Leave it as it is', 'aria-label': 'Leave it as it is' }, '×');
  const dark = el('p', { id: 'darknote', role: 'status', hidden: '' }, text, brighten, away); o.main.append(dark);

  let opened = '';                                                              // the image the lines of the panel are about
  let view = null;                                                              // what the panel acts on: { h, id, rows, row, gap, step, stored }, for an opened image { im, beside, z }, for a color image { set }, for a slab { slab, state }
  let dragging = false, busy = false;
  const kept = () => { try { const c = sessionStorage.getItem(GROUND_KEY); return /^#[0-9a-f]{6}$/i.test(c || '') ? c : null; } catch (e) { return null; } };
  const hook = () => { const h = o.hook(); return h && h.ready && h.core && h.colorLook ? h : null; };
  const openOf = (im) => [im.id, ...(im.beside || []).map((b) => b.zarr.zarr)].join();   // the same first image with others beside it is another view
  let chosen = { open: '', beside: -1 };                                          // of images that are open together: the one that the person adjusts; -1: the first
  let picked = '', before = null;                                                 // the channel whose settings are open; which ones "Only" switched off
  /** the image that the panel is about */
  function aim() {
    const im = o.image(), b = im && im.beside && chosen.open === openOf(im) ? im.beside[chosen.beside] : null;
    return b ? { im: { ...b, id: `${im.id}+${chosen.beside}`, shape: 'plane' }, beside: chosen.beside } : { im, beside: -1 };
  }
  function look() {
    const h = hook(), slab = o.slab(), { im, beside } = slab ? { im: null } : aim(), key = slab ? 'slab' : im ? im.id : ''; view = null; if (key !== opened) { opened = key; said.textContent = ''; before = null; picked = ''; }
    if (h && slab) return void lookSlab(h, slab); if (!h || !im) return;
    const layers = new Map(h.core.layers().filter((l) => l.type === 'image').map((l) => [l.name, l])), layerOf = (c) => layers.get(beside < 0 ? apartName(c) : besideName(beside, c)), z = Math.max(0, Math.min(im.size[0] - 1, o.plane()));
    if (im.rgb && !im.apart) {
      const l = layerOf(0); if (!l || !isColorShader(l.shader)) return;
      const at = isColorStack(im) ? z : 0, slot = colorSetOf(im, at), named = contrastsOf(im).length > 1, r = { key: '', layer: l.name, shown: l.visible !== false, controls: l.shaderControls || {}, display: colorDisplay(l.shaderControls || {}, slot), name: named ? colorSetName(im, slot) : plainName(im), of: named ? 'for all images of this contrast' : isColorStack(im) ? 'for all images' : '' };
      view = { h, id: im.id, im, beside, z: at, set: slot, rows: [r], row: r, gap: GAP, step: COLOR_RANGE.black[2], stored: (v) => number(v * (/16/.test(im.dtype) ? 65535 : 255)) }; return;
    }
    if (h.openedAs(beside) === undefined) return;                                // its brightness is being read
    const n = Math.min(im.channels.length, FILE_CHANNELS_MAX), all = im.channels.slice(0, n).flatMap((c, i) => {
      const l = layerOf(im.apart ? i : 0); if (!l || !isGrayShader(l.shader)) return [];
      const at = im.apart ? { channel: 0, channels: 1 } : { channel: i, channels: n }, controls = l.shaderControls || {}, display = grayDisplay(controls, at, im.dtype);
      return [{ key: String(i), channel: i, layer: l.name, at, controls, display, track: grayTrack(controls, at, im.dtype), shown: l.visible !== false && display.show, swatch: true, name: n > 1 ? c.name : plainName(im), of: '' }];
    }), row = all.find((r) => r.key === picked) || all[0];
    if (row) { const span = row.track[1] - row.track[0], one = whole(im.dtype) ? 1 : 0; view = { h, id: im.id, im, beside, z, rows: all, row, gap: Math.max(GAP * span, one), step: Math.max(0.001, one / span), stored: (v) => number(v, im.dtype) }; }
  }
  /** the stains of a slab: those in the view, and those that can be added (`away`). Black and white point are on a log scale */
  function lookSlab(h, slab) {
    const { state } = slab; if (!state || !state.channels.length) return; const offered = slab.offered(), place = (r) => { const i = offered.indexOf(r.name); return i < 0 ? offered.length : i; }, several = state.channels.length > 1;
    const here = state.channels.map((c) => ({ key: c.layer, layer: c.layer, name: c.stain || c.layer, of: STAIN_NOTES[c.stain] || '', shown: isShown(state, c), swatch: c.kind !== 'custom', track: LOG_TRACK,
      display: { ...(c.kind === 'custom' ? {} : { color: c.color, fire: c.lut === 'fire', black: c.lo, white: c.hi, gamma: c.gamma, brightness: c.brightness, contrast: c.contrast }), ...(several ? { opacity: c.opacity } : {}) } }));
    const away = offered.filter((s) => !here.some((r) => r.name === s)).map((s) => ({ key: `+${s}`, name: s, of: STAIN_NOTES[s] || '', shown: false, away: true, display: {} }));
    view = { h, id: 'slab', slab, state, rows: [...here, ...away].sort((a, b) => place(a) - place(b)), row: here.find((r) => r.key === picked) || here[0], gap: 0.05, step: 0.001, stored: (v) => number(countsAt(v)) };
  }
  const isColor = (v) => v.set !== undefined;
  const patch = (layer, change) => { view.h.core.patchLayer(layer, change); };
  const change = (f) => { view.slab.edit(f); look(); render(); };                 // of a slab: its state (channels.js)
  const forSlab = ({ black, white, fire, ...rest }) => ({ ...rest, ...(black === undefined ? {} : { lo: black }), ...(white === undefined ? {} : { hi: white }), ...(fire === undefined ? {} : { lut: fire ? 'fire' : 'color' }) });
  const put = (now, slot = view.set) => {
    const { slab, row: r, im } = view; if (slab) return change((s) => setDisplay(s, r.layer, forSlab(now)));
    patch(r.layer, { shaderControls: isColor(view) ? withColorDisplay(r.controls, now, slot) : withGrayDisplay(r.controls, now, r.at, im.dtype) }); look(); render();
  };
  const edit = (change) => { look(); if (!view) return; said.textContent = ''; put(change); };
  /** a slider was moved; black and white point are parts of the way from the lowest to the highest value */
  function slide(k, v) {
    look(); if (!view) return; if (!POINTS.includes(k)) return edit({ [k]: v });
    const [lo, hi] = view.row.track || [0, 1], span = hi - lo, { gap } = view; let { black, white } = { ...view.row.display, [k]: lo + v * span };
    if (white - black < gap) { if (k === 'white') black = Math.max(lo, white - gap); else white = Math.min(hi, black + gap); }
    if (white - black < gap) { black = Math.min(black, hi - gap); white = Math.max(white, lo + gap); }
    edit({ black, white });
  }
  /** changes the rows of an opened image, each its own: `show` and what `put` takes */
  const all = (list) => {
    const { rows: rs, im } = view, first = rs[0];
    if (first.at && first.at.channels > 1) patch(first.layer, { visible: true, shaderControls: rs.reduce((c, r, i) => withGrayDisplay(c, list[i], r.at, im.dtype), first.controls) });
    else rs.forEach((r, i) => { const { show, ...rest } = list[i]; if (show !== undefined && show !== r.shown) patch(r.layer, { visible: show }); if (Object.keys(rest).length) patch(r.layer, { shaderControls: withGrayDisplay(r.controls, rest, r.at, im.dtype) }); });
    look(); render();
  };
  function show(i, on) {
    look(); const r = view && view.rows[i]; if (!r) return; before = null; if (r.away) return void view.slab.add(r.name);
    if (view.slab) change((s) => setShown(s, r.layer, on)); else all(view.rows.map((q, k) => ({ show: k === i ? on : q.shown })));
  }
  const alone = (i) => view.rows.every((r, k) => r.shown === (k === i));
  function only(i) {
    look(); if (!view || !view.rows[i]) return; const now = view.rows.map((r) => r.shown), { key, layer } = view.rows[i]; if (view.slab) { picked = key; return change((s) => showOnly(s, layer)); }
    if (alone(i)) { const back = before && before.length === now.length ? before : now.map(() => true); before = null; all(back.map((on) => ({ show: on }))); }
    else { if (!before) before = now; picked = key; all(now.map((_, k) => ({ show: k === i }))); }
  }
  /** how a row was shown when the image opened; undefined: not known */
  function start(r) {
    if (isColor(view)) return COLOR_DEFAULT; if (view.slab) { const { lut, lo, hi, ...d } = openedDisplay(view.state, r.layer); return { ...d, black: lo, white: hi, fire: lut === 'fire' }; }
    const was = view.h.openedAs(view.beside); return was ? grayDisplay(was[view.im.apart ? r.channel : 0], r.at, view.im.dtype) : undefined;
  }
  /** gray and fire: the channel whose settings are open, alone. Red-green: the first two. Composite: all, each in its color */
  function preset(p) {
    look(); if (!view) return; said.textContent = ''; before = null; const { rows: rs, row: r } = view, single = p === 'gray' || p === 'fire';
    if (view.slab) return change((s) => applyPreset(s, p, r.layer)); if (rs.length < 2) return put({ fire: p === 'fire', color: '#ffffff' });
    all(rs.map((q, i) => (single ? { show: q === r, ...(q === r ? { fire: p === 'fire', color: '#ffffff' } : {}) } : p === 'composite' ? { show: true, fire: false, color: start(q)?.color || paletteColor(i) } : i < 2 ? { show: true, fire: false, color: i ? '#00ff00' : '#ff0000' } : { show: false })));
  }
  add.onchange = () => { look(); if (view && view.slab) change((s) => setBlend(s, add.checked ? 'additive' : 'default')); };
  const say = (t, error = false) => { said.textContent = t; said.style.color = error ? '#d33' : ''; };
  /** reads the image for a button; `use` gets what was read, unless another image was opened meanwhile */
  async function read(what, use) {
    const v = view; say('Reading the image…'); busy = true; render();
    try {
      const r = await what(v); busy = false; look(); if (!view || view.id !== v.id || view.h !== v.h) return;
      const mine = isColor(v) ? view.row : view.rows.find((q) => q.key === v.row.key); if (!mine) return; view.row = mine;
      if (!r) return say('There is no image in view.', true);
      say(''); use(r);
    } catch (e) { say(`The image could not be read: ${e.message}`, true); o.log(`automatic brightness: ${e.message}`, 'error'); } finally { busy = false; render(); }
  }
  /** black and white point of plane `z` from its pixels: those in view, or all of them. Of a slab also gamma, for the stain in view */
  const fit = (z, full) => read((v) => (isColor(v) ? v.h.colorLook({ plane: z, gray: colorDisplay(v.row.controls, colorSetOf(v.im, z)).gray, whole: full, beside: v.beside }) : v.slab ? v.slab.measure(v.row.layer).then((w) => w && { black: w.lo, white: w.hi, gamma: w.gamma }) : v.h.grayLook({ plane: z, beside: v.beside, channel: v.row.channel }).then((w) => w && { black: w[0], white: w[1], gamma: 1 })),
    ({ black, white, gamma }) => put({ ...NEUTRAL, black, white, gamma }, isColor(view) ? colorSetOf(view.im, z) : undefined));
  auto.onclick = () => { look(); if (view) fit(view.z, false); };
  const back = (was) => { const { row: r, im } = view; if (r.shown === false) patch(r.layer, { visible: true }); patch(r.layer, { shaderControls: withGrayOpened(r.controls, was[im.apart ? r.channel : 0], r.at) }); look(); render(); };
  reset.onclick = () => { look(); if (!view) return; said.textContent = ''; if (view.slab) { const { layer, shown } = view.row; return change((s) => { const now = shown ? s : setShown(s, layer, true); return setDisplay(now, layer, openedDisplay(now, layer)); }); } if (isColor(view)) { if (!view.row.shown) patch(view.row.layer, { visible: true }); put(null); return; } const was = view.h.openedAs(view.beside); if (was) back(was); else read((v) => v.h.measureOpened(v.beside), back); };
  gray.onchange = () => edit({ gray: +gray.value, ...(+gray.value ? {} : { invert: 0 }) });
  invert.onchange = () => edit({ invert: invert.checked ? 1 : 0 });
  function ground(c) { const h = hook(); if (h) { h.background(c); try { sessionStorage.setItem(GROUND_KEY, c); } catch (e) { /* no storage: for this image only */ } render(); } }

  // ---- an image that is dark over most of its tissue: a line at the image offers "Auto", once per contrast
  const left = new Set(), fixed = new Set(), looks = new Map();                 // contrasts to leave as they are, those brightened here, and what was found per plane
  let noted = null;
  const keyOf = (im, slot) => `${im.id}|${slot}`;
  function findDark() {
    noted = null; if (!view || !isColor(view)) return;
    const { h, im, z } = view, v = h.views && h.views.on ? h.views.info() : null, planes = v && v.on ? [z, ...v.views.map((q) => q.plane)] : [z];
    for (const p of new Set(planes)) {
      const slot = colorSetOf(im, p), id = `${im.id}|${p}`; const key = keyOf(im, slot); if (left.has(key)) continue;
      if (!isAsStored(colorDisplay(view.row.controls, slot))) { if (!fixed.has(key)) continue; noted = { im, plane: p, set: slot, here: p === z, bright: true }; return; }
      if (!looks.has(id)) { if (h.imageState() !== 'shown') continue; looks.set(id, null); h.colorLook({ plane: p, whole: true, beside: view.beside }).then((r) => looks.set(id, r), () => {}); }
      if (looks.get(id)?.dark) { noted = { im, plane: p, set: slot, here: p === z }; return; }
    }
  }
  brighten.onclick = async () => {
    const q = noted; if (!q) return; look();
    if (view && isColor(view)) { if (q.bright) put(null, q.set); else { fixed.add(keyOf(q.im, q.set)); await fit(q.plane, !q.here); } }
    tick();
  };
  away.onclick = () => { if (noted) left.add(keyOf(noted.im, noted.set)); tick(); };

  // ---- the page
  /** the lines that name what is shown, made again when they are others: a switch, a color, the name, and with several channels "Only" */
  let heads = [], made = '';
  function lines() {
    const sig = view ? JSON.stringify([view.id, isColor(view), ...view.rows.map((r) => [r.key, r.name, !!r.swatch])]) : ''; if (sig === made) return; made = sig;
    for (const q of heads) q.line.remove();
    heads = !view ? [] : view.rows.map((r, i) => {
      const on = el('input', { type: 'checkbox' }), many = view.rows.length > 1, swatch = el('input', { type: 'color', title: 'Color' }), name = el(many ? 'button' : 'span', { class: 'ci-name', ...(many ? { type: 'button' } : {}) }), single = el('button', { type: 'button', title: 'Shows this one alone, and all again' }, 'Only');
      on.onchange = () => show(i, on.checked); name.onclick = () => { if (many && !r.away) { picked = r.key; said.textContent = ''; look(); render(); } }; single.onclick = () => only(i);
      swatch.oninput = () => { look(); if (!view || !view.rows[i]) return; view.row = view.rows[i]; put({ color: swatch.value, fire: false }); };
      const tag = view.slab ? r.name : r.channel; if (tag !== undefined) on.dataset.show = swatch.dataset.color = single.dataset.only = tag; swatch.hidden = !r.swatch; name.disabled = !!r.away;
      return { on, swatch, name, single, line: el('div', { class: 'ci-hd' }, on, swatch, name, ...(many && !r.away ? [single] : [])) };
    });
    list.replaceChildren(...heads.map((q) => q.line), set);
  }
  /** the results of models on this slab, each with its opacity; none: the row is not there */
  let resultsKey = '';
  function renderResults() {
    const l = view && view.slab ? view.state.overlays : [], key = JSON.stringify(l.map((r) => r.layer));
    if (key !== resultsKey) {
      resultsKey = key; results.replaceChildren(...(l.length ? [el('p', { class: 'note' }, 'Results of models')] : []), ...l.map((r) => {
        const on = el('input', { type: 'checkbox', 'aria-label': `Show ${r.layer}` }), op = el('input', { type: 'range', min: 0, max: 1, step: 0.01, title: 'Opacity', 'aria-label': `Opacity of ${r.layer}` }), set1 = (to) => { look(); if (view && view.slab) change((s) => setOverlay(s, r.layer, to)); };
        on.onchange = () => set1({ visible: on.checked }); op.oninput = () => set1({ opacity: +op.value }); return el('div', { class: 'ci-res', 'data-result': r.layer }, on, el('span', { title: r.layer }, r.layer), op, el('output'));
      }));
    }
    l.forEach((r, i) => { const [on, , op, out] = results.children[i + 1].children; setVal(on, r.visible); setVal(op, r.opacity); tell(out, `${Math.round(r.opacity * 100)}%`); });
  }
  const setVal = (e, v) => { if (document.activeElement === e && (dragging || e.type === 'color' || e.type === 'text')) return; if (e.type === 'checkbox') e.checked = !!v; else if (e.value !== String(v)) e.value = String(v); };
  const tell = (e, t) => { if (e.textContent !== t) e.textContent = t; }, press = (b, on) => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); };
  function render() {
    const h = hook(), im = o.image(), several = !!(im && im.beside && im.beside.length), waits = !!(view && view.slab && o.sets());
    other.hidden = !!view && !waits; list.hidden = behind.hidden = !view; lines(); renderResults();
    if (waits) tell(other, SETS); else if (!view) tell(other, im && h && (aim().im.rgb || h.openedAs(aim().beside) !== undefined) ? 'This image is drawn in a way of its own. Its settings are in the panel of the viewer: right-click the name of the layer.' : im || h ? 'The image is loading.' : 'No image is on screen yet.');
    of.hidden = !view || !several || view.rows.length < 2; if (view && im) tell(of, plainName(view.im));
    if (view) {
      const { row: now } = view, d = now.display, mine = isColor(view), many = view.rows.length > 1, i = view.rows.indexOf(now), [lo, hi] = now.track || [0, 1], shown = view.rows.filter((r) => r.shown);
      tell(o.root.querySelector('#ch-sum'), view.slab ? (many ? `· ${shown.map((r) => r.name).join(' + ') || 'none'}` : '') : mine && contrastsOf(view.im).length > 1 ? `· ${now.name}` : '');
      heads.forEach((q, k) => {
        const r = view.rows[k]; setVal(q.on, r.shown); if (r.swatch) setVal(q.swatch, r.display.color); q.on.setAttribute('aria-label', `Show ${r.name}`); q.swatch.setAttribute('aria-label', `Color of ${r.name}`); q.name.title = r.away ? 'Tick it to add it' : several ? `${r.name}: "Adjust" in the list "Images" chooses the image` : r.layer && view.slab ? r.layer : r.name;
        const t = `${r.name} ${r.of}`; if (q.name.dataset.is !== t) { q.name.dataset.is = t; q.name.replaceChildren(r.name, ...(r.of ? [el('span', {}, ` ${r.of}`)] : [])); } q.on.disabled = q.single.disabled = waits;
        if (many && !r.away) { q.name.setAttribute('aria-expanded', String(k === i)); press(q.single, alone(k)); }
      });
      if (set.previousElementSibling !== heads[i].line) heads[i].line.after(set);
      for (const r of rows) {
        const point = POINTS.includes(r.k), off = d[r.k] === undefined, v = point ? Math.min(1, (d[r.k] - lo) / (hi - lo || 1)) : d[r.k], [min, max, step] = point ? [0, 1, view.step] : r.k === 'opacity' ? OPACITY : (mine ? COLOR_RANGE : GRAY_RANGE)[r.k] || [];
        r.label.hidden = r.input.hidden = r.typed.hidden = r.stored.hidden = off || (r.k === 'saturation' && d.gray > 0); if (off) continue;
        for (const [k, q] of [['min', min], ['max', max], ['step', step]]) if (r.input[k] !== String(q)) r.input[k] = String(q);
        setVal(r.input, v); setVal(r.typed, r.text(v)); tell(r.stored, point ? view.stored(d[r.k]) : ''); r.input.disabled = r.typed.disabled = r.k === 'opacity' && waits;
      }
      grays.hidden = !mine; if (mine) { setVal(gray, d.gray); setVal(invert, d.invert); invert.disabled = !d.gray; needs.hidden = d.gray > 0; }
      const pair = view.rows.filter((r) => !r.away).length > 1; colors.hidden = mine || !now.swatch; two.hidden = !many || pair;
      luts.forEach((b, k) => { b.hidden = k > 1 && !many; b.disabled = waits || (k > 1 && !pair); press(b, !many && k < 2 && !!d.fire === (k === 1) && (d.fire || d.color === '#ffffff')); });
      adds.hidden = !view.slab || !many; if (view.slab) setVal(add, view.state.blend === 'additive'); one.hidden = shown.length > 1; add.disabled = waits || shown.length < 2;
      whose.hidden = !many; tell(whose, now.name); auto.disabled = busy || d.black === undefined; brighten.disabled = busy;
      const was = start(now); reset.disabled = busy || (now.shown && !!was && Object.keys(was).every((k) => d[k] === undefined || d[k] === was[k]));
    } else tell(o.root.querySelector('#ch-sum'), '');
    const c = h ? h.background() : null; for (const b of [...grounds, color]) b.disabled = !h;
    if (c) { setVal(color, c); for (const b of grounds) press(b, b.dataset.ground === c); }
  }
  function tick() {
    look(); findDark(); render();
    dark.hidden = !noted; dark.style.top = view?.h.views?.on ? '62px' : '';                                  // side by side: below the names of the views
    const name = noted && (colorSetName(noted.im, noted.set) || (o.image()?.beside?.length ? plainName(noted.im) : '')); const bright = !!noted?.bright;
    text.textContent = `${name ? `The ${name} image` : 'This image'} is ${bright ? 'brightened' : 'dark'}.`; brighten.textContent = bright ? 'Show as stored' : 'Brighten it'; away.title = bright ? 'Close' : 'Leave it as it is'; away.setAttribute('aria-label', away.title);
  }
  o.root.addEventListener('pointerdown', () => { dragging = true; });
  for (const e of ['pointerup', 'pointercancel']) window.addEventListener(e, () => { dragging = false; });
  setInterval(() => { if (document.visibilityState === 'visible') tick(); }, 400);
  return {
    /** the background chosen in this tab, for the state of the next image */
    ground() { const c = kept(); return c ? { crossSectionBackgroundColor: c, projectionBackgroundColor: c } : {}; },
    get view() { return view && { plane: view.z, set: view.set, display: view.row.display }; },
    /** a line under the buttons, for what the page does with the stains */
    say,
    /** the image, and its channel, that the panel acts on, by the name of the layer */
    choose(layer) {
      const im = o.image(); if (!im) return; const at = [im, ...(im.beside || [])].map((x, i) => x.channels.findIndex((_, c) => layer === (i ? besideName(i - 1, c) : apartName(c)))), i = at.findIndex((c) => c >= 0);
      chosen = { open: openOf(im), beside: i - 1 }; opened = aim().im.id; before = null; said.textContent = ''; picked = String(Math.max(0, at[i] || 0)); tick();
    },
    refresh: tick,
  };
}

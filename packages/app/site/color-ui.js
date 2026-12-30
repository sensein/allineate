// The panel with the viewing settings, the same for every image (#374): a slab with its stains, a color slide, an MRI, an X-ray volume or separate
// channels. Always there: show, color, black and white point, gamma, "Auto" and "Reset"; "More" holds the rest and the color around the
// image. The values are the shader controls of the image layers (packages/core/src/color.ts, gray.ts; for a slab packages/app/src/channels.ts,
// through channels-ui.js), so links and project files carry them. A stack of color images keeps them per contrast: the panel acts on the
// contrast of the image on screen, and names it. Of images that are open together it acts on the first, or on the one chosen with "Adjust".
// With views side by side (#547) it acts on what the chosen view shows: the stains, the MRI, the photo or another slab.
// A press on the color of a channel offers gray, fire and any color, the same for all of them; a color never shows or hides one (#549). "Distinct
// colors" is for all that are shown. "Reset" takes one channel back to what it was when the image opened, "Original" the colors of all of them.
// Docs: docs/user/CHANNELS.md.
import { apartName, besideName, COLOR_DEFAULT, COLOR_GRAYS, COLOR_RANGE, colorDisplay, colorSetName, colorSetOf, contrastsOf, FILE_CHANNELS_MAX, GRAY_RANGE, grayDisplay, grayTrack, isAsStored, isColorShader, isColorStack, isGrayShader, withColorDisplay, withGrayDisplay, withGrayOpened } from './core.js';
import { AUTO_SAYS } from './channels-ui.js';
import { colorName, CONTROL_RANGE, DISTINCT_COLORS, isShown, MOST_LOG } from './channels.js';

const DROPPER = 'M11 6.5 4.5 13v2.5H7L13.5 9M9.5 5l5.5 5.5M12.2 7.8l2.3-2.9a1.5 1.5 0 0 1 2.2 2.1l-2.9 2.4';
const CHECK = 'M4.5 10.5 8.5 14.5 15.5 6';
/** a sign on a color, white over black, so that it can be seen on any of them */
function sign(d) {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20'); svg.setAttribute('aria-hidden', 'true');
  for (const name of ['under', 'line']) { const p = document.createElementNS(NS, 'path'); p.setAttribute('class', name); p.setAttribute('d', d); svg.append(p); }
  return svg;
}
/** A color field that shows it is a picker: a dropper on it. */
function picker(input) {
  const box = document.createElement('span'); box.className = 'ci-any'; box.append(input, sign(DROPPER)); return box;
}
const CSS = `
#chanpanel :is(.ci-bar, .ci-hd) { display:flex; gap:4px 6px; align-items:center; margin-top:6px; font-size:12.5px; }
#chanpanel .ci-bar { flex-wrap:wrap; }
#chanpanel :is(.ci-bar, .ci-hd) :is(button, select, input[type=color]) { width:auto; margin:0; padding:2px 8px; font-size:12px; }
#chanpanel :is(.ci-bar, .ci-hd) input[type=color] { width:30px; height:24px; padding:0 1px; flex:none; }
#chanpanel .ci-any { position:relative; display:inline-flex; flex:none; }
#chanpanel .ci-any svg, #ci-colors [data-tint] svg { position:absolute; inset:0; width:16px; height:16px; margin:auto; pointer-events:none; fill:none; stroke:#fff; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; }
#chanpanel .ci-any { align-items:center; }
#chanpanel .ci-any svg { inset:0 7px 0 auto; margin:auto 0; }
#chanpanel :is(.ci-any, [data-tint]) .under { stroke:#000; stroke-width:4.4; }
#chanpanel .ci-bar label { display:inline-flex; gap:4px; align-items:center; margin:0; color:var(--ink); font-size:12.5px; }
#chanpanel :is(.ci-bar, .ci-hd) input[type=checkbox] { width:auto; margin:0; flex:none; }
#chanpanel .ci-hd .ci-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:600; color:var(--ink); }
#chanpanel .ci-hd button.ci-name { text-align:left; background:none; border-color:transparent; padding:2px 0; font-size:12.5px; }
#chanpanel .ci-name span { font-weight:400; color:var(--muted); }
#chanpanel .ci-act button { flex:1; }
#chanpanel .ci-hd button.ci-swatch { width:30px; height:24px; padding:0; flex:none; border:1px solid var(--line); box-shadow:inset 0 0 0 2px var(--card); }
#chanpanel #ci-colors { padding:6px; border:1px solid var(--line); border-radius:8px; }
#chanpanel #ci-colors button[data-tint] { position:relative; width:24px; height:24px; padding:0; }
#chanpanel #ci-colors button[data-tint]:not(.on) svg { display:none; }
#chanpanel #ci-colors :is(.ci-any, button[data-look]).on::before { content:'✓'; margin-right:4px; font-weight:700; }
#chanpanel #ci-colors button[data-tint].on { outline:2px solid var(--accent); outline-offset:1px; }
#chanpanel #ci-of { font-weight:600; font-size:12.5px; margin-top:6px; }
#chanpanel #ci .ch-grid { display:grid; grid-template-columns:72px minmax(0, 1fr) 52px 46px; gap:1px 6px; align-items:center; margin-top:4px; font-size:11.5px; color:var(--muted); }
#chanpanel #ci .ch-grid input[type=range] { width:100%; margin:0; }
#chanpanel #ci .ch-grid input[type=text] { width:100%; box-sizing:border-box; margin:0; padding:1px 4px; font-size:11.5px; text-align:right; }
#chanpanel #ci .ch-grid output { font:11px ui-monospace, monospace; text-align:right; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
#chanpanel #ci-more > summary { cursor:pointer; font-weight:600; font-size:12.5px; margin-top:6px; }
#chanpanel #ci-status:empty { display:none; }
#chanpanel button.on { background:var(--accent); color:#fff; border-color:var(--accent); }
#chanpanel .ci-why { color:var(--muted); font-size:11.5px; }
#chanpanel #ci [hidden], #chanpanel #ci[hidden] { display:none; }
`;
const part = (v) => `${+(v * 100).toFixed(1)}%`, signed = (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`;
/** the sliders: key, name, how a value reads, and what a number that is typed in is divided by; the last three are behind "More" */
const SLIDERS = [['black', 'Black point', part, 100], ['white', 'White point', part, 100], ['gamma', 'Gamma', (v) => v.toFixed(2), 1], ['saturation', 'Saturation', part, 100], ['brightness', 'Brightness', signed, 100], ['contrast', 'Contrast', (v) => `× ${v.toFixed(2)}`, 1], ['opacity', 'Opacity', part, 100]];
const POINTS = ['black', 'white'], BEHIND = ['brightness', 'contrast', 'opacity'];
const FIRE = 'linear-gradient(90deg, #000, #b01000, #ff9a00, #ffffc0)', WHITE = '#ffffff';
const GROUND_KEY = 'allineate.background', MORE_KEY = 'allineate.display.more', OPEN_KEY = 'allineate.display.auto';      // kept for the tab, and in the browser
const GROUNDS = [['#000000', 'Black'], ['#808080', 'Gray'], ['#ffffff', 'White']];
const plainName = (im) => im.name.replace(/\.ome\.zarr$/, '');
const GAP = 0.004;                                                              // black point and white point do not meet
const SLAB_RANGE = Object.fromEntries(Object.entries(CONTROL_RANGE).map(([k, [a, b]]) => [k, [a, b, k === 'gamma' || k === 'contrast' ? 0.05 : 0.01]]));   // of a stain
const NEUTRAL = { brightness: 0, contrast: 1 };
const whole = (dtype) => dtype !== 'float32', number = (v, dtype) => (whole(dtype) ? Math.round(v).toLocaleString('en-US') : v.toLocaleString('en-US', { maximumSignificantDigits: 4 }));
/** an element with attributes (strings) and children (elements or text, never parsed as markup) */
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  e.append(...kids);
  return e;
}

/** o.root: the Channels panel, with the parts of channels-ui.js; o.hook(): the Neuroglancer page's window.__hwNg;
 * o.slab: the stains of a slab (channels-ui.js); o.image(): the opened image on screen, or null; o.plane(): its plane; o.log(message, kind);
 * o.number(): the number of the view, null when nothing is open; o.fresh(): the same when the page itself made it, null for one of a link, a file, or a scene */
export function installColor(o) {
  document.head.append(el('style', {}, CSS));
  const slab = o.slab;
  const auto = el('button', { type: 'button', id: 'ci-auto', title: 'Sets black point, white point and gamma so that the tissue in view uses all grays from black to white' }, 'Auto');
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
  const set = el('div', { id: 'ci-set' }, grid(rows.filter((r) => !BEHIND.includes(r.k))), grays, el('div', { class: 'ci-bar ci-act' }, auto, reset), said, slab.parts.said), list = el('div', { id: 'ci-rows' }, set);
  // the colors of one channel, the same choice for each
  const choice = (look, t, title, attrs) => { const b = el('button', { type: 'button', title, 'aria-label': title, ...attrs }, t); b.onclick = () => edit(look); return { b, look }; };
  const tint = el('input', { type: 'color', id: 'ci-color', title: 'Pick any color', 'aria-label': 'Pick any color' }); tint.oninput = () => edit({ color: tint.value, fire: false });
  const choices = [choice({ color: WHITE, fire: false }, 'Gray', 'Gray', { 'data-look': 'gray' }), choice({ fire: true }, 'Fire', 'Fire: from black over red and yellow to white', { 'data-look': 'fire' }), ...DISTINCT_COLORS.map((c) => { const q = choice({ color: c, fire: false }, '', colorName(c), { 'data-tint': c }); q.b.style.background = c; q.b.append(sign(CHECK)); return q; })], free = picker(tint);
  const colors = el('div', { class: 'ci-bar', id: 'ci-colors', role: 'group', 'aria-label': 'Color', hidden: '' }, ...choices.map((q) => q.b), free);
  // and of all of them
  const apart = el('button', { type: 'button', id: 'ci-distinct' }, 'Distinct colors'), first = el('button', { type: 'button', id: 'ci-original', title: 'The colors as the image opened' }, 'Original'), hard = el('p', { class: 'note', id: 'ci-hard' }, 'Fire is hard to read when several are added up.');
  const every = el('div', { id: 'ci-all' }, hard, el('div', { class: 'ci-bar', role: 'group', 'aria-label': 'All colors' }, el('span', {}, 'Colors'), apart, first));
  const adds = el('input', { type: 'checkbox', id: 'ch-additive' }), sums = el('div', { class: 'ci-bar' }, el('label', { title: 'Off: each channel covers the ones before it' }, adds, 'Add the channels up'));
  const color = el('input', { type: 'color', id: 'bg-color', title: 'Pick any color', 'aria-label': 'Another background color' });
  const grounds = GROUNDS.map(([c, t]) => { const b = el('button', { type: 'button', 'data-ground': c }, t); b.onclick = () => ground(c); return b; });
  color.oninput = () => ground(color.value);
  const around = el('div', { class: 'ci-bar', id: 'bgrow', role: 'group', 'aria-label': 'Background' }, el('span', {}, 'Background'), ...grounds, picker(color));
  const whose = el('p', { class: 'note' }), behind = el('div', {}, whose, grid(rows.filter((r) => BEHIND.includes(r.k))), sums), more = el('details', { id: 'ci-more' }, el('summary', {}, 'More'), behind, slab.parts.results, around);
  try { more.open = localStorage.getItem(MORE_KEY) === '1'; } catch (e) { /* no storage: closed */ }
  more.ontoggle = () => { try { localStorage.setItem(MORE_KEY, more.open ? '1' : '0'); } catch (e) { /* no storage: for this page only */ } };
  const pick = el('div', { class: 'ci-bar', id: 'ci-views', role: 'group', 'aria-label': 'View', hidden: '' }, el('span', {}, 'View'));   // side by side: which view the panel is about
  const opens = el('input', { type: 'checkbox', id: 'ci-open' }); try { opens.checked = localStorage.getItem(OPEN_KEY) !== '0'; } catch (e) { opens.checked = true; }
  const own = el('div', { id: 'ci' }, pick, other, of, list, every, el('div', { class: 'ci-bar' }, el('label', { title: 'For what is open, and for every image after it. What you set yourself stays.' }, opens, 'Auto for every image')), more, el('p', { class: 'note' }, 'Only the picture changes, never the data.'));
  o.root.querySelector('summary').after(own);
  let opened = '';                                                              // the image the lines of the panel are about
  let view = null;                                                              // what the panel acts on: { h, im, beside, z, rows, row }, and for a color image { set }; of a slab `im` is null
  let dragging = false, busy = false;
  const kept = () => { try { const c = sessionStorage.getItem(GROUND_KEY); return /^#[0-9a-f]{6}$/i.test(c || '') ? c : null; } catch (e) { return null; } };
  const hook = () => { const h = o.hook(); return h && h.ready && h.core && h.colorLook ? h : null; };
  const openOf = (im) => [im.id, ...(im.beside || []).map((b) => b.zarr.zarr)].join();   // the same first image with others beside it is another view
  let chosen = { open: '', beside: -1 };                                          // of images that are open together: the one that the person adjusts; -1: the first
  let waits = '';                                                                   // why the panel has nothing to set
  let channel = null, before = null, choosing = false, about = '';                  // the channel whose settings are open; which ones "Only" switched off; its colors are open too
  /** the image that the panel is about */
  function aim() {
    const im = o.image(), beside = im && im.beside && chosen.open === openOf(im) && im.beside[chosen.beside] ? chosen.beside : -1;
    return { im: imageAt(im, beside), beside };
  }
  /** one of the images that are open together, -1: the first */
  const imageAt = (im, beside) => (beside < 0 ? im : { ...im.beside[beside], id: `${im.id}+${beside}`, shape: 'plane' });
  function look() {
    const h = hook(), { im, beside } = aim(), on = h && h.sets && h.sets.on ? h.sets : null, sets = im ? null : on, pic = on && on.picture(), key = pic ? `${im ? im.id : slab.key} ${pic.role}` : im ? im.id : slab.key; view = null; waits = ''; if (key !== opened) { opened = key; said.textContent = ''; before = null; channel = null; choosing = false; } if (!h) return; if (pic) return lookPicture(h, pic, key); if (!im) return lookSlab(h, sets);
    view = ofFile(h, im, beside);
  }
  /** an opened image with the settings of its layers; null: nothing to set yet, or drawn in a way of its own */
  function ofFile(h, im, beside) {
    const on = h.sets && h.sets.on ? h.sets : null, layers = new Map(h.core.layers().filter((l) => l.type === 'image').map((l) => [l.name, l])), layerOf = (c) => layers.get(beside < 0 ? apartName(c) : besideName(beside, c)), z = Math.max(0, Math.min(im.size[0] - 1, o.plane()));
    if (im.rgb && !im.apart) {
      const l = layerOf(0); if (!l || !isColorShader(l.shader)) return null;
      const at = isColorStack(im) ? z : 0, slot = colorSetOf(im, at), named = contrastsOf(im).length > 1, its = on && (on.stains() || []).find((s) => s.shown && s.layer === l.name && s.stain !== 'Image'), r = { layer: l.name, shown: l.visible !== false, controls: l.shaderControls || {}, name: named ? colorSetName(im, slot) : its ? its.stain : plainName(im), of: named ? 'all images of this contrast' : isColorStack(im) ? 'all images' : '' };
      return { h, im, beside, z: at, set: slot, rows: [r], row: r };
    }
    if (h.openedAs(beside) === undefined) return null;                           // its brightness is being read
    const n = Math.min(im.channels.length, FILE_CHANNELS_MAX), all = im.channels.slice(0, n).flatMap((c, i) => {
      const l = layerOf(im.apart ? i : 0); if (!l || !isGrayShader(l.shader)) return [];
      const at = im.apart ? { channel: 0, channels: 1 } : { channel: i, channels: n }, controls = l.shaderControls || {}, display = grayDisplay(controls, at, im.dtype);
      return [{ channel: i, layer: l.name, at, controls, display, track: grayTrack(controls, at, im.dtype), shown: l.visible !== false && display.show, name: n > 1 ? c.name : plainName(im), of: '' }];
    });
    return all.length ? { h, im, beside, z, rows: all, row: all.find((r) => r.channel === channel) || all[0] } : null;
  }
  /** a picture beside the stains; the set of views keeps its settings (picture-look.ts) */
  function lookPicture(h, pic, key) {
    if (!pic.kind) { waits = `The view “${pic.name}” shows nothing yet.`; return; }
    const color = pic.kind === 'color', r = { channel: 0, layer: pic.role, shown: true, display: pic.look, track: pic.track, name: pic.name.charAt(0).toUpperCase() + pic.name.slice(1), of: '' };
    view = { h, im: { id: key, dtype: color ? 'uint8' : 'float32', rgb: color, channels: [{ name: r.name }], size: [1] }, picture: pic, logs: pic.kind === 'stain', beside: -1, z: 0, rows: [r], row: r, ...(color ? { set: 0 } : {}) };
  }
  /** the stains of a slab. Black and white point are its range, which counts the logarithm of the stored value. `sets`: views side by side, which
   * say what is shown, and where several are combined each has a range measured for that, until the person sets one */
  function lookSlab(h, sets) {
    const s = slab.state; if (!s || !s.channels.length) return; const many = s.channels.length > 1; if (sets) sets.setOwned(slab.looks.ranged(), slab.looks.grays()); const seen = sets && sets.stains(), inView = (c) => seen && seen.find((q) => q.layer === c.layer);
    const all = s.channels.filter((c) => !seen || inView(c)).map((c, i) => ({ channel: i, layer: c.layer, own: c, stain: c.stain, ...(seen ? { role: `stain:${inView(c).stain}` } : {}), shown: seen ? inView(c).shown : isShown(s, c), track: [0, Math.max(MOST_LOG, c.hi)], of: '', name: c.stain ? c.stain + (slab.meaning(c.stain) ? ` (${slab.meaning(c.stain)})` : '') : c.layer,
      display: { ...(c.kind === 'custom' ? {} : { black: c.lo, white: c.hi, gamma: c.gamma, brightness: c.brightness, contrast: c.contrast, color: c.color, fire: c.lut === 'fire' }), ...(many && !seen ? { opacity: c.opacity } : {}),
        ...(seen && c.kind !== 'custom' ? { color: inView(c).color, fire: inView(c).fire, ...(inView(c).range ? { black: inView(c).range.lo, white: inView(c).range.hi, gamma: inView(c).range.gamma } : {}) } : {}) } }));
    if (!all.length) return;
    if (sets) { const { set } = sets.info(), at = JSON.stringify([set.active, set.views.length, all.length]); if (at !== about) { about = at; if (channel !== null && !all[channel]?.shown) channel = null; } }   // another view: the settings of a stain that it shows
    view = { h, im: null, slab: true, sets, logs: true, beside: -1, z: 0, rows: all, row: all[channel] || all.find((r) => r.shown) || all[0] };
  }
  const isColor = (v) => v.set !== undefined, displayOf = (v) => (v.picture ? v.row.display : isColor(v) ? colorDisplay(v.row.controls, v.set) : v.row.display);
  const patch = (layer, change) => { view.h.core.patchLayer(layer, change); };
  const put = (change, slot = view.set) => {
    if (view.picture) view.h.sets.setLook(view.picture.role, change);
    else if (view.slab) { if (view.sets && ('color' in change || 'fire' in change)) view.sets.recolored(); if (view.sets && ['black', 'white', 'gamma'].some((k) => k in change)) { const { black, white, gamma } = view.row.display; change = { black, white, gamma, ...change }; }   // the range of the view, from now on the person's
      const { black, white, fire, ...d } = change; slab.set(view.row.layer, { ...d, ...(black === undefined ? {} : { lo: black }), ...(white === undefined ? {} : { hi: white }), ...(fire === undefined ? {} : { lut: fire ? 'fire' : 'color' }) }); }
    else patch(view.row.layer, { shaderControls: isColor(view) ? withColorDisplay(view.row.controls, change, slot) : withGrayDisplay(view.row.controls, change, view.row.at, view.im.dtype) });
    look(); render();
  };
  const edit = (change) => { look(); if (!view) return; touch(); said.textContent = ''; put(change); };
  /** a slider was moved; black and white point are parts of the way from the lowest to the highest value */
  function slide(k, v) {
    look(); if (!view) return; if (!POINTS.includes(k)) return edit({ [k]: v });
    const [lo, hi] = view.row.track || [0, 1], span = hi - lo, gap = isColor(view) ? GAP : Math.max(GAP * span, !view.logs && whole(view.im.dtype) ? 1 : 0), d = displayOf(view); let { black, white } = { ...d, [k]: lo + v * span };
    if (white - black < gap) { if (k === 'white') black = Math.max(lo, white - gap); else white = Math.min(hi, black + gap); }
    if (white - black < gap) { black = Math.min(black, hi - gap); white = Math.max(white, lo + gap); }
    edit({ black, white });
  }
  const show = (all) => {                                                        // which of the rows are shown
    const { rows: rs, im } = view, one = rs[0]; if (view.sets) return showIn(all); if (view.slab) { slab.show(all); look(); return render(); }
    if (one.at && one.at.channels > 1) patch(one.layer, { visible: true, shaderControls: rs.reduce((c, r, i) => withGrayDisplay(c, { show: all[i] }, r.at, im.dtype), one.controls) });
    else rs.forEach((r, i) => { if (r.shown !== all[i]) patch(r.layer, { visible: all[i] }); });
    look(); render();
  };
  /** which stains the chosen view shows; it shows one at least */
  function showIn(all) {
    const { sets, rows: rs } = view, on = rs.filter((_, i) => all[i]).map((r) => r.role), at = sets.info().set.active;
    if (on.length) sets.show(at, on.length === rs.length && on.length > 1 ? ['stains'] : on);
    look(); render();
  }
  const alone = (i) => view.rows.every((r, k) => r.shown === (k === i));
  function only(i) {
    look(); if (!view || !view.rows[i]) return; if (view.sets) { channel = view.rows[i].channel; return showIn(view.rows.map((_, k) => alone(i) || k === i)); }
    if (view.slab) { channel = i; slab.only(view.rows[i].layer); look(); return render(); } const now = view.rows.map((r) => r.shown);
    if (alone(i)) { const back = before && before.length === now.length ? before : now.map(() => true); before = null; show(back); }
    else { if (!before) before = now; channel = view.rows[i].channel; show(now.map((_, k) => k === i)); }
  }
  /** a color for each of these rows at once: { color, fire }. The ranges stay, and what is shown */
  function paint(rs, looks) {
    const { im } = view;
    if (!im.apart) patch(rs[0].layer, { shaderControls: rs.reduce((c, r, i) => withGrayDisplay(c, looks[i], r.at, im.dtype), rs[0].controls) });
    else rs.forEach((r, i) => patch(r.layer, { shaderControls: withGrayDisplay(r.controls, looks[i], r.at, im.dtype) }));
    look(); render();
  }
  /** how the rows were when the image opened, from its controls then */
  const firstLooks = (was) => view.rows.map((r) => { const d = grayDisplay(was[view.im.apart ? r.channel : 0], r.at, view.im.dtype); return { color: d.color, fire: d.fire }; });
  /** `use` gets the controls that the image opened with, which are read from it when a link brought others */
  const opening = (use) => { const was = view.h.openedAs(view.beside); if (was) use(was); else read((v) => v.h.measureOpened(v.beside), use); };
  /** the rows that are on screen; with views side by side, in any of them */
  const onScreen = () => view.rows.filter((r) => (view.sets ? view.sets.shows(r.layer) : r.shown));
  apart.onclick = () => {
    look(); if (!view) return; touch(); said.textContent = ''; const rs = onScreen();
    if (view.slab) { if (view.sets) view.sets.recolored(); slab.distinct(rs.map((r) => r.layer)); look(); return render(); }
    paint(rs, rs.map((_, k) => ({ color: DISTINCT_COLORS[k % DISTINCT_COLORS.length], fire: false })));
  };
  first.onclick = () => {
    look(); if (!view) return; touch(); said.textContent = ''; if (view.picture) return put({ color: view.picture.opened.color, fire: view.picture.opened.fire });
    if (view.slab) { slab.original(); look(); return render(); } opening((was) => paint(view.rows, firstLooks(was)));
  };
  /** every channel has the color that it opened with */
  function isFirst() {
    const same = (a, b) => a.color === b.color && !!a.fire === !!b.fire; if (view.slab) return slab.isOriginal(); if (view.picture) return same(view.row.display, view.picture.opened);
    const was = view.h.openedAs(view.beside); return !!was && firstLooks(was).every((l, i) => same(l, view.rows[i].display));
  }
  /** reads the image for a button; `use` gets what was read, unless another image was opened meanwhile */
  async function read(what, use, none = 'There is no image in view.') {
    const v = view; said.textContent = 'Reading the image…'; busy = true; render();
    try {
      const r = await what(v); busy = false; look(); if (!view || view.im.id !== v.im.id || view.h !== v.h) return;
      const mine = isColor(v) ? view.row : view.rows.find((q) => q.channel === v.row.channel); if (!mine) return; view.row = mine;
      if (!r) { said.textContent = none; return; }
      said.textContent = ''; use(r);
    } catch (e) { said.textContent = `The image could not be read: ${e.message}`; o.log(`automatic brightness: ${e.message}`, 'error'); } finally { busy = false; render(); }
  }
  /** black point, white point and gamma of plane `z` from its pixels in view */
  const fit = (z) => read((v) => (isColor(v) ? v.h.colorLook({ plane: z, gray: displayOf(v).gray, beside: v.beside }) : v.h.grayLook({ plane: z, beside: v.beside, channel: v.row.channel, alone: v.rows.filter((r) => r.shown).length < 2 })),
    ({ of, ...found }) => { put({ ...NEUTRAL, ...found }); said.textContent = AUTO_SAYS[of]; }, AUTO_SAYS.none);
  auto.onclick = async () => {
    look(); if (!view) return; touch(true); said.textContent = '';
    if (view.picture) { const v = view, w = await v.h.sets.autoLook(v.picture.role); look(); render(); if (!view || view.h !== v.h || view.im.id !== v.im.id) return; if (w) { const { of, ...set } = w; put({ ...NEUTRAL, ...set }); said.textContent = AUTO_SAYS[of]; } else said.textContent = AUTO_SAYS.none; return; }
    if (!view.slab) return fit(view.z); const on = view.rows.filter((r) => r.shown).map((r) => r.layer), together = on.length > 1 && on.includes(view.row.layer);
    busy = true; render(); try { if (!together) await slab.auto(view.row.layer); else if (view.sets) { on.forEach(slab.looks.range); slab.say(AUTO_SAYS.together); } else await slab.autoTogether(on); } finally { busy = false; tick(); }
  };
  const back = (all) => { const { row: r, im } = view; if (r.shown === false) patch(r.layer, { visible: true }); patch(r.layer, { shaderControls: withGrayOpened(r.controls, all[im.apart ? r.channel : 0], r.at) }); look(); render(); };
  reset.onclick = () => { look(); if (!view) return; touch(); said.textContent = ''; if (view.picture) return put(null); if (view.sets) { slab.looks.reset(view.row.layer); look(); return render(); }
    if (view.slab) { slab.reset(view.row.layer); look(); return render(); } if (isColor(view)) { if (!view.row.shown) patch(view.row.layer, { visible: true }); put(null); return; } opening(back); };
  adds.onchange = () => slab.blend(adds.checked);
  gray.onchange = () => edit({ gray: +gray.value, ...(+gray.value ? {} : { invert: 0 }) });
  invert.onchange = () => edit({ invert: invert.checked ? 1 : 0 });
  function ground(c) { const h = hook(); if (h) { h.background(c); try { sessionStorage.setItem(GROUND_KEY, c); } catch (e) { /* no storage: for this image only */ } render(); } }

  // ---- Auto when an image opens (#545): once for each image, from its whole plane, and only where nobody has set anything: not in a
  // link, a file, or a scene, and not what a person changed. Images that are laid on each other get it each by itself: bright field and dark field have
  // nothing in common. A stack has one range for each contrast. Stains of a slab and channels that are shown together keep the range they open with
  const WAIT = 10000;                                                             // Auto comes in this time after the image is there, or not at all: no late change
  const start = { view: null, on: true, asked: false, done: new Set(), gave: new Set(), since: {}, empty: {}, tries: 0, busy: false };   // asked: the person switched it on for this view; gave: what Auto has set
  const KEPT = 'Your own settings were kept. Press Auto to replace them.', TOGETHER = 'What is shown together keeps its common range.';
  const given = new Map();                                                      // what it gave a picture beside the stains, by role: such a look does not go on to the next slab
  /** what it may set now: { key, open: whether it is as it opened, run } */
  function lone(h) {
    if (h.sets && h.sets.on) {
      const { stains, pictures } = h.sets.lone();
      return [...(!o.image() ? stains.map(stainAt) : stains.length ? ownImage(h) : []), ...pictures.map(({ role, look: now }) => ({ key: `picture ${role}`, open: !now || JSON.stringify(now) === given.get(role),
        async run() {                                                           // another image of the piece is read as a whole, which takes a moment
          const key = `picture ${role}`, is = () => JSON.stringify(h.sets.on ? h.sets.set().looks?.[role] : null), was = is(), w = await h.sets.autoLook(role, true); if (start.done.has(key) || is() !== was || !h.sets.on) return start.done.has(key) ? w : null;
          given.delete(role); if (!w) { if (now) h.sets.setLook(role, null); return w; } const { of, ...found } = w;
          given.set(role, JSON.stringify(h.sets.setLook(role, { ...NEUTRAL, ...found }))); return w;
        } }))];
    }
    if (!view || h.imageState() !== 'shown') return [];
    if (view.slab) { const on = view.rows.filter((r) => r.shown); return on.length === 1 && on[0].own.kind !== 'custom' ? [stainAt(on[0].layer)] : []; }
    return [-1, ...(o.image().beside || []).keys()].flatMap((i) => ownImage(h, i));
  }
  /** one opened image by itself, whatever the panel is about: its settings are those of its layers */
  function ownImage(h, beside = -1) {
    const first = o.image(), im = imageAt(first, beside), now = () => (o.image() === first && hook() === h ? ofFile(h, im, beside) : null), v = now(); if (!v) return [];
    const range = (d) => ({ black: d.black, white: d.white, gamma: d.gamma }), write = (layer, shaderControls) => { h.core.patchLayer(layer, { shaderControls }); look(); render(); };
    if (isColor(v)) {                                                           // a stack has settings for each contrast: each one once, when it is first on screen
      if (!v.row.shown) return []; const q = beside < 0 && h.views && h.views.on ? h.views.info() : null, planes = q && q.on ? [v.z, ...q.views.map((p) => p.plane)] : [v.z];
      return planes.map((p) => { const slot = colorSetOf(im, p), key = `contrast ${slot}${besideKey(beside)}`, open = (t) => isAsStored(colorDisplay(t.row.controls, slot)); return { key, beside, open: open(v), async run() { const w = await h.colorLook({ plane: p, whole: true, beside }), t = now(); if (!w || !t || !open(t) || start.done.has(key)) return w; write(t.row.layer, withColorDisplay(t.row.controls, { ...NEUTRAL, ...range(w), ground: w.ground }, slot)); return w; } }; });
    }
    const on = v.rows.filter((r) => r.shown), was = h.openedAs(beside); if (on.length !== 1 || was === undefined) return [];
    const { channel: c, at } = on[0], key = `channel ${c}${besideKey(beside)}`; if (!was) return [{ key, beside, open: false }];   // a link or a file set it
    const as = grayDisplay(was[im.apart ? c : 0], at, im.dtype), open = (d) => ['black', 'white', 'gamma', 'brightness', 'contrast'].every((k) => d[k] === as[k]);
    return [{ key, beside, open: open(on[0].display), async run() {
      const w = await h.grayLook({ plane: v.z, channel: c, whole: true, beside }), t = now(), r = t && t.rows.find((q) => q.channel === c); if (!w || !r || !open(r.display) || start.done.has(key)) return w;
      write(r.layer, withGrayDisplay(r.controls, { ...NEUTRAL, ...range(w) }, at, im.dtype)); return w; } }];
  }
  const stainAt = (layer) => ({ key: `stain ${layer}`, open: slab.isOpening(layer), auto: slab.isAuto(layer), run: () => slab.autoOpening(layer, () => !start.done.has(`stain ${layer}`)) });
  function begin() { const id = o.number(); if (id !== start.view) Object.assign(start, { view: id, on: opens.checked, asked: false, done: new Set(), gave: new Set(), since: {}, empty: {}, tries: 0 }); return id; }
  const besideKey = (beside) => (beside < 0 ? '' : ` of image ${beside + 2}`);
  const aboutKey = () => (view.picture ? `picture ${view.picture.role}` : view.slab ? `stain ${view.row.layer}` : `${isColor(view) ? `contrast ${view.set}` : `channel ${view.row.channel}`}${besideKey(view.beside)}`);
  /** a person sets something of what the panel is about: from now on it is theirs, also when Auto is being worked out for it */
  function touch(byAuto = false) { if (begin() === null || !view) return; const key = aboutKey(); start.done.add(key); if (byAuto) start.gave.add(key); else start.gave.delete(key); }
  const say = (t) => { if (view && view.slab) slab.say(t); else said.textContent = t; };
  /** several stains or channels are over each other, or slabs are side by side: they open without Auto, and stay so */
  const together = (h) => (h.sets && h.sets.on ? h.sets.slabs() : !!view && (view.rows.filter((r) => r.shown).length > 1));
  async function atOpening() {
    const id = begin(), h = hook();
    const held = o.fresh() === null && !start.asked ? o.held() : null;   // a link, a card or a file brought this view: what it shows stays, and a picture that a person puts beside it later gets Auto
    if (id === null || held && !(h && h.sets && h.sets.on) || start.busy || busy || dragging || !h) return; start.busy = true;
    try {
      for (const q of lone(h)) {
        if (start.done.has(q.key) || held && !(q.key.startsWith('picture ') && q.open && !held.includes(q.key.slice(8)))) continue; if (!q.open) { start.done.add(q.key); if (start.asked && !q.auto) say(KEPT); continue; }
        if (!start.on) { if (q.key.startsWith('picture') && given.size) { const role = q.key.slice(8); if (given.delete(role)) h.sets.setLook(role, null); } start.done.add(q.key); continue; }
        const until = (start.since[q.key] ??= Date.now()) + WAIT, ran = Promise.resolve(q.run()), late = Symbol('late'); ran.catch(() => {}); let timer = 0;
        const w = await Promise.race([ran, new Promise((r) => { timer = setTimeout(() => r(late), Math.max(0, until - Date.now())); })]); clearTimeout(timer);
        if (o.number() !== id) return; if (w === late) { if (!start.done.has(q.key)) { start.done.add(q.key); said.textContent = 'Auto was not ready in time. Press Auto to set it.'; } continue; } if (start.done.has(q.key)) continue; if (!w && (start.empty[q.key] = (start.empty[q.key] || 0) + 1) < 8) continue;   // nothing of it is there yet, or no tissue: look again for some seconds
        start.done.add(q.key); if (w) start.gave.add(q.key); start.tries = 0; if (!view || !view.slab && (q.beside ?? view.beside) === view.beside) said.textContent = AUTO_SAYS[w ? w.of : 'none'];
      }
    } catch (e) { if (o.number() === id && ++start.tries > 3) { start.on = false; o.log(`Auto when the image opened: ${e.message}`, 'info'); } } finally { start.busy = false; render(); }
  }
  /** switched on: it counts at once, for all of this view that nobody has set. Switched off: from the next image on, and nothing on the screen changes */
  opens.onchange = () => {
    try { localStorage.setItem(OPEN_KEY, opens.checked ? '1' : '0'); } catch (e) { /* no storage: for this page only */ }
    if (!opens.checked) return; look(); if (begin() === null) return; const h = hook(); said.textContent = '';
    Object.assign(start, { on: true, asked: true, done: new Set(start.gave), since: {}, empty: {}, tries: 0 }); if (h && together(h)) say(TOGETHER); atOpening();
  };

  // ---- the page
  /** the lines that name what is shown, made again when they are others: a switch, a color, the name, and with several channels "Only" */
  let heads = [], made = '', offered = '';
  /** the names of the views side by side: the chosen one is marked, and the panel is about it */
  function views(h, im) {
    const all = h && h.sets && h.sets.on ? h.sets.names() : [], at = all.length > 1 ? h.sets.info().set.active : -1, key = JSON.stringify(all); pick.hidden = all.length < 2;
    if (key !== offered) {
      offered = key;
      pick.replaceChildren(pick.firstChild, ...all.map((v) => { const b = el('button', { type: 'button', 'data-view': v.view }, v.name); b.onclick = () => { const q = hook(); if (q && q.sets && q.sets.on) q.sets.setActive(v.view); tick(); }; return b; }));
    }
    for (const b of pick.querySelectorAll('button')) press(b, +b.dataset.view === at);
  }
  function lines() {
    const more = view && view.slab && !view.sets ? slab.offers() : [], sig = view ? [view.slab ? slab.key + !!view.sets : view.im.id, isColor(view), ...view.rows.map((r) => r.layer + r.channel), '|', ...more].join() : ''; if (sig === made) return; made = sig;
    for (const q of heads) q.line.remove();
    heads = !view ? [] : view.rows.map((r, i) => {
      const on = el('input', { type: 'checkbox' }), many = view.rows.length > 1, swatch = el('button', { type: 'button', class: 'ci-swatch', title: 'Color', 'aria-controls': 'ci-colors' }), name = el(many ? 'button' : 'span', { class: 'ci-name', ...(many ? { type: 'button' } : {}) }), single = el('button', { type: 'button', title: 'Shows this one alone, and all again' }, 'Only');
      on.onchange = () => { look(); if (!view || !view.rows[i]) return; before = null; show(view.rows.map((q, k) => (k === i ? on.checked : q.shown))); };
      swatch.onclick = () => { choosing = !(choosing && view && view.row.channel === r.channel); channel = r.channel; said.textContent = ''; look(); render(); };
      name.onclick = () => { if (many) { channel = r.channel; said.textContent = ''; look(); render(); } }; single.onclick = () => only(i); if (!isColor(view)) { on.dataset.show = swatch.dataset.swatch = single.dataset.only = r.channel; } if (r.stain) on.dataset.stain = r.stain;
      return { on, swatch, name, single, line: el('div', { class: 'ci-hd' }, ...(view.picture ? [] : [on]), ...(isColor(view) || (r.own && r.own.kind === 'custom') ? [] : [swatch]), name, ...(many ? [single] : [])) };
    });
    for (const stain of more) {                                                   // imaged too, but not in the view: showing it adds it
      const on = el('input', { type: 'checkbox', 'data-stain': stain, 'aria-label': `Show ${stain}` }), t = slab.meaning(stain); on.onchange = () => { slab.add(stain); };
      heads.push({ on, offer: true, line: el('div', { class: 'ci-hd' }, on, el('span', { class: 'ci-name' }, t ? `${stain} (${t})` : stain)) });
    }
    list.replaceChildren(...heads.map((q) => q.line), colors, set);
  }
  const setVal = (e, v) => { if (document.activeElement === e && (dragging || e.type === 'color' || e.type === 'text')) return; if (e.type === 'checkbox') e.checked = !!v; else if (e.value !== String(v)) e.value = String(v); };
  const tell = (e, t) => { if (e.textContent !== t) e.textContent = t; }, press = (b, on) => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); };
  function render() {
    const h = hook(), im = o.image(), several = !!(im && im.beside && im.beside.length);
    other.hidden = !!view; list.hidden = behind.hidden = !view; lines(); views(h, im); document.body.classList.toggle('hw-picture', !!(h && h.sets && h.sets.on && h.sets.picture()));
    slab.parts.said.hidden = !(view && view.slab); slab.parts.results.hidden = !(view && (view.slab || slab.state?.overlays.length));
    if (!view) tell(other, waits || (!h || !im || h.openedAs(aim().beside) === undefined && !aim().im.rgb ? 'The image is loading.' : 'This image is drawn in a way of its own. Its settings are in the panel of the viewer: right-click the name of the layer.'));
    of.hidden = !view || !several || view.rows.length < 2; if (view && im && !view.picture) tell(of, plainName(view.im));
    if (view) {
      const d = displayOf(view), mine = isColor(view), many = view.rows.length > 1, i = view.rows.indexOf(view.row), track = view.row.track || [0, 1], [lo, hi] = track;
      if (im) tell(o.root.querySelector('#ch-sum'), mine && !view.picture && contrastsOf(view.im).length > 1 ? `· ${view.row.name}` : '');
      heads.forEach((q, k) => {
        q.on.disabled = slab.adding; if (q.offer) { if (!slab.adding) setVal(q.on, false); return; } const r = view.rows[k]; setVal(q.on, r.shown); const { color: c, fire: f } = r.display || {}, open = choosing && k === i; q.swatch.style.background = f ? FIRE : c || ''; q.swatch.setAttribute('aria-expanded', String(open)); q.on.setAttribute('aria-label', `Show ${r.name}`); q.swatch.setAttribute('aria-label', `Color of ${r.name}: ${f ? 'fire' : colorName(c || '').toLowerCase()}`); q.name.title = several ? `${r.name}: "Adjust" in the list "Images" chooses the image` : r.own ? `${r.layer}${k ? '' : ': models run on this one'}` : r.name;
        const t = `${r.name}${r.of ? ` (${r.of})` : ''}`; if (q.name.dataset.is !== t) { q.name.dataset.is = t; q.name.replaceChildren(r.name, ...(r.of ? [el('span', {}, ` for ${r.of}`)] : [])); }
        if (many) { q.name.setAttribute('aria-expanded', String(k === i)); press(q.single, alone(k)); }
      });
      if (colors.previousElementSibling !== heads[i].line || set.previousElementSibling !== colors) heads[i].line.after(colors, set);
      for (const r of rows) {
        const point = POINTS.includes(r.k), off = d[r.k] === undefined, v = point ? (d[r.k] - lo) / (hi - lo || 1) : d[r.k], [min, max, step] = point ? [0, 1, mine ? COLOR_RANGE.black[2] : Math.max(0.001, !view.logs && whole(view.im.dtype) ? 1 / (hi - lo) : 0)] : (mine ? COLOR_RANGE : view.logs ? SLAB_RANGE : GRAY_RANGE)[r.k] || [];
        r.label.hidden = r.input.hidden = r.typed.hidden = r.stored.hidden = off || (r.k === 'saturation' && d.gray > 0); if (off) continue;
        for (const [k, q] of [['min', min], ['max', max], ['step', step]]) if (r.input[k] !== String(q)) r.input[k] = String(q);
        setVal(r.input, v); setVal(r.typed, r.text(v)); tell(r.stored, !point ? '' : view.logs ? number(Math.expm1(d[r.k]), 'uint16') : mine ? '' : number(d[r.k], view.im.dtype));
      }
      grays.hidden = !mine; if (mine) { setVal(gray, d.gray); setVal(invert, d.invert); invert.disabled = !d.gray; needs.hidden = d.gray > 0; }
      const none = mine || d.color === undefined; colors.hidden = none || !choosing; if (!none) setVal(tint, d.color); for (const { b, look: l } of choices) press(b, !none && !!l.fire === !!d.fire && (l.fire || l.color === d.color));
      if (!none) { const own = !choices.some((q) => q.b.classList.contains('on')); free.classList.toggle('on', own); tint.setAttribute('aria-label', `Pick any color${own ? `, now ${colorName(d.color)}` : ''}`); }
      every.hidden = mine || view.rows.every((r) => !r.display || r.display.color === undefined); if (!every.hidden) {
        const on = onScreen(), seen = view.rows.filter((r) => r.shown); apart.hidden = !many; apart.disabled = on.length < 2; apart.title = on.length < 2 ? 'For two or more that are shown' : 'Colors for all that are shown that can be told apart, also with red-green color blindness';
        press(apart, slab.isDistinct(on.map((r) => r.display))); press(first, isFirst()); hard.hidden = seen.length < 2 || !seen.some((r) => r.display.fire); }
      sums.hidden = !view.slab || !many || !!view.sets; if (view.slab) setVal(adds, slab.state.blend === 'additive'); auto.disabled = busy || d.black === undefined; reset.disabled = busy;
      whose.hidden = !many; tell(whose, view.row.name);
      if (view.picture) reset.disabled = busy || Object.keys(d).every((k) => d[k] === view.picture.opened[k]);
      else if (view.slab) reset.disabled = busy || (view.sets ? slab.looks : slab).isReset(view.row.layer); else {
      const was = mine ? null : view.h.openedAs(view.beside), start = mine ? COLOR_DEFAULT : was && grayDisplay(was[view.im.apart ? view.row.channel : 0], view.row.at, view.im.dtype);
      reset.disabled = busy || (view.row.shown && !!start && Object.keys(start).every((k) => d[k] === start[k])); }
    } else if (im) tell(o.root.querySelector('#ch-sum'), '');
    const c = h ? h.background() : null; for (const b of [...grounds, color]) b.disabled = !h;
    if (c) { setVal(color, c); for (const b of grounds) press(b, b.dataset.ground === c); }
  }
  function tick() {
    look(); render(); atOpening();
  }
  o.root.addEventListener('pointerdown', () => { dragging = true; });
  for (const e of ['pointerup', 'pointercancel']) window.addEventListener(e, () => { dragging = false; });
  setInterval(() => { if (document.visibilityState === 'visible') tick(); }, 400);
  slab.onChange(tick);
  return {
    /** the background chosen in this tab, for the state of the next image */
    ground() { const c = kept(); return c ? { crossSectionBackgroundColor: c, projectionBackgroundColor: c } : {}; },
    get view() { return view && { plane: view.z, set: view.set, display: displayOf(view) }; },
    /** the image, and its channel, that the panel acts on, by the name of the layer */
    choose(layer) {
      const im = o.image(); if (!im) return; const at = [im, ...(im.beside || [])].map((x, i) => x.channels.findIndex((_, c) => layer === (i ? besideName(i - 1, c) : apartName(c)))), i = at.findIndex((c) => c >= 0);
      chosen = { open: openOf(im), beside: i - 1 }; opened = aim().im.id; before = null; said.textContent = ''; channel = Math.max(0, at[i] || 0); tick();
    },
    refresh: tick,
  };
}

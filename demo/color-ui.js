// The part of the Channels panel for images opened from other data (#374): the same controls for every image, a color slide, an MRI, an X-ray
// volume or separate channels. Always there: show, color, black and white point, gamma, "Auto" and "Reset"; "More" holds the rest and the color
// around the image. The values are the shader controls of the image layers (packages/core/src/color.ts, gray.ts), so links and project files
// carry them. A stack of color images keeps them per contrast: the panel acts on the contrast of the image on screen, and names it. Of images
// that are open together it acts on the first, or on the one chosen with "Adjust". Docs: docs/user/CHANNELS.md.
import { apartName, besideName, COLOR_DEFAULT, COLOR_GRAYS, COLOR_RANGE, colorDisplay, colorSetName, colorSetOf, contrastsOf, FILE_CHANNELS_MAX, GRAY_RANGE, grayDisplay, grayTrack, isAsStored, isColorShader, isColorStack, isGrayShader, withColorDisplay, withGrayDisplay, withGrayOpened } from './core.js';

const CSS = `
body.hw-image #chanpanel .ch-slab, #chanpanel.ci-on #hw-ex-channels { display:none; }   /* Explore's own check boxes: the lines here have one each */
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
#darknote[hidden], #notes:has(> p:not([hidden])) ~ #darknote { display:none; }
#darknote button { width:auto; margin:0 0 0 8px; padding:1px 8px; }
`;
const part = (v) => `${+(v * 100).toFixed(1)}%`, signed = (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`;
/** the sliders: key, name, how a value reads, and what a number that is typed in is divided by; the last two are behind "More" */
const SLIDERS = [['black', 'Black point', part, 100], ['white', 'White point', part, 100], ['gamma', 'Gamma', (v) => v.toFixed(2), 1], ['saturation', 'Saturation', part, 100], ['brightness', 'Brightness', signed, 100], ['contrast', 'Contrast', (v) => `× ${v.toFixed(2)}`, 1]];
const POINTS = ['black', 'white'], BEHIND = ['brightness', 'contrast'];
const GROUND_KEY = 'allineate.background', MORE_KEY = 'allineate.display.more';      // kept for the tab, and in the browser
const GROUNDS = [['#000000', 'Black'], ['#808080', 'Gray'], ['#ffffff', 'White']];
const plainName = (im) => im.name.replace(/\.ome\.zarr$/, '');
const GAP = 0.004;                                                              // black point and white point do not meet
const NEUTRAL = { brightness: 0, contrast: 1 };
const whole = (dtype) => dtype !== 'float32', number = (v, dtype) => (whole(dtype) ? Math.round(v).toLocaleString('en-US') : v.toLocaleString('en-US', { maximumSignificantDigits: 4 }));
/** an element with attributes (strings) and children (elements or text, never parsed as markup) */
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  e.append(...kids);
  return e;
}

/** o.root: the Channels panel, with the parts of channels-ui.js; o.main: where the image is; o.hook(): the Neuroglancer page's window.__hwNg;
 * o.image(): the opened image on screen, or null; o.plane(): its plane; o.log(message, kind) */
export function installColor(o) {
  document.head.append(el('style', {}, CSS));
  for (const e of o.root.children) if (e.tagName !== 'SUMMARY') e.classList.add('ch-slab');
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
  const luts = [['Gray', false], ['Fire', true]].map(([t, fire]) => { const b = el('button', { type: 'button', 'data-fire': fire }, t); b.onclick = () => edit({ fire, color: '#ffffff' }); return b; });
  const colors = el('div', { class: 'ci-bar', id: 'ci-colors', role: 'group', 'aria-label': 'Colors' }, el('span', {}, 'Colors'), ...luts);
  const color = el('input', { type: 'color', id: 'bg-color', title: 'Another color', 'aria-label': 'Another background color' });
  const grounds = GROUNDS.map(([c, t]) => { const b = el('button', { type: 'button', 'data-ground': c }, t); b.onclick = () => ground(c); return b; });
  color.oninput = () => ground(color.value);
  const around = el('div', { class: 'ci-bar', id: 'bgrow', role: 'group', 'aria-label': 'Background' }, el('span', {}, 'Background'), ...grounds, color);
  const whose = el('p', { class: 'note' }), behind = el('div', {}, whose, grid(rows.filter((r) => BEHIND.includes(r.k))), colors), more = el('details', { id: 'ci-more' }, el('summary', {}, 'More'), behind);
  try { more.open = localStorage.getItem(MORE_KEY) === '1'; } catch (e) { /* no storage: closed */ }
  more.ontoggle = () => { try { localStorage.setItem(MORE_KEY, more.open ? '1' : '0'); } catch (e) { /* no storage: for this page only */ } };
  const own = el('div', { id: 'ci', hidden: '' }, other, of, list, more, el('p', { class: 'note' }, 'Only the picture changes, never the data.'));
  o.root.querySelector('summary').after(own); o.root.append(around);
  const text = el('span'), brighten = el('button', { type: 'button', id: 'dark-fix' }, 'Brighten it'), away = el('button', { type: 'button', id: 'dark-no', title: 'Leave it as it is', 'aria-label': 'Leave it as it is' }, '×');
  const dark = el('p', { id: 'darknote', role: 'status', hidden: '' }, text, brighten, away); o.main.append(dark);

  let opened = '';                                                              // the image the lines of the panel are about
  let view = null;                                                              // what the panel acts on: { h, im, beside, z, rows, row }, and for a color image { set }
  let dragging = false, busy = false;
  const kept = () => { try { const c = sessionStorage.getItem(GROUND_KEY); return /^#[0-9a-f]{6}$/i.test(c || '') ? c : null; } catch (e) { return null; } };
  const hook = () => { const h = o.hook(); return h && h.ready && h.core && h.colorLook ? h : null; };
  const openOf = (im) => [im.id, ...(im.beside || []).map((b) => b.zarr.zarr)].join();   // the same first image with others beside it is another view
  let chosen = { open: '', beside: -1 };                                          // of images that are open together: the one that the person adjusts; -1: the first
  let channel = 0, before = null;                                                 // the channel whose settings are open; which ones "Only" switched off
  /** the image that the panel is about */
  function aim() {
    const im = o.image(), b = im && im.beside && chosen.open === openOf(im) ? im.beside[chosen.beside] : null;
    return b ? { im: { ...b, id: `${im.id}+${chosen.beside}`, shape: 'plane' }, beside: chosen.beside } : { im, beside: -1 };
  }
  function look() {
    const h = hook(), { im, beside } = aim(), key = im ? im.id : ''; view = null; if (key !== opened) { opened = key; said.textContent = ''; before = null; channel = 0; } if (!h || !im) return;
    const layers = new Map(h.core.layers().filter((l) => l.type === 'image').map((l) => [l.name, l])), layerOf = (c) => layers.get(beside < 0 ? apartName(c) : besideName(beside, c)), z = Math.max(0, Math.min(im.size[0] - 1, o.plane()));
    if (im.rgb && !im.apart) {
      const l = layerOf(0); if (!l || !isColorShader(l.shader)) return;
      const at = isColorStack(im) ? z : 0, slot = colorSetOf(im, at), named = contrastsOf(im).length > 1, r = { layer: l.name, shown: l.visible !== false, controls: l.shaderControls || {}, name: named ? colorSetName(im, slot) : plainName(im), of: named ? 'all images of this contrast' : isColorStack(im) ? 'all images' : '' };
      view = { h, im, beside, z: at, set: slot, rows: [r], row: r }; return;
    }
    if (h.openedAs(beside) === undefined) return;                                // its brightness is being read
    const n = Math.min(im.channels.length, FILE_CHANNELS_MAX), all = im.channels.slice(0, n).flatMap((c, i) => {
      const l = layerOf(im.apart ? i : 0); if (!l || !isGrayShader(l.shader)) return [];
      const at = im.apart ? { channel: 0, channels: 1 } : { channel: i, channels: n }, controls = l.shaderControls || {}, display = grayDisplay(controls, at, im.dtype);
      return [{ channel: i, layer: l.name, at, controls, display, track: grayTrack(controls, at, im.dtype), shown: l.visible !== false && display.show, name: n > 1 ? c.name : plainName(im), of: '' }];
    });
    if (all.length) view = { h, im, beside, z, rows: all, row: all.find((r) => r.channel === channel) || all[0] };
  }
  const isColor = (v) => v.set !== undefined, displayOf = (v) => (isColor(v) ? colorDisplay(v.row.controls, v.set) : v.row.display), most = (im) => (/16/.test(im.dtype) ? 65535 : 255);
  const patch = (layer, change) => { view.h.core.patchLayer(layer, change); };
  const put = (change, slot = view.set) => { patch(view.row.layer, { shaderControls: isColor(view) ? withColorDisplay(view.row.controls, change, slot) : withGrayDisplay(view.row.controls, change, view.row.at, view.im.dtype) }); look(); render(); };
  const edit = (change) => { look(); if (!view) return; said.textContent = ''; put(change); };
  /** a slider was moved; black and white point are parts of the way from the lowest to the highest value */
  function slide(k, v) {
    look(); if (!view) return; if (!POINTS.includes(k)) return edit({ [k]: v });
    const [lo, hi] = view.row.track || [0, 1], span = hi - lo, gap = isColor(view) ? GAP : Math.max(GAP * span, whole(view.im.dtype) ? 1 : 0), d = displayOf(view); let { black, white } = { ...d, [k]: lo + v * span };
    if (white - black < gap) { if (k === 'white') black = Math.max(lo, white - gap); else white = Math.min(hi, black + gap); }
    if (white - black < gap) { black = Math.min(black, hi - gap); white = Math.max(white, lo + gap); }
    edit({ black, white });
  }
  const show = (all) => {                                                        // which of the rows are shown
    const { rows: rs, im } = view, one = rs[0];
    if (one.at && one.at.channels > 1) patch(one.layer, { visible: true, shaderControls: rs.reduce((c, r, i) => withGrayDisplay(c, { show: all[i] }, r.at, im.dtype), one.controls) });
    else rs.forEach((r, i) => { if (r.shown !== all[i]) patch(r.layer, { visible: all[i] }); });
    look(); render();
  };
  const alone = (i) => view.rows.every((r, k) => r.shown === (k === i));
  function only(i) {
    look(); if (!view || !view.rows[i]) return; const now = view.rows.map((r) => r.shown);
    if (alone(i)) { const back = before && before.length === now.length ? before : now.map(() => true); before = null; show(back); }
    else { if (!before) before = now; channel = view.rows[i].channel; show(now.map((_, k) => k === i)); }
  }
  /** reads the image for a button; `use` gets what was read, unless another image was opened meanwhile */
  async function read(what, use) {
    const v = view; said.textContent = 'Reading the image…'; busy = true; render();
    try {
      const r = await what(v); busy = false; look(); if (!view || view.im.id !== v.im.id || view.h !== v.h) return;
      const mine = isColor(v) ? view.row : view.rows.find((q) => q.channel === v.row.channel); if (!mine) return; view.row = mine;
      if (!r) { said.textContent = 'There is no image in view.'; return; }
      said.textContent = ''; use(r);
    } catch (e) { said.textContent = `The image could not be read: ${e.message}`; o.log(`automatic brightness: ${e.message}`, 'error'); } finally { busy = false; render(); }
  }
  /** black and white point of plane `z` from its pixels: those in view, or all of them */
  const fit = (z, all) => read((v) => (isColor(v) ? v.h.colorLook({ plane: z, gray: colorDisplay(v.row.controls, colorSetOf(v.im, z)).gray, whole: all, beside: v.beside }) : v.h.grayLook({ plane: z, beside: v.beside, channel: v.row.channel }).then((w) => w && { black: w[0], white: w[1], gamma: 1 })),
    ({ black, white, gamma }) => put({ ...NEUTRAL, black, white, gamma }, isColor(view) ? colorSetOf(view.im, z) : undefined));
  auto.onclick = () => { look(); if (view) fit(view.z, false); };
  const back = (all) => { const { row: r, im } = view; if (r.shown === false) patch(r.layer, { visible: true }); patch(r.layer, { shaderControls: withGrayOpened(r.controls, all[im.apart ? r.channel : 0], r.at) }); look(); render(); };
  reset.onclick = () => { look(); if (!view) return; said.textContent = ''; if (isColor(view)) { if (!view.row.shown) patch(view.row.layer, { visible: true }); put(null); return; } const was = view.h.openedAs(view.beside); if (was) back(was); else read((v) => v.h.measureOpened(v.beside), back); };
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
    const sig = view ? [view.im.id, isColor(view), ...view.rows.map((r) => r.channel)].join() : ''; if (sig === made) return; made = sig;
    for (const q of heads) q.line.remove();
    heads = !view ? [] : view.rows.map((r, i) => {
      const on = el('input', { type: 'checkbox' }), many = view.rows.length > 1, swatch = el('input', { type: 'color', title: 'Color' }), name = el(many ? 'button' : 'span', { class: 'ci-name', ...(many ? { type: 'button' } : {}) }), single = el('button', { type: 'button', title: 'Shows this one alone, and all again' }, 'Only');
      on.onchange = () => { look(); if (!view || !view.rows[i]) return; before = null; show(view.rows.map((q, k) => (k === i ? on.checked : q.shown))); };
      swatch.oninput = () => { look(); if (!view || !view.rows[i]) return; view.row = view.rows[i]; put({ color: swatch.value, fire: false }); };
      name.onclick = () => { if (many) { channel = r.channel; said.textContent = ''; look(); render(); } }; single.onclick = () => only(i); if (r.at) { on.dataset.show = swatch.dataset.color = single.dataset.only = r.channel; }
      return { on, swatch, name, single, line: el('div', { class: 'ci-hd' }, on, ...(r.at ? [swatch] : []), name, ...(many ? [single] : [])) };
    });
    list.replaceChildren(...heads.map((q) => q.line), set);
  }
  const setVal = (e, v) => { if (document.activeElement === e && (dragging || e.type === 'color' || e.type === 'text')) return; if (e.type === 'checkbox') e.checked = !!v; else if (e.value !== String(v)) e.value = String(v); };
  const tell = (e, t) => { if (e.textContent !== t) e.textContent = t; }, press = (b, on) => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); };
  function render() {
    const h = hook(), im = o.image(), several = !!(im && im.beside && im.beside.length);
    own.hidden = !im; other.hidden = !!view; o.root.classList.toggle('ci-on', !!view); list.hidden = behind.hidden = !view; lines(); if (around.parentElement !== (im ? more : o.root)) (im ? more : o.root).append(around);
    if (im && !view) tell(other, !h || h.openedAs(aim().beside) === undefined && !aim().im.rgb ? 'The image is loading.' : 'This image is drawn in a way of its own. Its settings are in the panel of the viewer: right-click the name of the layer.');
    of.hidden = !view || !several || view.rows.length < 2; if (view) tell(of, plainName(view.im));
    if (view) {
      const d = displayOf(view), mine = isColor(view), many = view.rows.length > 1, i = view.rows.indexOf(view.row), track = view.row.track || [0, 1], [lo, hi] = track;
      tell(o.root.querySelector('#ch-sum'), mine && contrastsOf(view.im).length > 1 ? `· ${view.row.name}` : '');
      heads.forEach((q, k) => {
        const r = view.rows[k]; setVal(q.on, r.shown); if (r.display) setVal(q.swatch, r.display.color); q.on.setAttribute('aria-label', `Show ${r.name}`); q.swatch.setAttribute('aria-label', `Color of ${r.name}`); q.name.title = several ? `${r.name}: "Adjust" in the list "Images" chooses the image` : r.name;
        const t = `${r.name}${r.of ? ` (${r.of})` : ''}`; if (q.name.dataset.is !== t) { q.name.dataset.is = t; q.name.replaceChildren(r.name, ...(r.of ? [el('span', {}, ` for ${r.of}`)] : [])); }
        if (many) { q.name.setAttribute('aria-expanded', String(k === i)); press(q.single, alone(k)); }
      });
      if (set.previousElementSibling !== heads[i].line) heads[i].line.after(set);
      for (const r of rows) {
        const point = POINTS.includes(r.k), off = d[r.k] === undefined, v = point ? (d[r.k] - lo) / (hi - lo || 1) : d[r.k], [min, max, step] = point ? [0, 1, mine ? COLOR_RANGE.black[2] : Math.max(0.001, whole(view.im.dtype) ? 1 / (hi - lo) : 0)] : (mine ? COLOR_RANGE : GRAY_RANGE)[r.k] || [];
        r.label.hidden = r.input.hidden = r.typed.hidden = r.stored.hidden = off || (r.k === 'saturation' && d.gray > 0); if (off) continue;
        for (const [k, q] of [['min', min], ['max', max], ['step', step]]) if (r.input[k] !== String(q)) r.input[k] = String(q);
        setVal(r.input, v); setVal(r.typed, r.text(v)); tell(r.stored, !point ? '' : mine ? number(v * most(view.im)) : number(d[r.k], view.im.dtype));
      }
      grays.hidden = !mine; if (mine) { setVal(gray, d.gray); setVal(invert, d.invert); invert.disabled = !d.gray; needs.hidden = d.gray > 0; }
      colors.hidden = mine || many; for (const b of luts) press(b, b.dataset.fire === String(!!d.fire) && (d.fire || d.color === '#ffffff'));
      whose.hidden = !many; tell(whose, view.row.name); auto.disabled = brighten.disabled = busy;
      const was = mine ? null : view.h.openedAs(view.beside), start = mine ? COLOR_DEFAULT : was && grayDisplay(was[view.im.apart ? view.row.channel : 0], view.row.at, view.im.dtype);
      reset.disabled = busy || (view.row.shown && !!start && Object.keys(start).every((k) => d[k] === start[k]));
    } else if (im) tell(o.root.querySelector('#ch-sum'), '');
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
    get view() { return view && { plane: view.z, set: view.set, display: displayOf(view) }; },
    /** the image, and its channel, that the panel acts on, by the name of the layer */
    choose(layer) {
      const im = o.image(); if (!im) return; const at = [im, ...(im.beside || [])].map((x, i) => x.channels.findIndex((_, c) => layer === (i ? besideName(i - 1, c) : apartName(c)))), i = at.findIndex((c) => c >= 0);
      chosen = { open: openOf(im), beside: i - 1 }; opened = aim().im.id; before = null; said.textContent = ''; channel = Math.max(0, at[i] || 0); tick();
    },
    refresh: tick,
  };
}

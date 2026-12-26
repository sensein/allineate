// The part of the Channels panel for images opened from other data: how a color image is shown (black and white point, brightness, contrast,
// gamma, saturation, one color as gray), and, for every image, the color around it. The values are the shader controls of the image layer
// (packages/core/src/color.ts), so links and project files carry them. A stack keeps them per contrast: the panel acts on the contrast of
// the image on screen, and names it. Of images that are open together it acts on the first, or on the one chosen with "Adjust". Docs: docs/user/CHANNELS.md.
import { besideName, COLOR_DEFAULT, COLOR_GRAYS, COLOR_RANGE, colorDisplay, colorSetName, colorSetOf, contrastsOf, isAsStored, isColorShader, isColorStack, withColorDisplay } from './core.js';

const CSS = `
body.hw-image #chanpanel .ch-slab { display:none; }
#chanpanel .ci-bar { display:flex; flex-wrap:wrap; gap:4px 6px; align-items:center; margin-top:6px; font-size:12.5px; }
#chanpanel .ci-bar :is(button, select, input[type=color]) { width:auto; margin:0; padding:2px 8px; font-size:12px; }
#chanpanel .ci-bar input[type=color] { width:30px; height:24px; padding:0 1px; }
#chanpanel .ci-bar label { display:inline-flex; gap:4px; align-items:center; margin:0; color:var(--ink); font-size:12.5px; }
#chanpanel .ci-bar input[type=checkbox] { width:auto; margin:0; }
#chanpanel #ci-of { font-weight:600; font-size:12.5px; margin-top:6px; }
#chanpanel #ci .ch-grid { grid-template-columns:72px 1fr 40px; }
#chanpanel #ci [hidden], #chanpanel [hidden]:is(#ci, #ci-other, #ci-of) { display:none; }
#darknote { position:absolute; left:50%; transform:translateX(-50%); top:34px; width:max-content; max-width:calc(100% - 40px); box-sizing:border-box; margin:0; padding:5px 10px;
  border:1px solid #777; border-radius:8px; background:rgba(20,21,26,.95); color:#eee; font-size:13px; z-index:5; }
#darknote[hidden], #notes:has(> p:not([hidden])) ~ #darknote { display:none; }
#darknote button { width:auto; margin:0 0 0 8px; padding:1px 8px; }
`;
const percent = (v) => `${+(v * 100).toFixed(1)}%`, plain = (v) => v.toFixed(2);
const SLIDERS = [['black', 'Black point', percent], ['white', 'White point', percent], ['brightness', 'Brightness', plain], ['contrast', 'Contrast', plain], ['gamma', 'Gamma', plain], ['saturation', 'Saturation', plain]];
const GROUND_KEY = 'allineate.background';                                        // kept for the tab
const GROUNDS = [['#000000', 'Black'], ['#808080', 'Gray'], ['#ffffff', 'White']];
const plainName = (im) => im.name.replace(/\.ome\.zarr$/, '');
const GAP = 0.004;                                                              // black point and white point do not meet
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
  const reset = el('button', { type: 'button', id: 'ci-reset', title: 'Shows the image as stored' }, 'Reset');
  const gray = el('select', { id: 'ci-gray', title: 'Shows the image in color, or one of its colors in gray' }, ...COLOR_GRAYS.map((t, i) => el('option', { value: i }, i ? `${t} in gray` : t)));
  const invert = el('input', { type: 'checkbox', id: 'ci-invert' }), inverted = el('label', {}, invert, 'Invert');
  const rows = SLIDERS.map(([k, label, text]) => {
    const [min, max, step] = COLOR_RANGE[k], input = el('input', { type: 'range', id: `ci-${k}`, min, max, step, title: label, 'aria-label': label });
    input.oninput = () => edit({ [k]: +input.value }, k);
    return { k, input, text, out: el('output', { id: `ci-${k}-v` }), label: el('span', {}, label) };
  });
  const of = el('div', { id: 'ci-of' }), said = el('p', { class: 'note', id: 'ci-status', role: 'status' });
  const own = el('div', { id: 'ci', hidden: '' }, of, el('div', { class: 'ci-bar' }, el('label', {}, 'View ', gray), inverted, auto, reset),
    el('div', { class: 'ch-grid' }, ...rows.flatMap((r) => [r.label, r.input, r.out])), said,
    el('p', { class: 'note' }, 'For looking only: labels, exports and models keep the stored values.'));
  const other = el('p', { class: 'note', id: 'ci-other', hidden: '' });
  const color = el('input', { type: 'color', id: 'bg-color', title: 'Another color', 'aria-label': 'Another background color' });
  const grounds = GROUNDS.map(([c, t]) => { const b = el('button', { type: 'button', 'data-ground': c }, t); b.onclick = () => ground(c); return b; });
  color.oninput = () => ground(color.value);
  o.root.querySelector('summary').after(own, other);
  o.root.append(el('div', { class: 'ci-bar', id: 'bgrow', role: 'group', 'aria-label': 'Background' }, el('span', {}, 'Background'), ...grounds, color));
  const text = el('span'), brighten = el('button', { type: 'button', id: 'dark-fix' }, 'Brighten it'), away = el('button', { type: 'button', id: 'dark-no', title: 'Leave it as it is', 'aria-label': 'Leave it as it is' }, '×');
  const dark = el('p', { id: 'darknote', role: 'status', hidden: '' }, text, brighten, away); o.main.append(dark);

  let opened = '';                                                              // the image the lines of the panel are about
  let view = null;                                                              // what the panel acts on: { h, im, z, set, layer, controls }
  let dragging = false;
  const kept = () => { try { const c = sessionStorage.getItem(GROUND_KEY); return /^#[0-9a-f]{6}$/i.test(c || '') ? c : null; } catch (e) { return null; } };
  const hook = () => { const h = o.hook(); return h && h.ready && h.core && h.colorLook ? h : null; };
  const openOf = (im) => [im.id, ...(im.beside || []).map((b) => b.zarr.zarr)].join();   // the same first image with others beside it is another view
  let chosen = { open: '', beside: -1 };                                          // of images that are open together: the one that the person adjusts; -1: the first
  /** the image that the panel is about: { im, layer (its name; '': the first color image) } */
  function aim() {
    const im = o.image(), b = im && im.beside && chosen.open === openOf(im) ? im.beside[chosen.beside] : null;
    return b ? { im: { ...b, id: `${im.id}+${chosen.beside}`, shape: 'plane' }, beside: chosen.beside, layer: besideName(chosen.beside) } : { im, beside: -1, layer: '' };
  }
  const layerIn = (h, name) => h.core.layers().find((l) => l.type === 'image' && isColorShader(l.shader) && (!name || l.name === name));
  function look() {
    const h = hook(), { im, beside, layer } = aim(), key = im ? im.id : ''; view = null; if (key !== opened) { opened = key; said.textContent = ''; } if (!h || !im || !im.rgb || im.apart) return;
    const l = layerIn(h, layer); if (!l) return;
    const z = isColorStack(im) ? Math.max(0, Math.min(im.size[0] - 1, o.plane())) : 0;
    view = { h, im, beside, z, set: colorSetOf(im, z), layer: l.name, controls: l.shaderControls || {} };
  }
  const put = (v, change, set = v.set) => { v.controls = withColorDisplay(v.controls, change, set); v.h.core.patchLayer(v.layer, { shaderControls: v.controls }); render(); };
  function edit(change, moved) {
    look(); if (!view) return;
    const now = { ...colorDisplay(view.controls, view.set), ...change };
    if (now.white - now.black < GAP) { if (moved === 'white') now.black = Math.max(0, now.white - GAP); else now.white = Math.min(1, now.black + GAP); }
    if (now.white - now.black < GAP) { now.black = Math.min(now.black, 1 - GAP); now.white = Math.max(now.white, GAP); }
    said.textContent = ''; put(view, now);
  }
  /** black and white point of plane `z` from its pixels: those in view, or all of them */
  async function fit(z, whole) {
    look(); const v = view; if (!v) return;
    const set = colorSetOf(v.im, z), was = colorDisplay(v.controls, set);
    said.textContent = 'Reading the image…'; auto.disabled = brighten.disabled = true;
    try {
      const r = await v.h.colorLook({ plane: z, gray: was.gray, whole, beside: v.beside });
      look(); if (!view || view.im.id !== v.im.id || view.h !== v.h) return;                                      // another image was opened meanwhile
      if (!r) { said.textContent = 'There is no image in view.'; return; }
      put(view, { black: r.black, white: r.white, brightness: 0, contrast: 1, gamma: r.gamma }, set); said.textContent = '';
    } catch (e) { said.textContent = `The image could not be read: ${e.message}`; o.log(`automatic brightness: ${e.message}`, 'error'); } finally { auto.disabled = brighten.disabled = false; }
  }
  auto.onclick = () => { look(); if (view) fit(view.z, false); };
  reset.onclick = () => { look(); said.textContent = ''; if (view) put(view, null); };
  gray.onchange = () => edit({ gray: +gray.value, ...(+gray.value ? {} : { invert: 0 }) });
  invert.onchange = () => edit({ invert: invert.checked ? 1 : 0 });
  function ground(c) { const h = hook(); if (h) { h.background(c); try { sessionStorage.setItem(GROUND_KEY, c); } catch (e) { /* no storage: for this image only */ } render(); } }

  // ---- an image that is dark over most of its tissue: a line at the image offers "Auto", once per contrast
  const left = new Set(), fixed = new Set(), looks = new Map();                 // contrasts to leave as they are, those brightened here, and what was found per plane
  let noted = null;
  const keyOf = (im, set) => `${im.id}|${set}`;
  function findDark() {
    noted = null; if (!view) return;
    const { h, im, z } = view, v = h.views && h.views.on ? h.views.info() : null, planes = v && v.on ? [z, ...v.views.map((q) => q.plane)] : [z];
    for (const p of new Set(planes)) {
      const set = colorSetOf(im, p), id = `${im.id}|${p}`; const key = keyOf(im, set); if (left.has(key)) continue;
      if (!isAsStored(colorDisplay(view.controls, set))) { if (!fixed.has(key)) continue; noted = { im, plane: p, set, here: p === z, bright: true }; return; }
      if (!looks.has(id)) { if (h.imageState() !== 'shown') continue; looks.set(id, null); h.colorLook({ plane: p, whole: true, beside: view.beside }).then((r) => looks.set(id, r), () => {}); }
      if (looks.get(id)?.dark) { noted = { im, plane: p, set, here: p === z }; return; }
    }
  }
  brighten.onclick = async () => {
    const q = noted; if (!q) return;
    if (q.bright) { look(); if (view) put(view, null, q.set); } else { fixed.add(keyOf(q.im, q.set)); await fit(q.plane, !q.here); }
    tick();
  };
  away.onclick = () => { if (noted) left.add(keyOf(noted.im, noted.set)); tick(); };

  const setVal = (e, v) => { if (document.activeElement === e && (dragging || e.type === 'color')) return; if (e.type === 'checkbox') e.checked = !!v; else e.value = String(v); };
  function render() {
    const h = hook(), im = o.image(), several = !!(im && im.beside && im.beside.length);
    own.hidden = !view; other.hidden = !im || !!view;
    if (!other.hidden) other.textContent = !h ? 'The image is loading.' : several ? 'Press "Adjust" at an image in the list "Images" to set its brightness and colors.' : 'The brightness of this image is set in the panel of the viewer: right-click the name of the layer.';
    if (view) {
      const d = colorDisplay(view.controls, view.set), many = contrastsOf(view.im).length > 1, name = colorSetName(view.im, view.set);
      of.hidden = !several && !isColorStack(view.im); of.textContent = several ? `Settings for ${plainName(view.im)}` : many ? `Settings for ${name}` : 'Settings for all images'; of.title = several ? '"Adjust" in the list "Images" chooses the image' : '';
      o.root.querySelector('#ch-sum').textContent = many ? `· ${name}` : '';
      for (const r of rows) { setVal(r.input, d[r.k]); r.out.textContent = r.text(d[r.k]); }
      setVal(gray, d.gray); setVal(invert, d.invert); inverted.hidden = !d.gray;
      const s = rows.find((r) => r.k === 'saturation'); s.label.hidden = s.input.hidden = s.out.hidden = d.gray > 0;
      reset.disabled = Object.keys(COLOR_DEFAULT).every((k) => d[k] === COLOR_DEFAULT[k]);
    } else if (im) o.root.querySelector('#ch-sum').textContent = '';
    const c = h ? h.background() : null; for (const b of [...grounds, color]) b.disabled = !h;
    if (c) { setVal(color, c); for (const b of grounds) { const on = b.dataset.ground === c; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); } }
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
  return { /** the background chosen in this tab, for the state of the next image */ ground() { const c = kept(); return c ? { crossSectionBackgroundColor: c, projectionBackgroundColor: c } : {}; }, get view() { return view && { plane: view.z, set: view.set, display: colorDisplay(view.controls, view.set) }; }, /** the image that the panel acts on, by the name of its layer */ choose(layer) { const im = o.image(); if (im) chosen = { open: openOf(im), beside: (im.beside || []).findIndex((b, i) => layer === besideName(i) || layer.startsWith(`${besideName(i)}, `)) }; tick(); }, refresh: tick };
}

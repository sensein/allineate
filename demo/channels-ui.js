// Channel manager (issue #18): a panel next to the Neuroglancer view (the UI modes place it: beside the view in Explore and
// Annotate, in Workbench's controls). It offers the other stains imaged in the same acquisition as the main stain (the Data
// section's stain; same voxel grid) as channels, and lists every channel (image layer) and model result
// (segmentation layer) of the view with its display: color or fire LUT, window, gamma, opacity, solo / mute, presets and
// blending. Edits go to the live layers through the viewer core (core.patchLayer: the image is not reloaded); adding or
// removing a channel rebuilds the layer list (core.setLayers). The pure logic (state, presets, shader, link form) is
// demo/channels.js, built from packages/app/src/channels.ts. Docs: docs/user/CHANNELS.md.
import {
  CHANNEL_SHADER, PRESETS, acquisitionStains, applyPreset, asChannelLayer, autoWindow, backTo, channelControls, channelKind, channelState, channelVolume,
  isOriginal, isShown, keepColors, rangesKept, startWith, layerPatches, memoryOf, offsetTransform, paletteColor, parseChannelState, parseStainList, sameSpacing, sampleBox, serializeChannelState, SP_TOL,
  setBlend, setDisplay, setMuted, setOverlay, setSolo, tissueWindow, zarrIdsOf,
} from './channels.js';
import { Slab, Zarr } from './zarr.js';
import { ZARR_URL, virtualUrl } from './ng-state.js';

const CSS = `
#chanpanel .ch-bar { display:flex; flex-wrap:wrap; gap:4px; margin-top:6px; }
#chanpanel .ch-bar button { width:auto; margin:0; padding:2px 8px; font-size:12px; }
#chanpanel .ch-stains label { display:inline-flex; gap:4px; align-items:center; margin:4px 10px 0 0; color:var(--ink); font-size:12.5px; }
#chanpanel .ch-stains input { width:auto; margin:0; }
#chanpanel .ch-row { border:1px solid var(--line); border-radius:6px; padding:6px 7px; margin-top:6px; }
#chanpanel .ch-row.off { opacity:.55; }
#chanpanel .ch-head { display:flex; align-items:center; gap:6px; }
#chanpanel .ch-head input[type=color] { width:26px; height:22px; padding:0 1px; border:1px solid var(--line); border-radius:4px; flex:none; }
#chanpanel .ch-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:12.5px; }
#chanpanel .ch-head button { width:auto; margin:0; padding:1px 7px; font:600 11px/1.6 system-ui; flex:none; }
#chanpanel button.on { background:var(--accent); color:#fff; border-color:var(--accent); }
#chanpanel .ch-grid { display:grid; grid-template-columns:52px 1fr 34px; gap:1px 6px; align-items:center; margin-top:4px; font-size:11.5px;
  color:var(--muted); }
#chanpanel .ch-grid input[type=range] { width:100%; margin:0; }
#chanpanel .ch-grid select { padding:1px 4px; font-size:12px; }
#chanpanel .ch-grid output { font:11px ui-monospace, monospace; text-align:right; }
#chanpanel .ch-grid button { width:auto; margin:0; padding:0 4px; font-size:11px; }
#chanpanel .ch-note { font-size:11.5px; color:var(--muted); margin-top:3px; }
#chanpanel .ch-ov { display:flex; align-items:center; gap:6px; margin-top:5px; font-size:12px; }
#chanpanel .ch-ov input[type=checkbox] { width:auto; margin:0; }
#chanpanel .ch-ov span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
#chanpanel .ch-ov input[type=range] { width:90px; margin:0; }
`;
const PRESET_LABEL = { original: 'Original', gray: 'Gray', fire: 'Fire', 'red-green': 'Red-green', composite: 'Composite' };
const SLIDERS = [['lo', 'window lo', 0, 12, 0.05], ['hi', 'window hi', 0, 12, 0.05], ['gamma', 'gamma', 0.2, 3, 0.05], ['opacity', 'opacity', 0, 1, 0.01]];
const fmtSp = (sp) => sp.map((x) => x.toFixed(3)).join(' x ');
/** an element with attributes (strings) and children (elements or text, never parsed as markup) */
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  e.append(...kids);
  return e;
}

/**
 * o.root: the <details id="chanpanel"> element; o.assets: demo/assets.json rows; o.hook(): the Neuroglancer page's window.__hwNg
 * (null while it starts); o.at(): the sidebar choice { sub, sample, session, stain, mode, swOk, values }; o.geometry(): level-0 grid
 * of the open view { sp, origin, ids } (null before the first open); o.order: stain order; o.log(msg, kind); o.setPrimary(stain).
 */
export function installChannels(o) {
  const style = document.createElement('style'); style.textContent = CSS; document.head.append(style);
  const byZarr = new Map(o.assets.map((a) => [a.zarr, a]));
  const known = [...new Set(o.assets.map((a) => a.stain))];
  const stainOf = (l) => { for (const id of zarrIdsOf(l)) { const a = byZarr.get(id); if (a) return a.stain; } return undefined; };
  let extras = [];          // stains shown as channels next to the sidebar's stain (kept when the sample changes)
  let memory = null;        // what the viewer does not show: solo, the visibility under it, the last preset (channels.js)
  let state = null;         // the channel state on screen
  let start = null;         // what was on screen before the person changed colors (#482)
  let changed = false;      // they did: `start` stays as it is
  let linked = null;        // `start` of the link that is being opened
  let sig = '';             // the layer list `state` was read from
  let rowsKey = '';         // channels and overlays the rows were built for
  let stainsKey = '';
  let dragging = false;
  const core = () => { const h = o.hook(); return h && h.ready && h.core ? h.core : null; };
  const available = () => { const a = o.at(); return acquisitionStains(o.assets, a, a.stain, o.order); };

  o.root.replaceChildren(
    el('summary', { style: 'cursor:pointer;font-weight:600' }, 'Channels ', el('span', { id: 'ch-sum', style: 'font-weight:400;color:var(--muted)' })),
    el('p', { class: 'note ch-intro' }, 'Stains imaged in the same acquisition share one voxel grid: add them as channels, blended additively. '
      + 'The first channel is the main stain and the model input.'),
    el('div', { class: 'ch-stains', id: 'ch-stains' }),
    el('div', { class: 'ch-bar', id: 'ch-presets' }, ...['original', ...PRESETS].map((p) => el('button', { 'data-preset': p,
      title: p === 'original' ? 'the stains and colors on screen before you changed colors' : `preset: ${p}` }, PRESET_LABEL[p]))),
    el('label', { class: 'check', title: 'Off: each channel covers the ones before it' }, el('input', { type: 'checkbox', id: 'ch-additive', checked: '' }),
      ' Add the channels up'),
    el('div', { id: 'ch-rows' }),
    el('div', { id: 'ch-ovs' }),
    el('p', { class: 'note', id: 'ch-status' }));
  const $ = (id) => o.root.querySelector('#' + id);
  const status = (t, err = false) => {
    $('ch-status').textContent = t; $('ch-status').style.color = err ? '#d33' : '';
    if (t) o.log('channels: ' + t, err ? 'error' : 'info');
  };

  // ---- reading the view
  function read(force = false) {
    const c = core(); if (!c) return false;
    const layers = c.layers();
    const s = JSON.stringify(layers.map((l) => [l.name, l.type, l.visible, l.opacity, l.blend, l.shader && l.shader.slice(0, 40), l.shaderControls,
      l.selectedAlpha, l.source]));
    if (!force && s === sig) return false;
    sig = s; state = channelState(layers, { stainOf, memory }); memory = memoryOf(state);
    if (!start && linked) { start = linked; changed = true; }
    linked = null; follow();
    const first = state.channels[0];
    if (first && first.stain === o.at().stain) {                              // the view is the sidebar's: its channels are the extras
      const av = new Set(available().map((x) => x.stain));                     // (not a stain Explore opened hidden and nobody has shown or edited)
      extras = state.channels.slice(1).filter((ch) => ch.kind !== 'plain' || isShown(state, ch)).map((ch) => ch.stain).filter((st) => st && av.has(st));
    }
    return true;
  }
  const follow = () => { ({ start, changed } = keepColors(state, start && { start, changed })); };
  /** back to the stains and colors from before the first change */
  function original() {
    read(); if (!state || !start) return;
    const kept = rangesKept(state, start), was = start; changed = false; commit(backTo(state, was));
    status(kept ? 'original colors; the range and gamma that you set are kept' : '');
  }
  function commit(next) {
    const c = core(); if (!c || !state) return;
    for (const { layer, patch } of layerPatches(state, next)) c.patchLayer(layer, patch);
    state = next; memory = memoryOf(next); sig = ''; follow();
    render();
  }
  const edit = (f) => { if (!state && !read(true)) return; commit(f(state)); };
  /** an edit that Original takes back, also when it changes no color: a preset, solo, mute */
  const recolor = (f) => { read(); if (!state) return; changed = true; commit(f(state)); };

  // ---- channel layers: build, add, remove
  /**
   * the image layer of `stain` in the open view's acquisition (g: sidebar choice + level-0 grid of the first channel). `live`: the
   * view is open, so the stitched slab's URL comes from its Neuroglancer page's builder, with that page's token (issue #73: the
   * service worker refuses a URL without one); a new view's state goes without one (its page points it at its own token).
   */
  async function channelLayer(stain, g, idx, live = false) {
    const rows = available().find((x) => x.stain === stain)?.rows;
    if (!rows) throw new Error(`${stain} was not imaged in this acquisition`);
    let source, name;
    if (g.mode === 'slab' && g.swOk) {                                         // our stitched slab of this stain, on the first channel's grid
      const z = new Slab(rows.map((r) => r.zarr)); await z.init(true);
      const L0 = z.levels[0];
      if (!sameSpacing(L0.sp, g.sp, SP_TOL)) throw new Error(`${stain} has voxel size ${fmtSp(L0.sp)} um, the view ${fmtSp(g.sp)} um`);
      const h = live ? o.hook() : null;
      if (live && !(h && h.volumes && h.volumes.slabUrl)) throw new Error('the viewer has not started');
      const url = live ? h.volumes.slabUrl(z.listed, g.values) : 'precomputed://' + virtualUrl(z.listed, g.values, location.href);
      const t = offsetTransform(g.origin, L0.origin, g.sp);
      source = t ? { url, transform: t } : url; name = `${stain} slab (${z.listed.length} strips, stitched)`;
    } else if (g.mode === 'slab') {                                            // no service worker: Neuroglancer's own multi-source layer
      source = rows.map((r) => ZARR_URL(r.zarr)); name = `${stain} slab (${rows.length} strips)`;
    } else {                                                                   // one strip: the same strip (chunk) of this stain
      const chunk = byZarr.get(g.ids[0])?.chunk, row = rows.find((r) => r.chunk === chunk);
      if (!row) throw new Error(`${stain} has no strip ${chunk}`);
      source = ZARR_URL(row.zarr); name = `${stain} strip`;
    }
    const d = { color: paletteColor(idx), lut: 'color', lo: 4, hi: 9, contrast: 1, brightness: 0, gamma: 1 };
    return { type: 'image', name, source, tab: 'rendering', shader: CHANNEL_SHADER, shaderControls: channelControls(d), opacity: 1, blend: 'additive' };
  }
  /**
   * a new view (shell open(), not a link): the extra channels this acquisition has, after the first image layer. A stain the
   * view already holds (Explore opens the other stains as hidden layers, issue #150) is left as it is. Returns the channels it
   * added, as { stain, layer }.
   */
  async function decorate(st, g) {
    const a = o.at(), have = new Set(available().map((x) => x.stain)), present = new Set(st.layers.filter((l) => l.type === 'image').map(stainOf));
    const want = extras.filter((s) => s !== a.stain && have.has(s) && !present.has(s));
    const i = st.layers.findIndex((l) => l.type === 'image');
    if (!want.length || i < 0) return [];
    const made = [], added = [], failed = [];
    for (const s of want) {
      try { const l = await channelLayer(s, { ...a, ...g }, made.length + 1); made.push(l); added.push({ stain: s, layer: l.name }); } catch (e) { failed.push(e.message); }
    }
    if (made.length) {
      const first = asChannelLayer(st.layers[i], a.stain, paletteColor(0));
      st.layers.splice(i, 1, first, ...made);
      if (st.selectedLayer) st.selectedLayer.layer = first.name;
      memory = null;
    }
    if (failed.length) status('left out: ' + failed.join('; '), true);
    return added;
  }
  async function addStain(stain) {
    const c = core(), g = o.geometry(); if (!c || !g) return;
    status(`adding ${stain}...`);
    try {
      const n = c.layers().filter((l) => l.type === 'image').length, layer = await channelLayer(stain, { ...o.at(), ...g }, n, true);
      if (core() !== c) return;                                                // another slab was opened meanwhile
      c.setLayers((cur) => {
        const i = cur.findIndex((l) => l.type === 'image');
        if (i >= 0 && channelKind(cur[i]) === 'plain') cur[i] = asChannelLayer(cur[i], o.at().stain, paletteColor(0));
        let last = -1; cur.forEach((l, k) => { if (l.type === 'image') last = k; });
        cur.splice(last + 1, 0, layer); return cur;                            // after the channels, below the model results
      });
      const as = !changed; start = as ? null : start; read(true); if (!as) start = startWith(start, state);   // the colors that come with it are the page's
      status(`${stain} added`);
    } catch (e) { if (core() !== c) return; extras = extras.filter((s) => s !== stain); status(`could not add ${stain}: ${e.message}`, true); }
    read(true); render();
  }
  function removeStain(stain) {
    const c = core(); if (!c || !state) return;
    const names = state.channels.slice(1).filter((ch) => ch.stain === stain).map((ch) => ch.layer);
    c.removeLayer((l) => names.includes(l.name)); status(`${stain} removed`); read(true);
    if (state && state.channels.length === 1 && state.channels[0].kind === 'channel') {   // one channel left: white again
      const first = start.channels.find((q) => q.layer === state.channels[0].layer), own = !!first && first.color === paletteColor(0) && first.lut === 'color';   // its color at the start was the page's, for a stain among others: alone it starts gray
      edit((s) => { const g = applyPreset(s, 'gray'); return own ? { ...g, channels: g.channels.map((ch) => ({ ...ch, kind: 'plain' })) } : g; }); if (own) { start = null; changed = false; read(true); }
    }
    render();
  }

  // ---- automatic window: the displayed plane of the channel over the field of view, at the finest level where that is at most
  // 512 x 512 voxels (the virtual slab through the service worker, which asks the Neuroglancer page that already holds it; a zarr
  // strip directly), then percentiles (channels.js autoWindow)
  async function samplePlane(layer, whole = false) {
    const c = core(), l = c && c.layers().find((x) => x.name === layer), vol = l && channelVolume(l);
    if (!vol) throw new Error('not a DANDI image');
    const names = c.dimensionNames(), [ix, iy, iz] = ['x', 'y', 'z'].map((k) => names.indexOf(k)), pos = c.position();
    let fov = null; if (!whole) try { fov = await c.getFov(); } catch { /* no x-y panel: the whole plane */ }
    const range = (i, o) => (fov ? [fov.tl[i] - o, fov.br[i] - o] : [-Infinity, Infinity]);
    if (vol.kind === 'zarr') {
      const zr = new Zarr(vol.ids[0]); await zr.init();
      const L0 = zr.levels[0], off = L0.tr.map((t, a) => t / L0.sp[a]);          // global voxel = local index + translation / voxel size
      const levels = zr.levels.map((L, k) => ({ factor: 2 ** k, size: [L.shape[2], L.shape[1]] }));
      const b = sampleBox(range(ix, off[2]), range(iy, off[1]), levels); if (!b) return new Float32Array(0);
      const L = zr.levels[b.level], z = Math.max(0, Math.min(L.shape[0] - 1, Math.floor((pos[iz] - off[0]) / 2 ** b.level)));
      return zr.crop(b.level, z, z + 1, b.box[2], b.box[3], b.box[0], b.box[1]);    // log(I+1) already
    }
    const info = await (await fetch(vol.url + '/info')).json(), r0 = info.scales[0].resolution;
    const levels = info.scales.map((sc) => ({ factor: sc.resolution[0] / r0[0], size: [sc.size[0], sc.size[1]] }));
    const b = sampleBox(range(ix, vol.offset[0]), range(iy, vol.offset[1]), levels); if (!b) return new Float32Array(0);
    const sc = info.scales[b.level], [cx, cy, cz] = sc.chunk_sizes[0], D = sc.size[2], [bx0, bx1, by0, by1] = b.box;
    const z = Math.max(0, Math.min(D - 1, Math.floor((pos[iz] - vol.offset[2]) / (sc.resolution[2] / r0[2]))));
    const z0 = Math.floor(z / cz) * cz, z1 = Math.min(D, z0 + cz), parts = [];
    for (let y = Math.floor(by0 / cy) * cy; y < by1; y += cy) for (let x = Math.floor(bx0 / cx) * cx; x < bx1; x += cx) {
      const x1 = Math.min(sc.size[0], x + cx), y1 = Math.min(sc.size[1], y + cy), w = x1 - x, n = w * (y1 - y);
      parts.push(fetch(`${vol.url}/${sc.key}/${x}-${x1}_${y}-${y1}_${z0}-${z1}`).then(async (r) => {
        if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
        const a = new Uint16Array(await r.arrayBuffer()), out = [];
        for (let yy = Math.max(y, by0); yy < Math.min(y1, by1); yy++)                // the plane, inside the box
          for (let xx = Math.max(x, bx0); xx < Math.min(x1, bx1); xx++) out.push(Math.log(a[(z - z0) * n + (yy - y) * w + (xx - x)] + 1));
        return out;
      }));
    }
    return Float32Array.from((await Promise.all(parts)).flat());
  }
  async function autoChannel(layer) {
    status('auto window: reading the image...');
    const c = core();
    try {
      const w = autoWindow(await samplePlane(layer));
      if (core() !== c) return;                                                // another slab was opened meanwhile: this window is not for it
      if (!w) { status('auto window: no image data in view', true); return; }
      edit((s) => setDisplay(s, layer, w)); status(`auto window: ${w.lo.toFixed(2)}..${w.hi.toFixed(2)}, gamma ${w.gamma.toFixed(2)}`);
    } catch (e) { if (core() === c) status('auto window failed: ' + e.message, true); }
  }

  // ---- rendering
  function renderStains() {
    const a = o.at(), av = available(), inView = new Set((state ? state.channels : []).map((ch) => ch.stain));
    const key = JSON.stringify([a.sub, a.sample, a.session, a.stain, av.map((x) => x.stain), [...inView]]);
    if (key === stainsKey) return; stainsKey = key;
    const box = $('ch-stains'); box.replaceChildren();
    if (av.length < 2) { box.replaceChildren(el('span', { class: 'note' }, 'Only one stain was imaged in this acquisition.')); return; }
    for (const { stain, rows } of av) {
      const lab = document.createElement('label'), cb = document.createElement('input');
      cb.type = 'checkbox'; cb.dataset.stain = stain; cb.checked = stain === a.stain || inView.has(stain); cb.disabled = stain === a.stain;
      lab.title = stain === a.stain ? 'the main stain: first channel and model input' : `${rows.length} strip(s)`;
      cb.onchange = () => {
        if (cb.checked) { extras = [...new Set([...extras, stain])]; addStain(stain); } else { extras = extras.filter((s) => s !== stain); removeStain(stain); }
      };
      lab.append(cb, document.createTextNode(stain + (stain === a.stain ? ' (model input)' : ''))); box.append(lab);
    }
  }
  function channelRow(ch, i) {
    const row = el('div', { class: 'ch-row', 'data-layer': ch.layer },
      el('div', { class: 'ch-head' }, el('input', { type: 'color', class: 'ch-color', title: 'color of this channel' }), el('span', { class: 'ch-name' }),
        el('button', { class: 'ch-solo', title: 'solo: show only this channel' }, 'S'),
        el('button', { class: 'ch-mute', title: 'mute: hide this channel' }, 'M')),
      el('div', { class: 'ch-grid' }, el('span', {}, 'LUT'),
        el('select', { class: 'ch-lut' }, el('option', { value: 'color' }, 'color'), el('option', { value: 'fire' }, 'fire')),
        el('button', { class: 'ch-auto', title: 'window and gamma from the image in view (this plane)' }, 'auto'),
        ...SLIDERS.flatMap(([k, label, lo, hi, step]) => [el('span', {}, label.replace('window ', '')),
          el('input', { type: 'range', class: `ch-${k}`, min: lo, max: hi, step, title: label }), el('output', { class: `ch-${k}-v` })])),
      el('div', { class: 'ch-note' }));
    const q = (c) => row.querySelector('.' + c);
    q('ch-name').textContent = ch.layer; q('ch-name').title = ch.layer;
    q('ch-color').oninput = (e) => edit((s) => setDisplay(s, ch.layer, { color: e.target.value }));
    q('ch-lut').onchange = (e) => edit((s) => setDisplay(s, ch.layer, { lut: e.target.value }));
    q('ch-solo').onclick = () => recolor((s) => setSolo(s, ch.layer));
    q('ch-mute').onclick = () => recolor((s) => { const c = s.channels.find((x) => x.layer === ch.layer); return setMuted(s, ch.layer, !!c && c.visible); });
    for (const [k] of SLIDERS) q('ch-' + k).oninput = (e) => edit((s) => setDisplay(s, ch.layer, { [k]: +e.target.value }));
    q('ch-auto').onclick = () => autoChannel(ch.layer);
    const custom = ch.kind === 'custom';
    for (const c of ['ch-color', 'ch-lut', 'ch-lo', 'ch-hi', 'ch-gamma', 'ch-auto']) q(c).disabled = custom;
    q('ch-note').textContent = [i === 0 ? 'model input' : '', custom ? 'own shader: only visibility and opacity are set here' : ''].filter(Boolean).join('; ');
    if (i > 0 && ch.stain && ch.stain !== o.at().stain) {                     // run models on this stain instead: it becomes the sidebar stain
      const b = document.createElement('button'); b.textContent = 'make model input'; b.className = 'ch-primary';
      b.title = `make ${ch.stain} the main stain (the first channel, which models run on)`;
      b.style.cssText = 'width:auto;margin:3px 0 0;padding:1px 7px;font-size:11px'; b.onclick = () => o.setPrimary(ch.stain); q('ch-note').append(b);
    }
    return row;
  }
  function overlayRow(ov) {
    const row = el('div', { class: 'ch-ov', 'data-layer': ov.layer },
      el('input', { type: 'checkbox', class: 'ov-vis', title: 'show this result' }), el('span', { title: ov.layer }, ov.layer),
      el('input', { type: 'range', class: 'ov-op', min: 0, max: 1, step: 0.01, title: 'opacity of the segments' }), el('output', { class: 'ov-op-v' }));
    row.querySelector('.ov-vis').onchange = (e) => edit((s) => setOverlay(s, ov.layer, { visible: e.target.checked }));
    row.querySelector('.ov-op').oninput = (e) => edit((s) => setOverlay(s, ov.layer, { opacity: +e.target.value }));
    return row;
  }
  const setVal = (el, v) => {                                                 // leave alone what the person is editing
    if (!el || document.activeElement === el || (dragging && el.type === 'range')) return;
    if (el.type === 'checkbox') el.checked = !!v; else el.value = String(v);
  };
  function render() {
    renderStains();
    const s = state, n = s ? s.channels.length : 0;
    const more = available().length - 1;
    if (!document.body.classList.contains('hw-image')) $('ch-sum').textContent = !s ? '' : n > 1 ? '· ' + s.channels.map((c) => c.stain || '?').join(' + ') + (s.solo ? ' (solo)' : '')
      : more > 0 ? `· ${more} more stain(s) here` : '';
    if (!s) return;
    const key = JSON.stringify([s.channels.map((c) => [c.layer, c.kind, c.stain]), s.overlays.map((v) => v.layer), o.at().stain]);
    if (key !== rowsKey) {
      rowsKey = key;
      $('ch-rows').replaceChildren(...s.channels.map(channelRow));
      const title = Object.assign(document.createElement('div'), { className: 'note', textContent: 'Model results' });
      $('ch-ovs').replaceChildren(...(s.overlays.length ? [title] : []), ...s.overlays.map(overlayRow));
    }
    setVal($('ch-additive'), s.blend === 'additive');
    const chosen = isOriginal(s, start) ? 'original' : s.preset;
    for (const p of o.root.querySelectorAll('[data-preset]')) {
      p.classList.toggle('on', p.dataset.preset === chosen); p.setAttribute('aria-pressed', String(p.dataset.preset === chosen));
    }
    for (const ch of s.channels) {
      const row = [...$('ch-rows').children].find((r) => r.dataset.layer === ch.layer); if (!row) continue;
      const q = (c) => row.querySelector('.' + c);
      setVal(q('ch-color'), ch.color); setVal(q('ch-lut'), ch.lut);
      for (const [k] of SLIDERS) { setVal(q('ch-' + k), ch[k]); q('ch-' + k + '-v').textContent = (+ch[k]).toFixed(2); }
      q('ch-solo').classList.toggle('on', s.solo === ch.layer); q('ch-solo').setAttribute('aria-pressed', String(s.solo === ch.layer));
      q('ch-mute').classList.toggle('on', !ch.visible); q('ch-mute').setAttribute('aria-pressed', String(!ch.visible));
      row.classList.toggle('off', !isShown(s, ch));
    }
    for (const ov of s.overlays) {
      const row = [...$('ch-ovs').children].find((r) => r.dataset.layer === ov.layer); if (!row) continue;
      setVal(row.querySelector('.ov-vis'), ov.visible); setVal(row.querySelector('.ov-op'), ov.opacity);
      row.querySelector('.ov-op-v').textContent = ov.opacity.toFixed(2);
    }
  }

  for (const b of o.root.querySelectorAll('[data-preset]')) b.onclick = () => (b.dataset.preset === 'original' ? original() : recolor((s) => applyPreset(s, b.dataset.preset)));
  $('ch-additive').onchange = (e) => edit((s) => setBlend(s, e.target.checked ? 'additive' : 'default'));
  o.root.addEventListener('pointerdown', () => { dragging = true; });
  window.addEventListener('pointerup', () => { dragging = false; });
  o.root.addEventListener('toggle', () => { if (o.root.open) { read(true); render(); } });
  let tick = 0;
  setInterval(() => {                                                          // follow the view (model runs, Neuroglancer's own panel, links)
    tick++;
    if (document.visibilityState !== 'visible' || (!o.root.open && tick % 4)) return;
    if (read() || !state) render(); else renderStains();
  }, 700);

  return {
    decorate, stainOf, original,
    /** the range of a stain where the views of a set combine several (issue #306), from the whole plane on screen, or `here`: from its part on screen; null: hardly any tissue in it */
    rangeOf: async (layer, here = false) => tissueWindow(await samplePlane(layer, !here)),
    /** a new Neuroglancer frame (open()): forget the previous view's layers, and drop their rows (until the new view is read,
     * their controls would act on layers that are gone: "auto" failed with "not a DANDI image") */
    reset() { state = start = null; changed = false; sig = ''; rowsKey = ''; $('ch-rows').replaceChildren(); $('ch-ovs').replaceChildren(); status(''); },
    /** channel state for a link (`ui.ch`), or null for a plain single-stain view */
    linkState() {
      read();
      if (!state || !(state.channels.length > 1 || state.solo || state.channels.some((c) => c.kind === 'channel'))) return null;
      return serializeChannelState(state, changed && !isOriginal(state, start) ? start : null);
    },
    /** before the first open: a link's channel state (solo, visibility under it) and a deep link's `?channels=` */
    restore(ch, list) {
      const p = parseChannelState(ch);
      if (p) { memory = memoryOf(p); linked = p.start || null; extras = p.channels.slice(1).map((c) => c.stain).filter(Boolean); }
      const l = parseStainList(list, known); if (l.length) extras = l;
    },
    /** the sidebar stain becomes `stain`: the previous one becomes an extra channel in its place */
    swap(prev, stain) { if (prev && prev !== stain && extras.includes(stain)) extras = extras.map((s) => (s === stain ? prev : s)); },
    get state() { return state; },
    auto: autoChannel,
    get extras() { return [...extras]; },
    refresh() { read(true); render(); },
  };
}

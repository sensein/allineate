// The stains of a slab as channels (issue #18), for the panel that shows the settings of every image (packages/app/site/color-ui.js, #374): which stains are
// there, how each is shown, the colors of all of them (#549), the way back to the start (#482), and the model results of the view. It offers the other stains
// imaged in the same acquisition as the main stain (the Data section's stain; same voxel grid). Edits go to the live layers through the viewer
// core (core.patchLayer: the image is not reloaded); adding or removing a channel rebuilds the layer list (core.setLayers). The pure logic
// (state, colors, shader, link form) is packages/app/site/channels.js, built from packages/app/src/channels.ts. Docs: docs/user/CHANNELS.md.
import {
  CHANNEL_SHADER, acquisitionStains, asChannelLayer, autoWindow, channelControls, channelFromLayer, channelState, channelVolume,
  distinctColors, isDistinct, isOriginal, isStainReset, isOpeningRange, isShown, isWhite, fitted, showOnly, openedAs, originalColors, rangesKept, resetStain, setShown, layerPatches, memoryOf, offsetTransform, paletteColor, parseChannelState, parseStainList, sameSpacing, sampleBox, serializeChannelState, SP_TOL, STAIN_NOTES,
  backToLook, backToRange, isLook, rangeSet, setBlend, setDisplay, setOverlay, tissueWindow, zarrIdsOf,
} from './channels.js';
import { Slab, Zarr } from './zarr.js';
import { ZARR_URL, virtualUrl } from './ng-state.js';

const CSS = `
#chanpanel .ch-ov { display:flex; align-items:center; gap:6px; margin-top:5px; font-size:12px; }
#chanpanel .ch-ov input[type=checkbox] { width:auto; margin:0; }
#chanpanel .ch-ov span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
#chanpanel .ch-ov input[type=range] { width:90px; margin:0; }
#chanpanel .ch-ov output { font:11px ui-monospace, monospace; text-align:right; }
#chanpanel #ch-status:empty { display:none; }
`;
const fmtSp = (sp) => sp.map((x) => x.toFixed(3)).join(' x ');
/** an element with attributes (strings) and children (elements or text, never parsed as markup) */
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  e.append(...kids);
  return e;
}

/** what a person reads after Auto */
export const AUTO_SAYS = {
  tissue: 'Set from the tissue in view.', view: 'Set from all that is in view: here tissue and background are not clearly apart.', stored: 'Shown as stored: it needs no change.', none: 'Nothing was changed: there is no tissue in view, or all of it is equally bright.',
  together: 'Set for the stains together. For one stain: “Only”, then Auto.',
};
/**
 * o.root: the <details id="chanpanel"> element; o.assets: the strips (dandi-files.js), o.find(id): one of them by its id; o.hook(): the Neuroglancer page's window.__hwNg
 * (null while it starts); o.at(): the sidebar choice { sub, sample, session, stain, mode, swOk, values }; o.geometry(): level-0 grid
 * of the open view { sp, origin, ids } (null before the first open); o.order: stain order; o.log(msg, kind).
 */
export function installChannels(o) {
  const style = document.createElement('style'); style.textContent = CSS; document.head.append(style);
  const stainOf = (l) => { for (const id of zarrIdsOf(l)) { const a = o.find(id); if (a) return a.stain; } return undefined; };
  let listed = -1, known = [], order = o.order;   // the stains of the list, which can come after this is installed
  const stainsNow = () => { if (listed !== o.assets.length) { listed = o.assets.length; known = [...new Set(o.assets.map((a) => a.stain))]; order = [...new Set([...o.order, ...known.slice().sort()])]; } return known; };
  let extras = [];          // stains shown as channels next to the sidebar's stain (kept when the sample changes)
  const placeOf = (stain) => { stainsNow(); return order.indexOf(stain); }, colorFor = (stain) => paletteColor(Math.max(0, placeOf(stain)));   // the color of a stain beside others, until it is given one: the same in every view
  let memory = null;        // what the viewer does not show: solo, the visibility under it, which stains a person made gray (channels.js)
  let state = null;         // the channel state on screen
  let opened = null;        // how the view opened: the way back (#482)
  let linked = null;        // that of the link that is being opened
  let sig = '';             // the layer list `state` was read from
  let rowsKey = '';         // model results the rows were built for
  let fresh = false;        // the page made this view: no link, project or file gave its settings
  let bare = null;          // of a link: its layers with nothing of their own, so that the page may choose their range beside others
  const fits = new Map();   // the range measured for a stain in this view, so that Channels and the views side by side have the same
  const asked = new Set();  // layers whose measured range was put in or is being read
  let linkedFits = new Map(), linkedOurs = new Set(), linkedAutos = [], failed = 0;               // the ranges that a link holds: measured, and set by Auto
  const autos = new Map();  // the range that Auto gave a stain when the image opened. No person set it: beside others the stain gets the range for that
  const isAuto = (ch) => { const a = autos.get(ch.stain); return !!a && ['lo', 'hi', 'gamma'].every((k) => ch[k] === a[k]) && atRest(ch); }, atRest = (ch) => ch.brightness === 0 && ch.contrast === 1;
  const held = new Set();   // those of them that show the range of the opening while another slab is beside this one
  const forget = (layer) => { const ch = state.channels.find((q) => q.layer === layer); if (ch) autos.delete(ch.stain); };   // Reset: the stored range is what the person wants
  const added = new Set();  // layers of stains that the person added to this view
  const waiting = new Set(), tell = () => o.measuring(waiting.size > 0);        // the layers whose range is being measured: the page says so, until a person sets one
  let changedView = () => {}, round = 0;                                      // counts the views, so that the panel knows another one
  let dragging = false, adding = false;
  const core = () => { const h = o.hook(); return h && h.ready && h.core ? h.core : null; };
  const available = () => { const a = o.at(); return acquisitionStains(o.assets, a, a.stain, o.order); };

  o.root.replaceChildren(el('summary', { style: 'cursor:pointer;font-weight:600' }, 'Channels ', el('span', { id: 'ch-sum', style: 'font-weight:400;color:var(--muted)' })));
  const said = el('p', { class: 'note', id: 'ch-status', role: 'status' }), none = el('label', {}, el('input', { type: 'checkbox', disabled: '' }), ' Results of models'), results = el('div', { id: 'ch-ovs' });
  const nothing = el('div', { class: 'ci-bar' }, none, el('span', { class: 'ci-why' }, 'run a model first')); results.append(nothing);
  const status = (t, err = false) => {
    said.textContent = t; said.style.color = err ? '#d33' : '';
    if (t) o.log('channels: ' + t, err ? 'error' : 'info');
  };

  // ---- reading the view
  function read(force = false) {
    const c = core(); if (!c) return false;
    const layers = c.layers();
    const s = JSON.stringify(layers.map((l) => [l.name, l.type, l.visible, l.opacity, l.blend, l.shader && l.shader.slice(0, 40), l.shaderControls,
      l.selectedAlpha, l.source]));
    if (!force && s === sig) return false;
    sig = s;
    if (!bare) {                                                              // the first look at this view
      const l = channelState(layers, { stainOf, memory }), shown = l.channels.filter((ch) => isShown(l, ch)), on = shown.length;
      bare = new Set(l.channels.filter((ch) => ch.kind === 'plain' && isOpeningRange(ch) && (on < 2 || !isShown(l, ch))).map((ch) => ch.layer));
      if (!fresh && on > 1) for (const ch of shown) asked.add(ch.layer);         // several in a link stay as they came
      for (const [k, v] of linkedFits) { fits.set(k, v); } linkedOurs = new Set(linkedFits.keys()); linkedFits = new Map(); for (const [k, v] of linkedAutos) autos.set(k, v); linkedAutos = [];
    }
    state = channelState(layers, { stainOf, placeOf, memory, fitOf }); memory = memoryOf(state);
    if (!opened && linked) opened = openedAs(linked, null);
    linked = null; follow();
    const first = state.channels[0];
    if (first && first.stain === o.at().stain) {                              // the view is the sidebar's: its channels are the extras
      const av = new Set(available().map((x) => x.stain));                     // (not a stain Explore opened hidden and nobody has shown or edited)
      extras = state.channels.slice(1).filter((ch) => ch.kind !== 'plain' || isShown(state, ch)).map((ch) => ch.stain).filter((st) => st && av.has(st));
    }
    return true;
  }
  /** whether the page chose the range of a layer. What came with a link or a file stays as it came */
  const ours = (layer) => fresh || added.has(layer) || !!(bare && bare.has(layer)), fitOf = (ch) => (linkedOurs.has(ch.stain) || ours(ch.layer) ? fits.get(ch.stain) : undefined);
  /** the range of a stain beside others, measured once for a view; null: hardly any tissue in it */
  const reading = new Map();
  function measure(layer, stain) {
    if (fits.has(stain)) return Promise.resolve({ ...fits.get(stain), gamma: 1 });
    const n = round, key = `${n} ${stain}`;
    if (!reading.has(key)) reading.set(key, samplePlane(layer, true).then((v) => { const r = tissueWindow(v); if (r && n === round) fits.set(stain, { lo: r.lo, hi: r.hi }); return r; }).finally(() => reading.delete(key)));
    return reading.get(key);
  }
  /** several stains are shown: each one whose range the page chose gets the one that was measured for it, as beside the MRI (#549) */
  function fitRanges() {
    const h = o.hook(); if (!state || !h) return;
    if (h.sets && h.sets.on) {                                                  // views side by side have their own ranges. Beside another slab a stain has the one of the opening, the same for every slab
      if (!opened) return; const apart = !h.sets.slabs(), of = state.channels.filter((ch) => (apart ? held.has(ch.stain) && autos.has(ch.stain) && atRest(ch) && !rangeSet(opened, state, ch.layer) : isAuto(ch)));
      if (apart) held.clear(); else for (const ch of of) held.add(ch.stain);
      if (of.length) commit(of.reduce((s, ch) => (apart ? setDisplay(s, ch.layer, autos.get(ch.stain)) : backToRange(opened, s, ch.layer)), state)); return;
    }
    const on = state.channels.filter((ch) => isShown(state, ch)), n = round;
    if (on.length < 2) {                                                        // alone again, and nobody has set its range: what Auto found for it when it was alone
      const [ch] = on, a = ch && autos.get(ch.stain); if (a && opened && !isAuto(ch) && atRest(ch) && !rangeSet(opened, state, ch.layer)) commit(setDisplay(state, ch.layer, a)); return;
    }
    const lone = opened ? on.filter(isAuto) : []; if (lone.length) { for (const ch of lone) linkedOurs.add(ch.stain); return commit(fitted(lone.reduce((s, ch) => backToRange(opened, s, ch.layer), state))); }
    for (const { layer, stain } of on.filter((ch) => ch.stain && isOpeningRange(ch) && !asked.has(ch.layer) && (ours(ch.layer) || linkedOurs.has(ch.stain)))) {
      asked.add(layer); waiting.add(layer); tell();
      measure(layer, stain).then((r) => {
        if (!r || n !== round) return;
        if (o.hook() && o.hook().sets && o.hook().sets.on) return void asked.delete(layer);
        const with_ = (s) => ({ ...s, channels: s.channels.map((ch) => (ch.stain === stain ? { ...ch, fit: fits.get(stain) } : ch)) });
        read(true); if (!state) return;
        if (opened && fresh) opened = fitted(with_(opened));                      // the way back is this range too, where several opened together
        commit(fitted(with_(state)));
      }, (e) => { if (n !== round) return; if (++failed < 4) asked.delete(layer); o.log(`channels: the range of ${stain} could not be measured (${e.message})`, 'info'); })
        .finally(() => { if (n === round) { waiting.delete(layer); tell(); } });
    }
  }
  const follow = () => { opened = openedAs(state, opened, added); };
  /** back to the colors of the opening. What is shown stays */
  function original() {
    read(); if (!state || !opened) return;
    const kept = panel.looks.ranged().length > 0 && rangesKept(opened, state); commit(originalColors(opened, state));
    status(kept ? 'original colors; the range and gamma that you set are kept' : '');
  }
  function commit(next) {
    const c = core(); if (!c || !state) return;
    for (const { layer, patch } of layerPatches(state, next)) c.patchLayer(layer, patch);
    state = next; memory = memoryOf(next); sig = ''; follow();
    render(); fitRanges();
  }
  const edit = (f) => { if (!state && !read(true)) return; commit(f(state)); };

  // ---- channel layers: build, add, remove
  /**
   * the image layer of `stain` in the open view's acquisition (g: sidebar choice + level-0 grid of the first channel). `live`: the
   * view is open, so the stitched slab's URL comes from its Neuroglancer page's builder, with that page's token (issue #73: the
   * service worker refuses a URL without one); a new view's state goes without one (its page points it at its own token).
   */
  async function channelLayer(stain, g, live = false) {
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
      const chunk = o.find(g.ids[0])?.chunk, row = rows.find((r) => r.chunk === chunk);
      if (!row) throw new Error(`${stain} has no strip ${chunk}`);
      source = ZARR_URL(row.zarr); name = `${stain} strip`;
    }
    const d = { color: colorFor(stain), lut: 'color', lo: 4, hi: 9, contrast: 1, brightness: 0, gamma: 1 };
    return { type: 'image', name, source, tab: 'rendering', shader: CHANNEL_SHADER, shaderControls: channelControls(d), opacity: 1, blend: 'additive' };
  }
  /**
   * a new view (shell open(), not a link): the extra channels this acquisition has, after the first image layer. A stain the
   * view already holds (Explore opens the other stains as hidden layers, issue #150) is left as it is. Returns the channels it
   * added, as { stain, layer }.
   */
  async function decorate(st, g) {
    fresh = true;
    const a = o.at(), have = new Set(available().map((x) => x.stain)), present = new Set(st.layers.filter((l) => l.type === 'image').map(stainOf));
    const want = extras.filter((s) => s !== a.stain && have.has(s) && !present.has(s));
    const i = st.layers.findIndex((l) => l.type === 'image');
    if (!want.length || i < 0) return [];
    const made = [], added = [], failed = [];
    for (const s of want) {
      try { const l = await channelLayer(s, { ...a, ...g }); made.push(l); added.push({ stain: s, layer: l.name }); } catch (e) { failed.push(e.message); }
    }
    if (made.length) {
      const first = asChannelLayer(st.layers[i], a.stain, colorFor(a.stain));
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
      const layer = await channelLayer(stain, { ...o.at(), ...g }, true);
      if (core() !== c) return;                                                // another slab was opened meanwhile
      read(); const gray = state && state.channels[0] && state.channels[0].gray;
      c.setLayers((cur) => {
        const i = cur.findIndex((l) => l.type === 'image');
        const first = i < 0 ? null : channelFromLayer(cur[i]);
        if (first && first.kind !== 'custom' && !gray && isWhite(first)) {
          const was = cur[i].name; cur[i] = asChannelLayer(cur[i], o.at().stain, colorFor(o.at().stain));
          if (bare && bare.has(was)) bare.add(cur[i].name);                    // the layer has another name now, and still nothing of its own
        }
        let last = -1; cur.forEach((l, k) => { if (l.type === 'image') last = k; });
        cur.splice(last + 1, 0, layer); return cur;                            // after the channels, below the model results
      });
      added.add(layer.name); read(true); commit(setShown(state, state.channels.map((ch) => ch.layer === layer.name || isShown(state, ch))));
      status(`${stain} added`);
    } catch (e) { if (core() !== c) return; extras = extras.filter((s) => s !== stain); status(`could not add ${stain}: ${e.message}`, true); }
    read(true); render();
  }
  function removeStain(stain) {
    const c = core(); if (!c || !state) return;
    const names = state.channels.slice(1).filter((ch) => ch.stain === stain).map((ch) => ch.layer);
    c.removeLayer((l) => names.includes(l.name)); status(`${stain} removed`); read(true);
    render();
  }

  // ---- automatic window: the displayed plane of the channel over the field of view, at the finest level where that is at most
  // 512 x 512 voxels (the virtual slab through the service worker, which asks the Neuroglancer page that already holds it; a zarr
  // strip directly), and the whole plane, coarser; then channels.js autoWindow
  let reads = new AbortController();                                            // the reads of this view: they end when another one opens, since its frame answers them
  async function samplePlane(layer, whole = false) {
    const { signal } = reads;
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
    const info = await (await fetch(vol.url + '/info', { signal })).json(), r0 = info.scales[0].resolution;
    const levels = info.scales.map((sc) => ({ factor: sc.resolution[0] / r0[0], size: [sc.size[0], sc.size[1]] }));
    const [ox, oy] = info.scales[0].voxel_offset, b = sampleBox(range(ix, vol.offset[0] + ox), range(iy, vol.offset[1] + oy), levels); if (!b) return new Float32Array(0);   // counted from the first voxel of the scale
    const sc = info.scales[b.level], [sx, sy, sz] = sc.voxel_offset, [cx, cy, cz] = sc.chunk_sizes[0], D = sc.size[2], [bx0, bx1, by0, by1] = b.box;
    const z = Math.max(0, Math.min(D - 1, Math.floor((pos[iz] - vol.offset[2]) / (sc.resolution[2] / r0[2])) - sz));
    const z0 = Math.floor(z / cz) * cz, z1 = Math.min(D, z0 + cz), parts = [];
    for (let y = Math.floor(by0 / cy) * cy; y < by1; y += cy) for (let x = Math.floor(bx0 / cx) * cx; x < bx1; x += cx) {
      const x1 = Math.min(sc.size[0], x + cx), y1 = Math.min(sc.size[1], y + cy), w = x1 - x, n = w * (y1 - y);
      parts.push(fetch(`${vol.url}/${sc.key}/${sx + x}-${sx + x1}_${sy + y}-${sy + y1}_${sz + z0}-${sz + z1}`, { signal }).then(async (r) => {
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
    status('Reading the image…');
    const c = core();
    try {
      const w = autoWindow(...(await Promise.all([samplePlane(layer), samplePlane(layer, true)])));
      if (core() !== c) return;                                                // another slab was opened meanwhile: this window is not for it
      if (!w) { status(AUTO_SAYS.none, true); return; }
      edit((s) => setDisplay(s, layer, { brightness: 0, contrast: 1, lo: w.lo, hi: w.hi, gamma: w.gamma })); status(AUTO_SAYS[w.of]);
    } catch (e) { if (core() === c) status(`The image could not be read: ${e.message}`, true); }
  }
  /** nobody has set this stain: it is as it is when it opens alone, or has the range that the page measured for it beside others */
  const isOpening = (layer) => { const ch = state && state.channels.find((q) => q.layer === layer), fit = ch && fitOf(ch); return !!ch && atRest(ch) && (isOpeningRange(ch) || !!fit && ch.lo === fit.lo && ch.hi === fit.hi && ch.gamma === 1); };
  /** Auto when the image opens (color-ui.js), from the whole plane: what it found; null: no tissue, or something else has set the range meanwhile */
  async function autoOpening(layer, free) {
    const n = round, plane = await samplePlane(layer, true); if (n !== round) return null; read(); if (!isOpening(layer) || !free()) return null;
    const w = autoWindow(plane); status(AUTO_SAYS[w ? w.of : 'none']); if (!w) return w;
    const d = { lo: w.lo, hi: w.hi, gamma: w.gamma }; autos.set(state.channels.find((q) => q.layer === layer).stain, d); edit((s) => setDisplay(s, layer, d)); return w;
  }
  /** Auto for stains that are shown together: each one gets the range that was measured for it beside others. With the range that suits it alone the sum would be white (#545) */
  async function autoTogether(layers) {
    status('Reading the image…'); const n = round;
    try {
      const got = await Promise.all(state.channels.filter((ch) => ch.stain && layers.includes(ch.layer)).map(async (ch) => [ch.layer, await measure(ch.layer, ch.stain)])); if (n !== round) return;
      edit((s) => got.reduce((t, [layer, r]) => (r ? setDisplay(t, layer, { brightness: 0, contrast: 1, lo: r.lo, hi: r.hi, gamma: 1 }) : t), s)); status(AUTO_SAYS.together);
    } catch (e) { if (n === round) status(`The image could not be read: ${e.message}`, true); }
  }

  // ---- the model results of the view, and what else the page shows of the state
  function overlayRow(ov) {
    const row = el('div', { class: 'ch-ov', 'data-layer': ov.layer },
      el('input', { type: 'checkbox', class: 'ov-vis', title: 'show this result', 'aria-label': `Show ${ov.layer}` }), el('span', { title: ov.layer }, ov.layer),
      el('input', { type: 'range', class: 'ov-op', min: 0, max: 1, step: 0.01, title: 'opacity of the segments', 'aria-label': `Opacity of ${ov.layer}` }), el('output', { class: 'ov-op-v' }));
    row.querySelector('.ov-vis').onchange = (e) => edit((s) => setOverlay(s, ov.layer, { visible: e.target.checked }));
    row.querySelector('.ov-op').oninput = (e) => edit((s) => setOverlay(s, ov.layer, { opacity: +e.target.value }));
    return row;
  }
  const setVal = (el, v) => {                                                 // leave alone what the person is editing
    if (document.activeElement === el || (dragging && el.type === 'range')) return;
    if (el.type === 'checkbox') el.checked = !!v; else el.value = String(v);
  };
  let drawn = null;                                                             // the state that the panel shows
  function render() {
    const s = drawn = state, n = s ? s.channels.length : 0, more = available().length - 1;
    if (!document.body.classList.contains('hw-image')) o.root.querySelector('#ch-sum').textContent = !s ? '' : n > 1 ? '· ' + s.channels.map((c) => c.stain || '?').join(' + ') + (s.solo ? ' (only one)' : '')
      : more > 0 ? `· ${more} more stain(s) here` : '';
    if (s) {
      const key = JSON.stringify(s.overlays.map((v) => v.layer));
      if (key !== rowsKey) { rowsKey = key; results.replaceChildren(...(s.overlays.length ? [el('div', { class: 'note' }, 'Results of models'), ...s.overlays.map(overlayRow)] : [nothing])); }
      for (const ov of s.overlays) {
        const row = [...results.children].find((r) => r.dataset.layer === ov.layer); if (!row) continue;
        setVal(row.querySelector('.ov-vis'), ov.visible); setVal(row.querySelector('.ov-op'), ov.opacity);
        row.querySelector('.ov-op-v').textContent = `${Math.round(ov.opacity * 100)}%`;
      }
    }
    changedView();
  }
  o.root.addEventListener('pointerdown', () => { dragging = true; });
  for (const e of ['pointerup', 'pointercancel']) window.addEventListener(e, () => { dragging = false; });
  o.root.addEventListener('toggle', () => { if (o.root.open) { read(true); render(); } });
  let tick = 0;
  setInterval(() => {                                                          // follow the view (model runs, Neuroglancer's own panel, links)
    tick++;
    if (document.visibilityState !== 'visible' || (!o.root.open && state && tick % 4)) return;
    if (read() || !state || drawn !== state) render();                          // others read the view too (Auto at opening, a link): what they found is drawn here
    fitRanges();
  }, 700);

  /** what the panel shows of a slab, and what it does with it (packages/app/site/color-ui.js) */
  const panel = {
    parts: { said, results },
    onChange(f) { changedView = f; },
    get state() { return state; },
    get key() { return `slab ${round}`; },
    meaning: (stain) => STAIN_NOTES[stain] || '',
    /** the stains of the acquisition, the main one first */
    stains: () => available().map((x) => x.stain),
    /** the other stains of the acquisition that are not in the view: showing one adds it */
    offers() { const inView = new Set(state ? state.channels.map((c) => c.stain) : []), a = o.at(); return state ? available().filter((x) => x.stain !== a.stain && !inView.has(x.stain)).map((x) => x.stain) : []; },
    set(layer, change) { if ('lo' in change || 'hi' in change) { waiting.clear(); tell(); } edit((s) => setDisplay(s, layer, change)); },
    /** shows these channels and no others. A stain that was added comes out again; any other one that is switched off comes back with "Original" */
    show(all) {
      read(); if (!state) return; const off = state.channels.filter((c, i) => isShown(state, c) && !all[i]);
      commit(setShown(state, all));
      if (off.length === 1 && added.has(off[0].layer)) { extras = extras.filter((s) => s !== off[0].stain); removeStain(off[0].stain); }
    },
    only: (layer) => edit((s) => showOnly(s, layer)),
    async add(stain) { extras = [...new Set([...extras, stain])]; adding = true; changedView(); try { await addStain(stain); } finally { adding = false; changedView(); } },
    get adding() { return adding; },
    auto: autoChannel, autoTogether, autoOpening, isOpening, isAuto: (layer) => !!state && state.channels.some((c) => c.layer === layer && isAuto(c)), original, say: status,
    isReset: (layer) => !state || !opened || isStainReset(opened, state, layer),
    reset(layer) { read(); if (!state || !opened) return; forget(layer); status(''); commit(resetStain(opened, state, layer)); },
    /** of views side by side, which say themselves what they show: the settings of a stain alone */
    looks: { isReset: (layer) => !state || !opened || isLook(opened, state, layer), reset(layer) { read(); if (state && opened) forget(layer), commit(backToLook(opened, state, layer)); }, range(layer) { read(); if (state && opened) commit(backToRange(opened, state, layer)); },
      /** the layers whose range the person set: not Auto as the image opened */
      ranged: () => (state && opened ? state.channels.filter((c) => rangeSet(opened, state, c.layer) && !isAuto(c)).map((c) => c.layer) : []),
      /** the layers that the person made gray */
      grays: () => (state ? state.channels.filter((c) => c.gray).map((c) => c.layer) : []) },
    /** colors that can be told apart, for these layers; what is shown stays */
    distinct: (layers) => edit((s) => distinctColors(s, layers)), isDistinct,
    isOriginal: () => !state || !opened || isOriginal(opened, state),
    blend: (on) => edit((s) => setBlend(s, on ? 'additive' : 'default')),
  };

  return {
    decorate, stainOf, original, colorFor, panel,
    /** the range of a stain where the views of a set combine several (issue #306), from the whole plane on screen, or `here`: from its part on screen; null: hardly any tissue in it */
    rangeOf: async (layer, here = false) => { const l = !here && state && state.channels.find((c) => c.layer === layer); return l && l.stain ? measure(layer, l.stain) : tissueWindow(await samplePlane(layer, !here)); },
    /** a new Neuroglancer frame (open()): forget the previous view's layers, and drop their rows (until the new view is read,
     * their controls would act on layers that are gone: "auto" failed with "not a DANDI image") */
    reset() { reads.abort(); reads = new AbortController(); state = opened = bare = null; fresh = false; failed = 0; linkedOurs = new Set(); fits.clear(); autos.clear(); held.clear(); asked.clear(); waiting.clear(); tell(); sig = ''; rowsKey = ''; round++; added.clear(); results.replaceChildren(nothing); status(''); changedView(); },
    /** channel state for a link (`ui.ch`), or null for a plain single-stain view */
    linkState() {
      read();
      if (!state || !(state.channels.length > 1 || state.solo || state.channels.some((c) => c.kind === 'channel'))) return null;
      return serializeChannelState({ ...state, channels: state.channels.map((c) => (isAuto(c) ? { ...c, auto: true } : c)) }, opened && (!isOriginal(opened, state) || rangesKept(opened, state) || state.channels.some(isAuto)) ? opened : null);
    },
    /** before the first open: a link's channel state (solo, visibility under it) and a deep link's `?channels=` */
    restore(ch, list) {
      const p = parseChannelState(ch);
      if (p) { linkedFits = new Map(p.channels.filter((c) => c.fit).map((c) => [c.stain, c.fit])); linkedAutos = p.channels.filter((c) => c.auto).map((c) => [c.stain, { lo: c.lo, hi: c.hi, gamma: c.gamma }]); memory = memoryOf(p); linked = p.start || null; extras = p.channels.slice(1).map((c) => c.stain).filter(Boolean); }
      const l = parseStainList(list, stainsNow()); if (l.length) extras = l;
    },
    /** the sidebar stain becomes `stain`: the previous one becomes an extra channel in its place */
    swap(prev, stain) { if (prev && prev !== stain && extras.includes(stain)) extras = extras.map((s) => (s === stain ? prev : s)); },
    get state() { return state; },
    auto: autoChannel,
    get extras() { return [...extras]; },
    refresh() { read(true); render(); },
  };
}

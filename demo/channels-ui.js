// The stains of a slab as channels (issue #18): what the page does with them. The panel that shows them is color-ui.js, the same for every image
// (#374). It offers the other stains imaged in the same acquisition as the main stain (same voxel grid), and keeps the state of every channel
// (image layer) and model result (segmentation layer) of the view. Edits go to the live layers through the viewer core (core.patchLayer: the
// image is not reloaded); adding a stain rebuilds the layer list (core.setLayers). The pure logic (state, presets, shader, link form) is
// demo/channels.js, built from packages/app/src/channels.ts. Docs: docs/user/CHANNELS.md.
import {
  CHANNEL_SHADER, acquisitionStains, asChannelLayer, autoWindow, channelControls, channelKind, channelState, channelVolume, layerPatches, memoryOf, offsetTransform,
  paletteColor, parseChannelState, parseStainList, sameSpacing, sampleBox, serializeChannelState, SP_TOL, setDisplay, setShown, tissueWindow, zarrIdsOf,
} from './channels.js';
import { Slab, Zarr } from './zarr.js';
import { ZARR_URL, virtualUrl } from './ng-state.js';

const fmtSp = (sp) => sp.map((x) => x.toFixed(3)).join(' x ');
/**
 * o.assets: demo/assets.json rows; o.hook(): the Neuroglancer page's window.__hwNg (null while it starts); o.at(): the sidebar choice
 * { sub, sample, session, stain, mode, swOk, values }; o.geometry(): level-0 grid of the open view { sp, origin, ids } (null before the first
 * open); o.order: stain order; o.log(msg, kind); o.open(): the panel is on screen; o.say(text, error): its status line; o.changed(): the
 * state is another one.
 */
export function installChannels(o) {
  const byZarr = new Map(o.assets.map((a) => [a.zarr, a]));
  const known = [...new Set(o.assets.map((a) => a.stain))];
  const stainOf = (l) => { for (const id of zarrIdsOf(l)) { const a = byZarr.get(id); if (a) return a.stain; } return undefined; };
  let extras = [];          // stains shown as channels next to the sidebar's stain (kept when the sample changes)
  let memory = null;        // what the viewer does not show: solo, the visibility under it, the last preset (channels.js)
  let state = null;         // the channel state on screen
  let sig = '';             // the layer list `state` was read from
  const core = () => { const h = o.hook(); return h && h.ready && h.core ? h.core : null; };
  const available = () => { const a = o.at(); return acquisitionStains(o.assets, a, a.stain, o.order); };

  const status = (t, err = false) => { o.say(t, err); if (t) o.log('channels: ' + t, err ? 'error' : 'info'); };

  // ---- reading the view
  function read(force = false) {
    const c = core(); if (!c) return false;
    const layers = c.layers();
    const s = JSON.stringify(layers.map((l) => [l.name, l.type, l.visible, l.opacity, l.blend, l.shader && l.shader.slice(0, 40), l.shaderControls,
      l.selectedAlpha, l.source]));
    if (!force && s === sig) return false;
    sig = s; state = channelState(layers, { stainOf, memory }); memory = memoryOf(state);
    const first = state.channels[0];
    if (first && first.stain === o.at().stain) {                              // the view is the sidebar's: its channels are the extras
      const av = new Set(available().map((x) => x.stain));                     // (those switched on: Explore opens the others hidden)
      extras = state.channels.slice(1).filter((ch) => ch.visible).map((ch) => ch.stain).filter((st) => st && av.has(st));
    }
    return true;
  }
  function commit(next) {
    const c = core(); if (!c || !state) return;
    for (const { layer, patch } of layerPatches(state, next)) c.patchLayer(layer, patch);
    state = next; memory = memoryOf(next); sig = '';
  }
  const edit = (f) => { if (!state && !read(true)) return; commit(f(state)); };

  // ---- channel layers: build and add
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
    o.say(`Adding ${stain}…`);
    try {
      const n = c.layers().filter((l) => l.type === 'image').length, layer = await channelLayer(stain, { ...o.at(), ...g }, n, true);
      if (core() !== c) return;                                                // another slab was opened meanwhile
      c.setLayers((cur) => {
        const i = cur.findIndex((l) => l.type === 'image');
        if (i >= 0 && channelKind(cur[i]) === 'plain') cur[i] = asChannelLayer(cur[i], o.at().stain, paletteColor(0));
        let last = -1; cur.forEach((l, k) => { if (l.type === 'image') last = k; });
        cur.splice(last + 1, 0, layer); return cur;                            // after the channels, below the model results
      });
      if (read(true)) commit(setShown(state, layer.name, true));               // each of several stains in a color
      status(''); o.log(`channels: ${stain} added`);
    } catch (e) { if (core() !== c) return; status(`${stain} could not be added: ${e.message}`, true); read(true); }
    o.changed();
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
  /** "Auto" of a view of a set (issue #306): the panel measures and says so itself */
  async function autoChannel(layer) {
    const c = core();
    try {
      const w = autoWindow(await samplePlane(layer)); if (core() !== c) return;   // another slab was opened meanwhile: this window is not for it
      if (!w) return status('There is no image in view.', true);
      edit((s) => setDisplay(s, layer, { ...w, contrast: 1, brightness: 0 })); o.changed();
    } catch (e) { if (core() === c) status(`The image could not be read: ${e.message}`, true); }
  }

  let tick = 0;
  setInterval(() => {                                                          // follow the view (model runs, Neuroglancer's own panel, links)
    tick++;
    if (document.visibilityState !== 'visible' || (!o.open() && tick % 4)) return;
    if (read()) o.changed();
  }, 700);

  return {
    decorate, stainOf,
    /** the range of a stain where the views of a set combine several (issue #306), from the whole plane on screen, or `here`: from its part on screen; null: hardly any tissue in it */
    rangeOf: async (layer, here = false) => tissueWindow(await samplePlane(layer, !here)),
    /** a new Neuroglancer frame (open()): forget the previous view's layers (controls would act on layers that are gone) */
    reset() { state = null; sig = ''; o.say(''); },
    /** channel state for a link (`ui.ch`), or null for a plain single-stain view */
    linkState() {
      read();
      if (!state || !(state.channels.length > 1 || state.solo || state.channels.some((c) => c.kind === 'channel'))) return null;
      return serializeChannelState(state);
    },
    /** before the first open: a link's channel state (solo, visibility under it) and a deep link's `?channels=` */
    restore(ch, list) {
      const p = parseChannelState(ch);
      if (p) { memory = memoryOf(p); extras = p.channels.slice(1).map((c) => c.stain).filter(Boolean); }
      const l = parseStainList(list, known); if (l.length) extras = l;
    },
    /** the sidebar stain becomes `stain`: the previous one becomes an extra channel in its place */
    swap(prev, stain) { if (prev && prev !== stain && extras.includes(stain)) extras = extras.map((s) => (s === stain ? prev : s)); },
    get state() { return state; },
    edit, add: addStain, auto: autoChannel,
    /** black and white point (`lo`, `hi`) and gamma of a channel from its part in view; null: nothing there */
    measure: async (layer) => autoWindow(await samplePlane(layer)),
    /** the stains of this acquisition, the main one first; those that are not in the view can be added */
    offered: () => available().map((x) => x.stain),
    get extras() { return [...extras]; },
    refresh() { read(true); o.changed(); },
  };
}

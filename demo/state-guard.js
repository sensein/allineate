// Shared state in the app page (issue #69, security review #26 F4). Pilot glue around the core validator (sanitizeState,
// packages/core/src/sanitize.ts): a link's or project file's Neuroglancer state is checked before the Neuroglancer frame is
// created. Refused parts (login-flow schemes, python://, local-network addresses, malformed or out-of-range run parameters,
// oversized lists) are left out and named in the log. Sources on other hosts and custom shaders are left out too, and wait in the
// review panel (issue #119, review-panel.ts): what the person allows there is added to the view on screen. The frame's hook
// regenerates at most a few layers of a link without asking (RunBudget); the layers beyond that, model weights to download and
// many traced outlines wait in the same panel. What is asked and what an answer covers: packages/app/src/consent.ts.
import { NG, STATE_LIMITS, layersWithPageToken, mayConnect, registryMap, sanitizeState } from './core.js';
import { ConsentRecord, addAllowed, displayName, runEntries, runsOfKeys, uniqueLayerNames, waitingText } from './review.js';

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const named = (list) => list.map((n) => `"${displayName(n)}"`).join(', ');
const layersOf = (state) => (Array.isArray(state && state.layers) ? state.layers : []);

/**
 * The validator with this site's context: the DANDI zarrs of assets.json, the model ids of models/index.json and the
 * registry, the reference models, and the registry entries run parameters are checked against. `admit(ng, { what, levelsOf })` returns
 * the state that may load now; `entries()` and `decide(allow, leave)` serve the review panel; `clear()` forgets the view when another
 * one opens. `hook()`: the viewer's hook (demo/ng-hook.js), or null while there is none.
 */
export async function createStateGuard({ assets, registry, banner, hook = () => null, site = new URL('.', location.href).href }) {
  let index = {};
  try { index = await (await fetch(new URL('models/index.json', site))).json(); } catch (e) { /* the registry's ids only */ }
  const models = registry ? registry.models : [];
  const ctx = {
    site, zarrIds: new Set(assets.map((a) => a.zarr)), stains: new Set(assets.map((a) => a.stain)),
    models: new Set([...Object.keys(index), ...models.map((m) => m.id)]),
    refKinds: new Set(models.filter((m) => /^nd_/.test(m.id)).map((m) => m.id)),     // the reference models (nd/nd-seg.js REF) are the registry's nd_* entries
    registry: registryMap(models),                                                // backend, precision and tiling of each model (runschema.ts, #133)
  };
  let view = null, views = 0;                                                    // the view on screen that came from outside: { what, ng, base, record }; how many there were
  let runs = { hook: null, n: 0, left: new Set() };                              // the viewer's frame, its number, and the layers the person left uncomputed in it
  const waitingRuns = () => { const h = hook(); return h && h.pendingRuns && h.approveRuns ? h.pendingRuns : []; };
  const thisFrame = () => { const h = hook(); if (runs.hook !== h) runs = { hook: h, n: runs.n + 1, left: new Set() }; return runs; };
  const ready = async (mine) => { for (;;) { if (view !== mine) return null; const h = hook(); if (h && h.ready) return h; await new Promise((r) => setTimeout(r, 200)); } };
  /** the last decision (tests, and the note of a loaded project file) */
  const note = () => {
    const by = (d) => (view ? view.record.entries().filter((e) => e.decision === d).map((e) => e.layer) : []);
    Object.assign(guard.last, { waiting: by('pending'), allowed: by('approved'), declined: by('declined') });
  };
  /** add layers the person allowed to the view on screen; the state is checked again with exactly what was allowed */
  async function add(allowed) {
    const mine = view, h = await ready(mine); if (!h) return;                      // another view opened meanwhile
    try { put(mine, h, allowed); } catch (e) { mine.record.decide(allowed.map((a) => a.key), 'pending'); note(); banner.log(`${mine.what}: could not add ${named(allowed.map((a) => a.layer))}: ${e.message || e}`, 'error'); }
  }
  function put(mine, h, allowed) {
    const r = sanitizeState(mine.ng, { ...mine.base, consent: { items: mine.record.items() } });
    const checked = layersWithPageToken(layersOf(r.state), ctx.site, h.volumes.token);   // this site's own volumes, as a link's at start (#73)
    let missing = [];
    h.core.setLayers((now) => { const a = addAllowed(now, checked, layersOf(mine.ng).map((l) => l && l.name), allowed); missing = a.missing; return a.layers; });
    const done = allowed.map((e) => e.layer).filter((n) => !missing.includes(n));
    if (done.length) banner.log(`${mine.what}: allowed ${plural(done.length, 'layer')}: ${named(done)}`);
    if (missing.length) banner.log(`${mine.what}: ${named(missing)} ${missing.length === 1 ? 'is' : 'are'} not in this view any more, so nothing was changed`, 'error');
  }
  const guard = {
    ctx, last: null,
    /** `what`: 'link' or 'project file'; `levelsOf(src)`: the pyramid of an image source the page has open (run boxes are checked against it) */
    admit(given, { what = 'link', levelsOf = null } = {}) {
      const ng = uniqueLayerNames(given, STATE_LIMITS.layers), base = { ...ctx, origin: what === 'link' ? 'link' : 'project', ...(levelsOf ? { levelsOf } : {}) };
      const r = sanitizeState(ng, base), record = new ConsentRecord(r.ask, (url) => mayConnect(NG, url, ctx.site), ++views);
      view = { what, ng, base, record };
      if (r.ask.length) banner.log(`${what}: ${waitingText(record.entries())} Review them in the notice at the top`);
      for (const f of r.refused) banner.log(`${what}: left out ${f.layer ? `layer "${f.layer}"` : 'part of the view'}: ${f.reason}`, 'error');
      guard.last = { refused: r.refused, ask: r.ask, hosts: r.hosts, runs: r.runs, notes: r.notes, layers: layersOf(r.state).map((l) => l.name) };
      note(); return r.state;
    },
    /** another view opens: what the last one asked for is not asked, and cannot be allowed, any more */
    clear() { view = null; },
    entries: () => { const f = thisFrame(); return [...(view ? view.record.entries() : []), ...runEntries(waitingRuns(), f.left, f.n)]; },
    /** the person's answer in the review panel, by key */
    async decide(allow, leave) {
      const f = thisFrame(), start = runsOfKeys(allow, f.n).filter((id) => waitingRuns().some((p) => p.id === id)), stay = runsOfKeys(leave, f.n);
      for (const id of stay) f.left.add(id);
      const kept = [...waitingRuns().filter((p) => stay.includes(p.id)).map((p) => p.name), ...(view ? view.record.decide(leave, 'declined').map((e) => e.layer) : [])];
      const allowed = view ? view.record.decide(allow, 'approved') : [];
      if (guard.last) note();
      if (kept.length) banner.log(`not allowed: ${named(kept)}`, 'error');
      const h = hook();
      if (allowed.length) await add(allowed);
      if (start.length && hook() === h) { banner.log(`computing ${plural(start.length, 'more layer')} of this view`); await h.approveRuns(start); }
    },
  };
  window.__stateGuard = guard;                                                   // for tests: the last decision
  return guard;
}

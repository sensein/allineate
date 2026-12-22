// Shared state in the app page (issue #69, security review #26 F4). Pilot glue around the core validator (sanitizeState,
// packages/core/src/sanitize.ts): a link's or project file's Neuroglancer state is checked before the Neuroglancer frame is
// created. Refused parts (login-flow schemes, python://, local-network addresses, malformed or out-of-range run parameters,
// oversized lists) are left out and named in the banner; sources on other hosts and custom shaders load only if the person
// agrees. The frame's hook regenerates at most a few layers of a link without asking (RunBudget); the layers beyond that,
// model weights to download and many traced outlines are asked about here too (watchRunConsent).
import { registryMap, sanitizeState } from './core.js';
import { shownText } from './project.js';

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** The prompt for sources on other hosts and custom shaders. */
export function consentText(r, what) {
  // names and sources from the state on one line each, without control or bidirectional characters (shownText)
  const lines = r.ask.map((a) => `- layer "${shownText(a.layer)}": ${a.what === 'host' ? `data from ${shownText(a.host, 120)} (${shownText(a.detail, 120)})` : shownText(a.detail, 120)}`);
  const hosts = r.hosts.length ? `Loading data from another site sends that site your IP address and the time. ` : '';
  const shaders = r.ask.some((a) => a.what === 'shader') ? 'A custom shader can hide or change what a layer shows. ' : '';
  return `This ${what} has layers that load from other sites or use custom shaders:\n\n${lines.slice(0, 20).join('\n')}${lines.length > 20 ? '\n...' : ''}\n\n`
    + `${hosts}${shaders}Load them? Cancel leaves these layers out and uses the default shader.`;
}

/** The prompt for layers that wait for the person (RunBudget in the hook): one prompt for all that are waiting. */
export function runText(pending) {
  const n = pending.length, them = n === 1 ? 'it' : 'them';
  return `This view (a link or a project file) asks this page to compute ${plural(n, 'more layer')}:\n\n`
    + pending.slice(0, 20).map((p) => `- "${shownText(String(p.name))}": ${shownText(String(p.text), 300)}`).join('\n') + (n > 20 ? '\n...' : '')
    + `\n\nCompute ${them} now? Cancel leaves ${them} empty ("Regenerate segmentations" computes ${them} later).`;
}

/**
 * The validator with this site's context: the DANDI zarrs of assets.json, the model ids of models/index.json and the
 * registry, the reference models, and the registry entries run parameters are checked against. `admit(ng, { what, levelsOf })` returns the state that may load.
 */
export async function createStateGuard({ assets, registry, banner, site = new URL('.', location.href).href, confirm = (m) => window.confirm(m) }) {
  let index = {};
  try { index = await (await fetch(new URL('models/index.json', site))).json(); } catch (e) { /* the registry's ids only */ }
  const models = registry ? registry.models : [];
  const ctx = {
    site, zarrIds: new Set(assets.map((a) => a.zarr)), stains: new Set(assets.map((a) => a.stain)),
    models: new Set([...Object.keys(index), ...models.map((m) => m.id)]),
    refKinds: new Set(models.filter((m) => /^nd_/.test(m.id)).map((m) => m.id)),     // the reference models (nd/nd-seg.js REF) are the registry's nd_* entries
    registry: registryMap(models),                                                // backend, precision and tiling of each model (runschema.ts, #133)
  };
  const guard = {
    ctx, last: null,
    /** `what`: 'link' or 'project file'; `levelsOf(src)`: the pyramid of an image source the page has open (run boxes are checked against it) */
    admit(ng, { what = 'link', levelsOf = null } = {}) {
      const base = { ...ctx, origin: what === 'link' ? 'link' : 'project', ...(levelsOf ? { levelsOf } : {}) };
      let r = sanitizeState(ng, base), consented = null;
      if (r.ask.length) {
        consented = confirm(consentText(r, what));
        if (consented) r = sanitizeState(ng, { ...base, consent: { hosts: new Set(r.hosts), shaders: true } });
        else {
          const n = r.ask.filter((a) => a.what === 'host').length, sh = r.ask.some((a) => a.what === 'shader') ? ' and custom shaders' : '';
          banner.log(`${what}: left out ${plural(n, 'layer')} from other sites${sh} (not allowed)`, 'error');
        }
      }
      for (const f of r.refused) banner.log(`${what}: left out ${f.layer ? `layer "${f.layer}"` : 'part of the view'}: ${f.reason}`, 'error');
      guard.last = { refused: r.refused, ask: r.ask, hosts: r.hosts, consented, runs: r.runs, notes: r.notes, layers: (r.state.layers || []).map((l) => l.name) };
      return r.state;
    },
  };
  window.__stateGuard = guard;                                                   // for tests: the last decision
  return guard;
}

/** Ask the person about layers of the view that wait for approval (the hook's pendingRuns), once per layer and frame. */
export function watchRunConsent({ hook, banner, every = 1500, confirm = (m) => window.confirm(m) }) {
  let frame = null, asked = new Set();
  return setInterval(() => {
    const h = hook(); if (!h || !h.pendingRuns || !h.approveRuns) return;
    if (h !== frame) { frame = h; asked = new Set(); }
    const fresh = h.pendingRuns.filter((p) => !asked.has(p.id)); if (!fresh.length) return;
    for (const p of fresh) asked.add(p.id);
    if (confirm(runText(fresh))) { banner.log(`computing ${plural(fresh.length, 'more layer')} of this view`); h.approveRuns(fresh.map((p) => p.id)); }
    else {
      const names = fresh.map((p) => `"${p.name}"`).join(', ');
      banner.log(`left ${plural(fresh.length, 'layer')} of this view uncomputed (${names}); "Regenerate segmentations" computes them`, 'error');
    }
  }, every);
}

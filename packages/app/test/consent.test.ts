// Consent for parts of a link in the review panel (packages/app/src/consent.ts, issue #119): what a layer asks for, one decision
// per layer that covers exactly the text shown, and how an allowed layer joins the view on screen.
import { describe, expect, it } from 'vitest';
import { sanitizeState, type LayerSpec, type SanitizeContext } from '@hwseg/core';
import {
  ConsentRecord,
  addAllowed,
  describeConsent,
  leftText,
  runEntries,
  runOfKey,
  uniqueLayerNames,
  waitingText,
} from '../src/consent.js';

const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const ctx: SanitizeContext = {
  site: 'https://site.example/app/',
  zarrIds: new Set([A]),
  models: new Set(),
  stains: new Set(['YO']),
} as unknown as SanitizeContext;
const SHADER = 'void main() { setColor(vec3(1.0, 0.0, 0.0)); }';
const EVIL = 'precomputed://https://evil.example/vol';
const own = { type: 'image', name: 'own', source: `zarr://https://dandiarchive.s3.amazonaws.com/zarr/${A}/` };
const notes = { type: 'annotation', name: 'notes', source: 'local://annotations', shader: SHADER, annotations: [] };
const other = { type: 'image', name: 'other', source: EVIL };
const both = { type: 'image', name: 'both', source: EVIL, shader: SHADER, shaderControls: { a: 1 } };
const link = (...layers: unknown[]) => uniqueLayerNames({ layers });
const names = (l: readonly LayerSpec[] | undefined) => (l ?? []).map((x) => x.name);
/** opens a link, allows the layers named, and gives what is then on screen */
function allow(ng: { layers: unknown[] }, now: readonly LayerSpec[], ...which: string[]) {
  const record = new ConsentRecord(sanitizeState(ng, ctx).ask);
  const keys = record
    .entries()
    .filter((e) => which.includes(e.layer))
    .map((e) => e.key);
  const allowed = record.decide(keys, 'approved');
  const r = sanitizeState(ng, { ...ctx, consent: { items: record.items() } });
  return { record, r, ...addAllowed(now, r.state.layers!, names(ng.layers as LayerSpec[]), allowed) };
}

describe('ConsentRecord: one decision per layer', () => {
  it('a layer that asks for data and a shader is one entry with both, in full', () => {
    const record = new ConsentRecord(sanitizeState(link(own, other, both, notes), ctx).ask);
    expect(record.entries().map((e) => [e.layer, e.decision, e.parts.map((p) => p.what)])).toEqual([
      ['other', 'pending', ['host']],
      ['both', 'pending', ['host', 'shader']],
      ['notes', 'pending', ['shader']],
    ]);
    expect(record.entries()[1]!.parts).toEqual([
      { what: 'host', host: 'evil.example', text: EVIL, reached: true },
      { what: 'shader', where: 'shader', text: SHADER },
    ]);
  });
  it('says for each address whether the page can reach it, without the data format in front', () => {
    const seen: string[] = [];
    const record = new ConsentRecord(sanitizeState(link(other), ctx).ask, (url) => (seen.push(url), false));
    expect(seen).toEqual(['https://evil.example/vol']);
    expect(record.entries()[0]!.parts[0]).toMatchObject({ reached: false });
  });
  it('nothing is allowed before a decision, and allowing one layer allows no other', () => {
    const ng = link(own, other, both, notes);
    const record = new ConsentRecord(sanitizeState(ng, ctx).ask);
    expect(record.items().size).toBe(0);
    const { r } = allow(ng, [], 'notes');
    expect(names(r.state.layers)).toEqual(['own', 'notes']);
    expect(r.state.layers![1]!.shader).toBe(SHADER);
  });
  it('the decision covers the text shown: another address or shader in the same layer is asked about again', () => {
    const record = new ConsentRecord(sanitizeState(link(other, notes), ctx).ask);
    record.decide(
      record.entries().map((e) => e.key),
      'approved',
    );
    const changed = link({ ...other, source: EVIL + '2' }, { ...notes, shader: SHADER + ' ' });
    const r = sanitizeState(changed, { ...ctx, consent: { items: record.items() } });
    expect(names(r.state.layers)).toEqual(['notes']);
    expect(r.state.layers![0]).not.toHaveProperty('shader');
    const keys = new Set(record.entries().map((e) => e.key));
    expect(new ConsentRecord(r.ask).entries().some((e) => keys.has(e.key))).toBe(false);
  });
  it('a layer left out can be allowed later; keys of another view change nothing', () => {
    const record = new ConsentRecord(sanitizeState(link(other), ctx).ask);
    const [e] = record.entries();
    expect(record.decide(['something else'], 'approved')).toEqual([]);
    expect(record.decide([e!.key], 'declined').map((x) => x.layer)).toEqual(['other']);
    expect(record.items().size).toBe(0);
    record.decide([e!.key], 'approved');
    expect(record.items().size).toBe(1);
    expect(record.decide([e!.key], 'approved')).toEqual([]);
  });
});

describe('uniqueLayerNames: a decision is about one layer', () => {
  it('numbers layers of the same name, and takes no name another layer has', () => {
    const ng = link(other, { ...other, source: EVIL + '2' }, { ...other, name: 'other1' }, other);
    expect(names(ng.layers as LayerSpec[])).toEqual(['other', 'other2', 'other1', 'other3']);
    expect(new ConsentRecord(sanitizeState(ng, ctx).ask).entries()).toHaveLength(4);
  });
  it('leaves everything else as it is: a state without repeated names, and states that are not states', () => {
    const ng = { layers: [own, other, null, { type: 'image' }] };
    for (const x of [ng, null, 'text', [], {}, { layers: 'x' }]) expect(uniqueLayerNames(x)).toBe(x);
  });
  it('a long name stays within the length a layer name may have', () => {
    const long = 'x'.repeat(200);
    const ng = link({ ...own, name: long }, { ...own, name: long });
    expect(sanitizeState(ng, ctx).refused).toEqual([]);
    expect(sanitizeState(ng, ctx).state.layers).toHaveLength(2);
  });
});

describe('addAllowed: allowed layers join the view on screen', () => {
  const ng = link(own, other, notes);
  const opened = sanitizeState(ng, ctx).state.layers!;
  it('a layer that was left out comes in at its place in the link, and what the person changed stays', () => {
    const now = [{ ...opened[0]!, opacity: 0.3 }, { type: 'annotation', name: 'mine' }, opened[1]!];
    const { layers, missing } = allow(ng, now, 'other');
    expect(names(layers)).toEqual(['own', 'other', 'mine', 'notes']);
    expect(layers[0]!.opacity).toBe(0.3);
    expect(layers[3]).not.toHaveProperty('shader');
    expect(missing).toEqual([]);
  });
  it('without a layer of the link before it, it goes before the next one; without any, at the end', () => {
    const page = { type: 'image', name: 'the page put this here' };
    expect(names(allow(link(other, notes), [page, opened[1]!], 'other').layers)).toEqual([page.name, 'other', 'notes']);
    expect(names(allow(link(other), [page], 'other').layers)).toEqual([page.name, 'other']);
  });
  it('a shader goes to the layer on screen with its controls; the rest of that layer stays', () => {
    const shaded = link({ ...own, shader: SHADER, shaderControls: { a: 1 } });
    const { layers } = allow(shaded, [{ ...own, opacity: 0.3, shaderControls: { lo: 4 } }], 'own');
    expect(layers).toEqual([{ ...own, opacity: 0.3, shader: SHADER, shaderControls: { a: 1 } }]);
  });
  it('a layer the person removed or replaced is not changed, and that is said', () => {
    expect(allow(ng, [opened[0]!], 'notes')).toMatchObject({ layers: [opened[0]], missing: ['notes'] });
    const replaced = { type: 'segmentation', name: 'notes' };
    expect(allow(ng, [replaced], 'notes')).toMatchObject({ layers: [replaced], missing: ['notes'] });
  });
  it('a name taken in the meantime stays with the layer that has it', () => {
    const mine = { type: 'image', name: 'other' };
    expect(names(allow(ng, [opened[0]!, mine], 'other').layers)).toEqual(['own', 'other1', 'other']);
  });
});

describe('what the banner says', () => {
  const es = new ConsentRecord(sanitizeState(link(other, both, notes), ctx).ask).entries();
  const runs = runEntries([{ id: 'x', name: 'cells', text: 'it downloads weights' }], new Set());
  it('names what waits', () => {
    expect(describeConsent(es)).toBe('data from other sites, custom shaders');
    expect(waitingText([...es, ...runs], 'This link')).toBe(
      'This link has 4 layers that wait for your approval: data from other sites, custom shaders, more to compute.',
    );
    expect(waitingText([es[0]!])).toBe('1 layer waits for your approval: data from another site.');
  });
  it('names what a refusal leaves', () => {
    expect(leftText([...es, ...runs])).toBe('Not allowed: 2 layers are left out, 1 layer keeps the default shader, 1 layer stays empty.');
  });
  it('a layer that waits to be computed has the id of its run in its key', () => {
    expect(runs[0]).toMatchObject({ layer: 'cells', decision: 'pending', parts: [{ what: 'compute', text: 'it downloads weights' }] });
    expect(runOfKey(runs[0]!.key)).toBe('x');
    expect(runOfKey(es[0]!.key)).toBeNull();
    expect(runEntries([{ id: 'x', name: 'cells', text: '' }], new Set(['x']))[0]!.decision).toBe('declined');
  });
});

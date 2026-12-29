// The person's consent for parts of a view that came from outside (issue #119, security review F4): layers with data from other
// sites, layers with a custom shader, and layers that ask for more work than a link may start by itself. The validator
// (packages/core/src/sanitize.ts) says what needs consent, and the view opens without it. The review panel (review-panel.ts) shows
// each layer that waits, and the person allows it or leaves it out; what is allowed is then added to the view on screen
// (addAllowed), so nothing the person did in the meantime is lost. Consent is for one layer with one text: the validator checks
// the state again with exactly the parts allowed (ConsentRecord.items). Pure: no DOM; packages/app/site/state-guard.js is the glue.
import type { ConsentItem, LayerSpec } from '@allineate/core';
import { sha256Hex, type Decision } from './review.js';

/** One thing a layer asks for, with all of its text. */
export type ConsentPart =
  /** data from another site: `text` is the source URL; `reached` false: the page's own policy does not connect to that site */
  | { what: 'host'; host: string; text: string; note?: string; reached: boolean }
  /** a custom shader: `text` is its code, `where` which shader of the layer */
  | { what: 'shader'; where: string; text: string }
  /** more to compute or download than a view may start by itself: `text` says what */
  | { what: 'compute'; text: string };

/** One layer that needs the person's consent. */
export interface ConsentEntry {
  /** stands for this layer with these parts in this view: another URL, another shader or another view has another key */
  key: string;
  layer: string;
  parts: ConsentPart[];
  decision: Decision;
}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const has = (e: ConsentEntry, what: ConsentPart['what']) => e.parts.some((p) => p.what === what);
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
/** the address a source fetches from: its URL without the data format in front (`precomputed://https://...`) */
const fetched = (source: string) => source.replace(/^[a-z][a-z\d+.-]*:\/\/(?=[a-z][a-z\d+.-]*:\/\/)/i, '');

/**
 * A state in which every layer has a name of its own, as Neuroglancer would give it (a number after the later ones): the person's
 * decision and the layer it is about are found by name. The same object when nothing had to change. `limit`: how many layers the
 * validator reads (STATE_LIMITS.layers); it refuses the rest, so those keep their names.
 */
export function uniqueLayerNames<S>(state: S, limit: number): S {
  if (!isObj(state) || !Array.isArray(state.layers)) return state;
  const all: unknown[] = state.layers;
  const list = all.slice(0, limit);
  const taken = new Set(list.map((l) => (isObj(l) ? l.name : undefined)));
  const next = new Map<string, number>();
  const seen = new Set<unknown>();
  let changed = false;
  const layers = list.map((l) => {
    if (!isObj(l) || typeof l.name !== 'string' || !seen.has(l.name)) {
      if (isObj(l)) seen.add(l.name);
      return l;
    }
    changed = true;
    const name = freeName(l.name, taken, next);
    taken.add(name);
    return { ...l, name };
  });
  return changed ? { ...state, layers: [...layers, ...all.slice(limit)] } : state;
}
/**
 * `name`, or `name` with the first number that is not taken (cut so that it stays within the length a layer name may have).
 * `next`: for each name, the first number not tried yet, so that many layers of one name do not try the same numbers again.
 */
function freeName(name: string, taken: ReadonlySet<unknown>, next = new Map<string, number>()): string {
  if (!taken.has(name)) return name;
  const start = name.slice(0, 190);
  let n = next.get(start) ?? 1;
  while (taken.has(start + n)) n++;
  next.set(start, n + 1);
  return start + n;
}

/** What one view asks consent for, a layer at a time, and what the person decided. Layers are told apart by name (uniqueLayerNames). */
export class ConsentRecord {
  private readonly list: { entry: ConsentEntry; items: string[] }[] = [];

  /**
   * `reaches`: whether the viewer's page may connect to an address at all (its Content Security Policy). `view`: a number of this
   * view's own, so that an answer given for the view before it is none for this one, also when both ask for the same.
   */
  constructor(ask: readonly ConsentItem[], reaches: (url: string) => boolean = () => true, view = 0) {
    const byLayer = new Map<string, ConsentItem[]>();
    for (const a of ask) byLayer.set(a.layer, [...(byLayer.get(a.layer) ?? []), a]);
    for (const [layer, items] of byLayer) {
      const keys = items.map((a) => a.key);
      const parts = items.map((a): ConsentPart =>
        a.what === 'host'
          ? { what: 'host', host: a.host ?? '', text: a.text, ...(a.note ? { note: a.note } : {}), reached: reaches(fetched(a.text)) }
          : { what: 'shader', where: a.where ?? 'shader', text: a.text },
      );
      this.list.push({ entry: { key: sha256Hex(JSON.stringify([view, ...keys])), layer, parts, decision: 'pending' }, items: keys });
    }
  }

  /** the layers, as they stand now (copies) */
  entries(): ConsentEntry[] {
    return this.list.map(({ entry }) => ({ ...entry }));
  }

  /** Set a decision by key; keys of other views are ignored. Returns the layers it changed. */
  decide(keys: readonly string[], decision: Decision): ConsentEntry[] {
    const changed = this.list.filter(({ entry }) => keys.includes(entry.key) && entry.decision !== decision).map(({ entry }) => entry);
    for (const entry of changed) entry.decision = decision;
    return changed.map((e) => ({ ...e }));
  }

  /** The validator's keys of everything allowed so far (SanitizeContext.consent.items). */
  items(): Set<string> {
    return new Set(this.list.filter(({ entry }) => entry.decision === 'approved').flatMap(({ items }) => items));
  }
}

/** A layer the viewer holds back because it would compute or download more than a view may start by itself (the hook's pendingRuns). */
export interface WaitingRun {
  id: string;
  name: string;
  text: string;
}
/**
 * The layers that wait to be computed, as entries of the panel; `left`: ids the person already left as they are; `frame`: a number
 * of the viewer's frame they wait in (an answer for one frame is none for the next).
 */
export const runEntries = (runs: readonly WaitingRun[], left: ReadonlySet<string>, frame = 0): ConsentEntry[] =>
  runs.map((r) => ({
    key: `run:${frame}:${r.id}`,
    layer: String(r.name),
    parts: [{ what: 'compute', text: String(r.text) }],
    decision: left.has(r.id) ? 'declined' : 'pending',
  }));
/** The run ids that these entries' keys stand for in this frame (runEntries); keys of other frames and of layers of the state name none. */
export const runsOfKeys = (keys: readonly string[], frame = 0): string[] =>
  keys.filter((k) => k.startsWith(`run:${frame}:`)).map((k) => k.slice(`run:${frame}:`.length));

/** Everything a layer's shader settings consist of: the validator drops them together, and they come back together. */
const SHADER_KEYS = ['shader', 'shaderControls', 'skeletonRendering', 'skeletonShader', 'segmentColorShader'] as const;

/**
 * The layers on screen (`now`) with what the person allowed: a layer that was left out comes in where the link had it (`order`:
 * the names of the link's layers), and a layer that is shown already gets its shader. `checked`: the link's layers from the
 * validator, checked again with this consent. `missing`: layers that are not in the view any more, so nothing was changed for them.
 */
export function addAllowed(
  now: readonly LayerSpec[],
  checked: readonly LayerSpec[],
  order: readonly string[],
  allowed: readonly ConsentEntry[],
): { layers: LayerSpec[]; missing: string[] } {
  const layers = [...now];
  const missing: string[] = [];
  const at = (name: string) => layers.findIndex((l) => l.name === name);
  /** where a layer of the link goes: after the nearest one before it that is on screen, else before the nearest one after it */
  const placeOf = (name: string) => {
    const i = order.indexOf(name);
    const before = order.slice(0, Math.max(0, i)).filter((n) => at(n) >= 0);
    const after = order.slice(i + 1).find((n) => at(n) >= 0);
    return before.length ? at(before[before.length - 1]!) + 1 : after !== undefined ? at(after) : layers.length;
  };
  for (const e of allowed) {
    const name = e.layer;
    const spec = checked.find((l) => l.name === name);
    if (!spec) {
      missing.push(name);
    } else if (has(e, 'host')) {
      layers.splice(placeOf(name), 0, { ...spec, name: freeName(name, new Set(layers.map((l) => l.name))) });
    } else {
      const i = at(name);
      const old = layers[i];
      if (!old || old.type !== spec.type) {
        missing.push(name);
        continue;
      }
      const next: LayerSpec = { ...old };
      for (const k of SHADER_KEYS) {
        delete next[k];
        if (spec[k] !== undefined) next[k] = spec[k];
      }
      layers[i] = next;
    }
  }
  return { layers, missing };
}

/** What the layers ask for, in a few words: "data from other sites, custom shaders". */
export function describeConsent(es: readonly ConsentEntry[]): string {
  const count = (what: ConsentPart['what']) => es.filter((e) => has(e, what)).length;
  return [
    count('host') ? (count('host') === 1 ? 'data from another site' : 'data from other sites') : '',
    count('shader') ? (count('shader') === 1 ? 'a custom shader' : 'custom shaders') : '',
    count('compute') ? 'more to compute' : '',
  ]
    .filter(Boolean)
    .join(', ');
}
/** The banner's sentence for the layers that wait: `source` ("This link") as its subject, or none after another sentence. */
export function waitingText(es: readonly ConsentEntry[], source = ''): string {
  const n = plural(es.length, 'layer');
  const wait = es.length === 1 ? 'waits' : 'wait';
  return `${source ? `${source} has ${n} that ${wait}` : `${n} ${wait}`} for your approval: ${describeConsent(es)}.`;
}
/** The banner's sentence for the layers the person did not allow: what they look like now. */
export function leftText(es: readonly ConsentEntry[]): string {
  const out = es.filter((e) => has(e, 'host')).length;
  const plain = es.filter((e) => !has(e, 'host') && has(e, 'shader')).length;
  const empty = es.length - out - plain;
  const say = (n: number, one: string, many: string) => (n ? `${plural(n, 'layer')} ${n === 1 ? one : many}` : '');
  const parts = [
    say(out, 'is left out', 'are left out'),
    say(plain, 'keeps the default shader', 'keep the default shader'),
    say(empty, 'stays empty', 'stay empty'),
  ];
  return `Not allowed: ${parts.filter(Boolean).join(', ')}.`;
}

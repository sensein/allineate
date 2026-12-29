// A reload opens what was on screen (issue #483): the mode, the image and the place in it. When the page goes, it keeps its view for this
// tab, in the form of a link (`#s=`). A reload of the same address reads that in place of the address; any other way in forgets it. The
// address itself does not change: a copied one carries what it says, not what is on screen (Python code, names typed for shapes).

/** where this tab keeps the view */
export const AGAIN_KEY = 'hw-again';

/** what a page starts from: its address, or what was on screen before the reload */
export interface Start {
  search: string;
  hash: string;
  /** the part after # that the address had when the page started (front/start.ts) */
  at?: string;
  /** why the packed view of the link could not be written out (front/start.ts), for the person */
  unread?: string;
  /** after a reload only: how Explore stood (its list or a view), and what no file held of an opened image */
  again?: {
    explore: 'view' | 'browse';
    corrected?: boolean;
    aligned?: boolean;
    /** the comments on the shapes (KeptTalk of comments.ts, which checks it); missing: it was kept before #506 */
    talk?: unknown;
    /** the highest numbers of the shapes, when the view could not be kept with them (ShapeNumbers of numbers.ts, which checks them) */
    numbers?: unknown;
  };
  /** after a reload only: what was on screen had no room in this tab, so the page opens what its address says (#366) */
  lost?: true;
}
type Place = { href: string; search: string; hash: string };
type Keeps = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const session = (): Keeps | null => {
  try {
    return sessionStorage;
  } catch {
    return null; // storage that is turned off
  }
};
const reloaded = () => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload';

/** what this page starts from. Checked like a link: whoever reads `hash` and `search` treats them as an address. */
export function readStart(at: Place = location, reload = reloaded(), store = session()): Start {
  const plain = { search: at.search, hash: at.hash };
  try {
    const text = store?.getItem(AGAIN_KEY);
    if (!text) return plain;
    const k = JSON.parse(text) as Partial<Start & { href: string }> | null;
    if (reload && k?.href === at.href && k.lost) return { ...plain, lost: true };
    if (!reload || k?.href !== at.href || typeof k.search !== 'string' || typeof k.hash !== 'string') {
      store?.removeItem(AGAIN_KEY);
      return plain;
    }
    const { explore, corrected, aligned, talk, numbers } = k.again ?? { explore: 'view' };
    return {
      search: k.search,
      hash: k.hash,
      again: {
        explore: explore === 'browse' ? 'browse' : 'view',
        corrected: !!corrected,
        aligned: !!aligned,
        ...(talk === undefined ? {} : { talk }),
        ...(numbers === undefined ? {} : { numbers }),
      },
    };
  } catch {
    return plain;
  }
}

/** keeps `start` for a reload of this address; null: a reload opens what the address says. False when it has no room. */
export function keepStart(start: Start | null, at: Place = location, store = session()): boolean {
  try {
    store?.removeItem(AGAIN_KEY);
    if (start) store?.setItem(AGAIN_KEY, JSON.stringify({ href: at.href, ...start }));
    return true;
  } catch {
    return false; // private mode, or more than the browser keeps
  }
}

/** keeps only that there was a view, for one that has no room */
export function keepLost(at: Place = location, store = session()): void {
  try {
    store?.setItem(AGAIN_KEY, JSON.stringify({ href: at.href, lost: true }));
  } catch {
    /* a reload opens what the address says, without a word */
  }
}

/** The view with this text, as `keepStart` keeps it: only what `hashValue` reads as something else is escaped, so that more has room. */
export const keptHash = (text: string): string => `#s=${text.replace(/[%&+#]/g, encodeURIComponent)}`;

/** an address that names the mode, and else what it named before */
export function withMode(search: string, mode: string): string {
  const q = search
    .replace(/^\?/, '')
    .split('&')
    .filter((p) => p && !/^app(=|$)/.test(p));
  return `?${[`app=${mode}`, ...q].join('&')}`;
}

/** Says whether the address names another view than the one the page started with (`hash`): a link typed or pasted into the same tab changes
 *  only the part after #, and the page stays as it is. A reload must open that link. What the page itself writes there does not count. */
export function otherAddress(hash: string, w: Pick<Window, 'addEventListener' | 'location'> = window): () => boolean {
  let other = w.location.hash !== hash;
  w.addEventListener('hashchange', (e) => {
    other = new URL(e.newURL || w.location.href).hash !== hash;
  });
  return () => other;
}

interface Note {
  id?: unknown;
}
interface Drawn {
  type?: unknown;
  name?: unknown;
  annotations?: unknown;
}
const notesOf = (l: Drawn): (Note | null)[] =>
  l.type === 'annotation' && Array.isArray(l.annotations) ? (l.annotations as (Note | null)[]) : [];

/** The annotations `ours` (ids) of the layer `name` give way to `saved`, their last saved form, in its order; the others stay. The person was
 *  asked about the changes, and let them go: a moved shape is where it was, a deleted one is back, a new one is gone. */
export function drawnAsSaved<L extends Drawn>(layers: readonly L[], name: string, ours: ReadonlySet<string>, saved: readonly Note[]): L[] {
  return layers.map((l) => {
    if (l.type !== 'annotation' || l.name !== name) return l;
    const all = notesOf(l);
    const own = (a: Note | null) => ours.has(String(a?.id));
    const first = all.findIndex(own);
    const at = first < 0 ? all.length : first;
    return { ...l, annotations: [...all.slice(0, at), ...saved, ...all.slice(at).filter((a) => !own(a))] };
  });
}

/** The same for annotations drawn with Neuroglancer's own tools. `saved`: each with the layer it was in, which comes back when it is gone;
 *  `drawn`: whether an annotation of a layer is such a one. */
export function notesAsSaved<L extends Drawn>(
  layers: readonly L[],
  saved: readonly { layer: L; note: Note }[],
  drawn: (l: L, a: Note | null) => boolean,
): L[] {
  const of = (name: unknown) => saved.filter((s) => s.layer.name === name).map((s) => s.note);
  const out = layers.map((l) => {
    const back = of(l.name);
    if (l.type !== 'annotation' || (!back.length && !notesOf(l).some((a) => drawn(l, a)))) return l;
    return { ...l, annotations: [...notesOf(l).filter((a) => !drawn(l, a)), ...back] };
  });
  for (const { layer } of saved) if (!out.some((l) => l.name === layer.name)) out.push({ ...layer, annotations: of(layer.name) });
  return out;
}

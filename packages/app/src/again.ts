// A reload opens what was on screen (issue #483): the mode, the image and the place in it. When the page goes, it keeps its view for this
// tab, in the form of a link (`#s=`). A reload of the same address reads that in place of the address; any other way in forgets it. The
// address itself does not change: a copied one carries what it says, not what is on screen (Python code, names typed for shapes).

/** where this tab keeps the view */
export const AGAIN_KEY = 'hw-again';

/** what a page starts from: its address, or what was on screen before the reload */
export interface Start {
  search: string;
  hash: string;
  /** after a reload only: how Explore stood (its list or a view), and what no file held of an opened image */
  again?: { explore: 'view' | 'browse'; corrected?: boolean; aligned?: boolean };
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
    if (!reload || k?.href !== at.href || typeof k.search !== 'string' || typeof k.hash !== 'string') {
      store?.removeItem(AGAIN_KEY);
      return plain;
    }
    const { explore, corrected, aligned } = k.again ?? { explore: 'view' };
    return {
      search: k.search,
      hash: k.hash,
      again: { explore: explore === 'browse' ? 'browse' : 'view', corrected: !!corrected, aligned: !!aligned },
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

/** an address that names the mode, and else what it named before */
export function withMode(search: string, mode: string): string {
  const q = search
    .replace(/^\?/, '')
    .split('&')
    .filter((p) => p && !/^app(=|$)/.test(p));
  return `?${[`app=${mode}`, ...q].join('&')}`;
}

interface Drawn {
  type?: unknown;
  annotations?: unknown;
}
/** the layers without the shapes and annotations of these ids: the person was asked about them, and let them go */
export const withoutDrawn = <L extends Drawn>(layers: readonly L[], ids: ReadonlySet<string>): L[] =>
  layers.map((l) =>
    l.type === 'annotation' && Array.isArray(l.annotations)
      ? { ...l, annotations: l.annotations.filter((a: { id?: unknown } | null) => !ids.has(String(a?.id))) }
      : l,
  );

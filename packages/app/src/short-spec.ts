// The short form of an opened image in a copied link (issue #242): a stack of hundreds of slides must fit into a chat message. The files are
// named by their paths, each written as what differs from one of the names before it, and what is known about the planes by column. Asset
// ids are left out: the path finds the file, and the id of the image tells whether it is still the same. Project files keep the long form.
// Everything here is untrusted when it is read back: `lengthen` gives the long form or undefined, and readSpec checks that. Pure.
import { bidsProperties } from './bids.js';
import type { ImageSpec, SpecAsset } from './image-spec.js';

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** ends one name; not changed in a link */
const END = '!';
const BACK = 8;
const PATH = 1000;
/** the most files or planes (SPEC_FILES and the planes that readSpec takes) */
const MOST = 20000;

const shared = (a: string, b: string, most: number): number => {
  let n = 0;
  while (n < most && a[n] === b[n]) n++;
  return n;
};
const back = (s: string) => [...s].reverse().join('');
/** Each name: how far back the one it is like stands, how many characters they share at the start and at the end, and the rest. */
function packNames(names: readonly string[]): string {
  const cap = DIGITS.length - 1;
  return names
    .map((name, i) => {
      let best = [0, 0, 0] as [number, number, number];
      for (let b = 1; b <= Math.min(BACK, i); b++) {
        const like = names[i - b]!;
        const pre = shared(name, like, Math.min(cap, name.length, like.length));
        const suf = shared(back(name), back(like), Math.min(cap, name.length - pre, like.length - pre));
        if (pre + suf > best[1] + best[2]) best = [b, pre, suf];
      }
      return best.map((n) => DIGITS[n]).join('') + name.slice(best[1], name.length - best[2]);
    })
    .join(END);
}
function unpackNames(text: string): string[] | undefined {
  const out: string[] = [];
  for (const e of text.split(END)) {
    const [b, pre, suf] = [...e.slice(0, 3)].map((c) => DIGITS.indexOf(c)) as [number, number, number];
    const like = b === 0 ? '' : out[out.length - b];
    if (e.length < 3 || b < 0 || pre < 0 || suf < 0 || like === undefined || pre + suf > like.length || out.length >= MOST)
      return undefined;
    const name = like.slice(0, pre) + e.slice(3) + like.slice(like.length - suf);
    if (name.length > PATH) return undefined;
    out.push(name);
  }
  return out;
}

function packFiles(files: readonly SpecAsset[]): Obj | null {
  const { dandiset, version } = files[0]!;
  if (files.length < 2 || !dandiset || !version) return null;
  if (!files.every((f) => f.dandiset === dandiset && f.version === version && f.path && !f.path.includes(END))) return null;
  const paths = files.map((f) => f.path!);
  const under = paths[0]!.slice(0, Math.min(...paths.map((p) => shared(p, paths[0]!, p.length))));
  return { dandiset, version, under, names: packNames(paths.map((p) => p.slice(under.length))) };
}
function unpackFiles(x: Obj): SpecAsset[] | undefined {
  const { dandiset, version, under, names } = x;
  if (typeof dandiset !== 'string' || typeof version !== 'string' || typeof under !== 'string' || typeof names !== 'string')
    return undefined;
  if (under.length > PATH) return undefined;
  return unpackNames(names)?.map((n) => ({ asset: '', dandiset, version, path: under + n }));
}

const COLUMNS = ['section', 'contrast', 'position', 'from', 'error', 'pixel', 'align'] as const;
/** what the name of a file says */
const fromName = (key: string, path: string | undefined): unknown =>
  path === undefined
    ? undefined
    : key === 'section'
      ? bidsProperties(path).sample
      : key === 'contrast'
        ? bidsProperties(path).contrast
        : undefined;
/** the paths of the planes, in the order of the planes */
const inOrder = (files: readonly SpecAsset[], n: number, reverse: boolean): (string | undefined)[] =>
  files.length !== n ? [] : (reverse ? [...files].reverse() : files).map((f) => f.path);

function packColumn(key: string, list: readonly unknown[], paths: readonly (string | undefined)[]): unknown {
  if (list.every((v) => v === undefined)) return undefined;
  if (paths.length && list.every((v, i) => v !== undefined && v === fromName(key, paths[i]))) return 'name';
  if (key === 'position' && list.every((v) => Number.isSafeInteger(v)))
    return { steps: (list as number[]).map((v, i) => v - (i ? (list as number[])[i - 1]! : 0)).join(END) };
  const all = list.map((v) => JSON.stringify(v ?? null));
  const of = [...new Set(all)];
  if (of.length > DIGITS.length || of.length > list.length / 2) return list.map((v) => v ?? null);
  return { of: of.map((v) => JSON.parse(v) as unknown), ...(of.length > 1 ? { at: all.map((v) => DIGITS[of.indexOf(v)]).join('') } : {}) };
}
function unpackColumn(key: string, x: unknown, n: number, paths: readonly (string | undefined)[]): unknown[] {
  if (x === 'name') return paths.map((p) => fromName(key, p));
  if (Array.isArray(x)) return x;
  if (!isObj(x)) return [];
  if (typeof x.steps === 'string') {
    let at = 0;
    return x.steps.split(END, n).map((s) => (at += Number(s)));
  }
  const of = Array.isArray(x.of) ? (x.of as unknown[]) : [];
  return Array.from({ length: n }, (_, i) => of[typeof x.at === 'string' ? DIGITS.indexOf(x.at[i] ?? '') : 0]);
}

/** The image of a link, short. */
export function shorten(s: ImageSpec): Obj {
  if (!('asset' in s.files[0]!)) return { ...s };
  const files = s.files as SpecAsset[];
  const few = packFiles(files);
  const near = s.beside && packFiles(s.beside);
  const planes = few && s.planes?.length ? s.planes : null;
  const paths = planes ? inOrder(files, planes.length, !!s.options.reverse) : [];
  return {
    ...s,
    ...(few ? { files: few } : {}),
    ...(near ? { beside: near } : {}),
    ...(planes
      ? {
          planes: {
            n: planes.length,
            ...Object.fromEntries(
              COLUMNS.flatMap((k) => {
                const c = packColumn(
                  k,
                  planes.map((p) => p[k]),
                  paths,
                );
                return c === undefined ? [] : [[k, c]];
              }),
            ),
          },
        }
      : {}),
  };
}
/** The long form of what `shorten` wrote, still unchecked; what is long already is left as it is. */
export function lengthen(x: Obj): Obj {
  const files = isObj(x.files) ? unpackFiles(x.files) : x.files;
  const beside = isObj(x.beside) ? (unpackFiles(x.beside) ?? null) : x.beside;
  const p = x.planes;
  let planes = p;
  if (isObj(p)) {
    const n = Number.isInteger(p.n) && (p.n as number) > 0 && (p.n as number) <= MOST ? (p.n as number) : 0;
    const paths = Array.isArray(files) ? inOrder(files as SpecAsset[], n, isObj(x.options) && x.options.reverse === true) : [];
    const cols = COLUMNS.map((k) => [k, unpackColumn(k, p[k], n, paths)] as const);
    planes = Array.from({ length: n }, (_, i) => Object.fromEntries(cols.map(([k, c]) => [k, c[i] ?? undefined])));
  }
  return { ...x, files, ...(beside === undefined ? {} : { beside }), ...(planes === undefined ? {} : { planes }) };
}

/**
 * A view without the addresses of the image it shows: the page that opens a link writes them itself (own-image.ts), and for a stack they are
 * most of the link. Every image layer of the view belongs to the opened image.
 */
export const withoutSources = <L extends { type?: unknown }>(layers: readonly L[]): L[] =>
  layers.map((l) => (l.type === 'image' ? (Object.fromEntries(Object.entries(l).filter(([k]) => k !== 'source')) as L) : l));

// Images that are open together, each a layer of its own (issue #242): where each lies on the pixels of the first one. An OME-Zarr can
// name spaces and say where it lies in each. A name that several files use says where they lie to each other, as far as the files are
// right: the page does not check it. Without such a name an image is put in the middle, at its size, and is not aligned. Pure.
import { fitByHand, type HandAlign } from './align3d.js';
import type { FileRef, VolumeInfo } from './source.js';
import type { ZarrPart } from './zarrimage.js';

/** Three rows of four numbers, z, y, x: from a place in the voxels of an image (z, y, x; voxel i covers i to i + 1) to another space. */
export type Affine = readonly (readonly number[])[];
type Three = [number, number, number];

/** Where a file says that it lies: um in the space of this name. */
export interface StatedPlace {
  space: string;
  matrix: Affine;
}
/** What is needed of an image to lay it on another one. */
export interface Layable {
  size: readonly [number, number, number];
  voxel: VolumeInfo['voxel'];
  /** its file has two axes in space, not three */
  flat: boolean;
  /** `flat` images say it for two axes; z is then the plane itself */
  places: readonly StatedPlace[];
  /** in the file's own space, when the file gives units */
  own?: Affine;
}
/**
 * `space`: by a space that both files name. `own`: by the places the files state, each in its own space. `center`: middle on middle.
 * `hand`: a person aligned it. `scene`: by a scene file of the dataset.
 */
export type HowLaid = 'space' | 'own' | 'center' | 'hand' | 'scene';
export interface Laid {
  matrix: Affine;
  how: HowLaid;
  space?: string;
  /** `space`: other files of the dataset name it, the files of the images do not */
  toldBeside?: true;
  /** `center`: how it can be laid again when the pixel size of the first image is corrected */
  about?: { size: Three; voxel: VolumeInfo['voxel']; rel: Affine };
}
/** An image that is open beside the first one: a layer, or one for each channel. */
export type BesideImage = Pick<
  VolumeInfo,
  'name' | 'format' | 'dtype' | 'channels' | 'rgb' | 'size' | 'voxel' | 'notes' | 'apart' | 'system'
> &
  Laid & {
    file: FileRef;
    zarr: ZarrPart;
    /** `how` is `hand`: what the person marked, and the place that the files gave it */
    hand?: HandAlign;
    stated?: Laid;
    /** the value 0 stands for "no data" and is not drawn */
    hollow?: true;
  };

export const SAME: Affine = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
];
/** first `b`, then `a` */
export const compose = (a: Affine, b: Affine): Affine =>
  a.map((r) => [0, 1, 2, 3].map((j) => r[0]! * b[0]![j]! + r[1]! * b[1]![j]! + r[2]! * b[2]![j]! + (j === 3 ? r[3]! : 0)));
/** the way back; null when there is none */
export function inverse(m: Affine): Affine | null {
  const [a, b, c] = m as [number[], number[], number[]];
  const cross = (p: number[], q: number[]) => [p[1]! * q[2]! - p[2]! * q[1]!, p[2]! * q[0]! - p[0]! * q[2]!, p[0]! * q[1]! - p[1]! * q[0]!];
  const cols = [cross(b, c), cross(c, a), cross(a, b)];
  const det = a[0]! * cols[0]![0]! + a[1]! * cols[0]![1]! + a[2]! * cols[0]![2]!;
  if (!Number.isFinite(det) || det === 0) return null;
  const inv = [0, 1, 2].map((i) => cols.map((q) => q[i]! / det));
  const out = inv.map((r) => [...r, -(r[0]! * a[3]! + r[1]! * b[3]! + r[2]! * c[3]!)]);
  return out.every((r) => r.every(Number.isFinite)) ? out : null;
}
export const applied = (m: Affine, p: readonly number[]): Three =>
  m.map((r) => r[0]! * p[0]! + r[1]! * p[1]! + r[2]! * p[2]! + r[3]!) as Three;

/** the size of a voxel of one image in voxels of the other; 1 when one of them does not say it */
const step = (of: number | null, on: number | null): number => (of !== null && on !== null ? of / on : 1);
/** middle on middle, along the rows of both, at the right size where both give one */
function centered(a: Pick<Layable, 'size' | 'voxel'>, b: Pick<Layable, 'size' | 'voxel'>): Affine {
  // sizes count only when both images give them in the plane: else a pixel is drawn as a pixel
  const measured = [1, 2].every((k) => a.voxel[k] !== null && b.voxel[k] !== null);
  return [0, 1, 2].map((k) => {
    const s = measured ? step(b.voxel[k]!, a.voxel[k]!) : 1;
    const from = b.size[k]! / 2;
    // a slide stands on a whole plane of a volume, so that it is there when the view is
    const to = k === 0 && b.size[0] === 1 ? Math.floor(a.size[0] / 2) + 0.5 : a.size[k]! / 2;
    const r = [0, 0, 0, to - s * from];
    r[k] = s;
    return r;
  });
}
const place = (x: Layable, space: string): Affine | undefined => x.places.find((p) => p.space === space)?.matrix;
const box = (m: Affine, size: readonly number[]): [Three, Three] => {
  const all = Array.from({ length: 8 }, (_, i) => applied(m, [i & 1 ? size[0]! : 0, i & 2 ? size[1]! : 0, i & 4 ? size[2]! : 0]));
  return [0, 1].map((e) => [0, 1, 2].map((k) => Math[e ? 'max' : 'min'](...all.map((p) => p[k]!)))) as [Three, Three];
};
/** whether the file says more about its place than that it begins at 0 */
const says = (x: Layable): boolean => !!x.own?.some((r, k) => Math.abs(r[3]!) > Math.abs(r[k]!) && !(x.flat && k === 0));

/** The places that a scene file gives to all of the images, in the form of a space that each names. */
export function placedBy(all: readonly Layable[], places: readonly Affine[]): Layable[] {
  return all.map((x, i) => ({ ...x, places: [{ space: SCENE, matrix: places[i]! }] }));
}
const SCENE = '\u0000scene';

/** The images that name a common space, largest group first; an image is in one group at most. */
function groupsOf(all: readonly Layable[]): { space: string; members: number[] }[] {
  const left = new Set(all.keys());
  const out: { space: string; members: number[] }[] = [];
  for (;;) {
    let best: { space: string; members: number[] } | null = null;
    for (const s of new Set([...left].flatMap((i) => all[i]!.places.map((p) => p.space))))
      for (const flat of [false, true]) {
        // two axes and three axes of the same name do not fit each other
        const members = [...left].filter((i) => all[i]!.flat === flat && place(all[i]!, s));
        if (members.length > 1 && members.length > (best?.members.length ?? 0)) best = { space: s, members };
      }
    if (!best) return out;
    out.push(best);
    best.members.forEach((i) => left.delete(i));
  }
}
/** the space that most images name, when two or more do */
export function commonSpace(all: readonly Layable[]): { space: string; n: number } | null {
  const g = groupsOf(all)[0];
  return g ? { space: g.space, n: g.members.length } : null;
}
/** whether every image names one common space */
export const share = (all: readonly Layable[]): boolean => groupsOf(all)[0]?.members.length === all.length;

/**
 * Which image is the first one (its pixels carry the labels, and the view counts them): a volume before a slide, then the largest one, then
 * the finest, then one that is not turned in the space it names.
 */
function firstOf(all: readonly Layable[], groups: readonly { space: string; members: number[] }[]): number {
  const slide = (x: Layable) => x.size[0] === 1;
  const extent = (x: Layable) => Math.hypot(...x.size.map((n, k) => (k === 0 && slide(x) ? 0 : n * (x.voxel[k] ?? 0))));
  const voxel = (x: Layable) => (x.voxel[1] ?? 1) * (x.voxel[2] ?? 1) * (slide(x) ? 1 : (x.voxel[0] ?? 1));
  const turned = (i: number) => {
    const g = groups.find((q) => q.members.includes(i));
    const m = g && place(all[i]!, g.space);
    if (!m) return 0;
    const parts = m.flatMap((r, k) => r.slice(0, 3).map((v, j) => ({ v: Math.abs(v), off: j !== k })));
    return parts.reduce((s, q) => s + (q.off ? q.v : 0), 0) / Math.max(...parts.map((q) => q.v));
  };
  const nearly = (p: number, q: number, by: number) => Math.abs(p - q) <= by * Math.max(p, q);
  return [...all.keys()].reduce((a, b) => {
    const [p, q] = [all[a]!, all[b]!];
    if (slide(p) !== slide(q)) return slide(p) ? b : a;
    if (!nearly(extent(p), extent(q), 0.1)) return extent(q) > extent(p) ? b : a;
    if (!nearly(voxel(p), voxel(q), 0.01)) return voxel(q) < voxel(p) ? b : a;
    return turned(b) < turned(a) - 1e-6 ? b : a;
  });
}

export interface Together {
  first: number;
  /** one per image; that of the first image leaves everything where it is */
  laid: Laid[];
}
/** Lays images on one of them. `first`: which one, when that is settled (a link says it). */
export function layTogether(all: readonly Layable[], first?: number): Together {
  const groups = groupsOf(all);
  const a = first ?? firstOf(all, groups);
  const base = all[a]!;
  const laid = all.map((): Laid => ({ matrix: SAME, how: 'space' }));
  const center = (i: number, lead: Layable, rel: Affine) => {
    const about = { size: [...lead.size] as Three, voxel: lead.voxel, rel };
    laid[i] = { matrix: compose(centered(base, about), rel), how: 'center', about };
  };
  const done = new Set([a]);
  for (const { space, members } of groups) {
    const lead = members.includes(a) ? a : members[0]!;
    const back = inverse(place(all[lead]!, space)!);
    if (!back) continue;
    for (const i of members) {
      if (done.has(i)) continue;
      const rel = compose(back, place(all[i]!, space)!);
      if (lead === a) laid[i] = space === SCENE ? { matrix: rel, how: 'scene' } : { matrix: rel, how: 'space', space };
      else center(i, all[lead]!, rel);
      done.add(i);
    }
  }
  const back = base.own && inverse(base.own);
  all.forEach((x, i) => {
    if (done.has(i)) return;
    if (back && x.own && x.flat === base.flat && (says(x) || says(base))) {
      const matrix = compose(back, x.own);
      const [lo, hi] = box(matrix, x.size);
      if (lo.every((v, k) => v < base.size[k]! && hi[k]! > 0)) return void (laid[i] = { matrix, how: 'own' });
    }
    center(i, x, SAME);
  });
  return { first: a, laid };
}
const laidOf = ({ matrix, how, space, about }: Laid): Laid => ({
  matrix,
  how,
  ...(space !== undefined ? { space } : {}),
  ...(about ? { about } : {}),
});
type First = Pick<VolumeInfo, 'size' | 'voxel'>;
/** An image beside `v` where a person laid it, or (null) back where the files say; in words why the marked places give no fit. */
export function layByHand(b: BesideImage, hand: HandAlign | null, v: First): BesideImage | string {
  const { stated, ...rest } = b;
  for (const k of ['hand', 'about', 'space'] as const) delete rest[k];
  const file = stated ?? laidOf(b);
  if (!hand) return { ...rest, ...file };
  const f = fitByHand(hand, b, v);
  return typeof f === 'string' ? f : { ...rest, matrix: f.matrix, how: 'hand', hand, stated: file };
}
/**
 * Which of the images on each other belong together, as the place of one of them: 0 is the first image. Images that a person or software laid on
 * each other are one group. One that nothing laid is a group of its own.
 */
export function groupOf(beside: readonly Pick<BesideImage, 'how' | 'hand'>[], k: number): number {
  for (let n = 0; k > 0 && n <= beside.length; n++) {
    const b = beside[k - 1];
    const on = !b ? 0 : b.how === 'center' ? k : (b.hand?.on ?? 0);
    if (on === k) return k;
    k = on;
  }
  return k;
}
const again = <T extends Laid>(b: T, v: First): T => (b.about ? { ...b, matrix: compose(centered(v, b.about), b.about.rel) } : b);
/** The places again after the pixel size of the first image was corrected: what was put in the middle, and what a person aligned. */
export const laidAgain = (v: Pick<VolumeInfo, 'size' | 'voxel' | 'beside'>): BesideImage[] | undefined =>
  v.beside?.map((b) => {
    if (!b.hand || !b.stated) return again(b, v);
    const file = { ...b, stated: again(b.stated, v) };
    const now = layByHand(file, b.hand, v);
    return typeof now === 'string' ? (layByHand(file, null, v) as BesideImage) : now;
  });

const short = (s = '') => (s.length > 80 ? `${s.slice(0, 79)}\u2026` : s);
const count = (n: number) => (n === 1 ? 'One image' : `${n} images`);
const be = (n: number) => (n === 1 ? 'is' : 'are');
/** One line about how the images lie to each other: which space was used, and what is not aligned. Empty for an image alone. */
export function laidText(
  beside: readonly Pick<BesideImage, 'how' | 'space' | 'voxel' | 'toldBeside' | 'hand'>[] | undefined,
  first: string,
): string {
  if (!beside?.length) return '';
  const of = (how: HowLaid) => beside.filter((b) => b.how === how);
  const spaces = [...new Set(of('space').map((b) => b.space))];
  const auto = of('hand').filter((b) => b.hand?.by === 'software').length;
  const loose = beside.filter((b, i) => b.how === 'hand' && b.hand?.on === i + 1).length;
  const [shared, own, center, hand, scene] = (['space', 'own', 'center', 'hand', 'scene'] as const).map((h) => of(h).length) as [
    number,
    number,
    number,
    number,
    number,
  ];
  return [
    shared
      ? `${shared === beside.length ? 'The images are' : `${count(shared)} ${be(shared)}`} placed by the space "${short(spaces[0])}", which ` +
        `${of('space').some((b) => b.toldBeside) ? 'other files of their dataset name' : 'their files name'}. ` +
        'Look whether they fit: the page does not check it.'
      : hand + scene === beside.length
        ? ''
        : 'The files name no common space.',
    scene
      ? `${scene === beside.length ? 'The images are' : `${count(scene)} ${be(scene)}`} placed by a scene file of the dataset. Look whether they fit: ` +
        'the page does not check it.'
      : '',
    hand > auto + loose ? `${count(hand - auto - loose)} ${be(hand - auto - loose)} aligned by hand.` : '',
    auto ? `${count(auto)} ${be(auto)} fitted by software, not checked.` : '',
    own ? `${count(own)} ${be(own)} placed by the numbers in the files, each in its own space. This is not an alignment.` : '',
    loose ? `${count(loose)} ${be(loose)} not aligned with ${first}.` : '',
    center ? `${count(center)} ${be(center)} not aligned: put in the middle of ${first}.` : '',
    beside.some((b) => b.how === 'center' && b.voxel[2] === null)
      ? 'Where the size of a pixel is not known, a pixel is drawn as a pixel.'
      : '',
  ]
    .filter(Boolean)
    .join(' ');
}
/**
 * What a scene file does to an image beside turning and moving it. `um`: the size of its voxels in the view (z, y, x). `tags`, `text`: said when a
 * side is more than 5 % longer or shorter than the files say, and when the image is mirrored: left and right matter in a brain. The view has the
 * pixels of the first image (`to`: its name). It can be the one that the scene stretches or mirrors, so the words are about the two together.
 */
export function reshaped(
  b: Pick<BesideImage, 'how' | 'matrix' | 'voxel' | 'system'>,
  first: Pick<VolumeInfo, 'voxel' | 'system'>,
  to: string,
): { um: VolumeInfo['voxel']; tags: string[]; text: string } {
  const plain = { um: b.voxel, tags: [], text: '' };
  const { voxel } = first;
  if (b.how !== 'scene' || [...voxel, ...b.voxel].some((u) => u === null)) return plain;
  const um = [0, 1, 2].map((k) => Math.hypot(...b.matrix.map((r, i) => r[k]! * voxel[i]!))) as Three;
  const times = um.map((u, k) => u / b.voxel[k]!) as Three;
  const other = times.some((t) => Math.abs(t - 1) > 0.05);
  const evenly = times.every((t) => Math.abs(t / times[2] - 1) <= 0.05);
  const n = (t: number) => String(+t.toPrecision(3));
  // a file can say itself that its pixels run the other way
  const way = (m?: Affine) => {
    const [z, y, x] = (m ?? SAME) as [number[], number[], number[]];
    const minor = (i: number, j: number) => y[i]! * x[j]! - y[j]! * x[i]!;
    return Math.sign(z[0]! * minor(1, 2) - z[1]! * minor(0, 2) + z[2]! * minor(0, 1));
  };
  const mirrored = way(b.matrix) * way(b.system?.matrix) * way(first.system?.matrix) < 0;
  const said = [
    ...(!other
      ? []
      : evenly
        ? [`${n(times[2])} times as large as the files say`]
        : [`${n(times[2])} times as long in x, ${n(times[1])} in y and ${n(times[0])} in z as the files say`]),
    ...(mirrored ? ['mirrored: check left and right'] : []),
  ];
  return {
    um: other ? um : b.voxel,
    tags: [...(other ? [evenly ? `other size: ${n(times[2])} times` : 'other shape'] : []), ...(mirrored ? ['mirrored'] : [])],
    text: said.length ? `Next to "${short(to)}", shown ${said.join(', and ')}.` : '',
  };
}
/** all files of an opened image: those of the first one, and of the images beside it */
export const filesIn = (v: Pick<VolumeInfo, 'files' | 'beside'>): FileRef[] => [...v.files, ...(v.beside ?? []).map((b) => b.file)];
/** all Zarrs that an opened image reads */
export const zarrsIn = (v: Pick<VolumeInfo, 'zarr' | 'beside'>): string[] =>
  [...(v.zarr ?? []), ...(v.beside ?? []).map((b) => b.zarr)].map((p) => p.zarr);

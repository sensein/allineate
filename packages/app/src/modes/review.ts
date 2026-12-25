// Review mode (issue #19, UI-MODES.md section 4): the queue, the decisions and their export. Pure: no DOM, no viewer.
// Decisions are kept in the page, exported as JSON or CSV, and saved in project files with their slab (#253, readReview).
// Reviewer names are self-asserted until signatures exist (#25); the export says so.

export type Decision = 'accept' | 'reject' | 'unsure';
export const DECISIONS: readonly Decision[] = ['accept', 'reject', 'unsure'];
export const DECISION_KEYS: Record<string, Decision> = { a: 'accept', r: 'reject', u: 'unsure' };
export const REASONS = ['missed regions', 'false positives', 'boundary off', 'artifact', 'wrong scale'] as const;

export interface ReviewItem {
  id: string;
  /** global voxel coordinates, in the viewer's dimension order */
  position: number[];
  crossSectionScale?: number;
  question?: string;
}
export interface ReviewRecord {
  item: string;
  decision: Decision;
  reasons: string[];
  note: string;
  reviewer: string;
  time: string;
  /** the view when the decision was made (the reviewer may have panned) */
  view: { position: number[]; crossSectionScale?: number; /** the image shown: even, stored, seams or mixed (#273) */ image?: string };
  /** the visible layers when the decision was made */
  layers: string[];
}
/** The slab a queue and its decisions belong to: its names, and the zarr ids of its strips (what the positions refer to). */
export interface ReviewSlab {
  sub: string;
  stain: string;
  sample: string;
  session: string;
  /** 'slab', 'strip' for one strip, or 'image' for an image of another dandiset (`sub` is then its name, `strips` its id) */
  mode: string;
  strips: string[];
}
export interface ReviewState {
  items: ReviewItem[];
  records: Record<string, ReviewRecord>;
  i: number;
  /** null for the empty queue only */
  slab: ReviewSlab | null;
  /** the queue came from a file that names no slab (made before #249): nothing says that its positions belong to `slab` */
  unnamed?: boolean;
}

export const MAX_ITEMS = 1000;
export const MAX_QUEUE_BYTES = 1 << 20;

export const emptyReview = (): ReviewState => ({ items: [], records: {}, i: 0, slab: null });

/** the same strips, in any order: positions of one are positions of the other */
export const sameStrips = (a: ReviewSlab, b: ReviewSlab): boolean => [...a.strips].sort().join() === [...b.strips].sort().join();
export const slabTitle = (s: ReviewSlab): string =>
  s.mode === 'image' ? s.sub : `${s.sub} ${s.stain} sample ${s.sample}${s.mode === 'strip' ? ', one strip' : ''}`;

/** A small seeded generator (mulberry32): the same seed gives the same queue. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface QueueSpec {
  seed: number;
  n: number;
  /** the current position: coordinates not varied (the plane, time) are kept */
  base: number[];
  /** per varied dimension index, the [lo, hi) range of global coordinates */
  ranges: Record<number, [number, number]>;
  crossSectionScale?: number;
  /** fraction of each range left out at both ends (the edges of a slab are mostly empty) */
  margin?: number;
}

/** Random fields of view on the current plane of the open volume (the source until the harness writes worst-case lists, #16). */
export function randomQueue(q: QueueSpec): ReviewItem[] {
  const r = rng(q.seed);
  const m = q.margin ?? 0.15;
  const items: ReviewItem[] = [];
  for (let k = 0; k < Math.min(q.n, MAX_ITEMS); k++) {
    const p = [...q.base];
    for (const [d, [lo, hi]] of Object.entries(q.ranges)) p[+d] = Math.round(lo + (hi - lo) * (m + (1 - 2 * m) * r())) + 0.5;
    const it: ReviewItem = { id: `v${k + 1}`, position: p, question: 'Is the result on this view right?' };
    if (q.crossSectionScale !== undefined) it.crossSectionScale = q.crossSectionScale;
    items.push(it);
  }
  return items;
}

const MAX_STRIPS = 200;
const ZARR_ID = /^(?:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|f[0-9a-f]{64})$/;
/** the `slab` of a queue file (untrusted); null when the file has none */
function readSlab(x: unknown): ReviewSlab | null {
  if (x === undefined || x === null) return null;
  const o = x as Record<string, unknown>;
  const strips = o.strips;
  if (
    !Array.isArray(strips) ||
    !strips.length ||
    strips.length > MAX_STRIPS ||
    !strips.every((v) => typeof v === 'string' && ZARR_ID.test(v))
  )
    throw new Error('slab: strips must be a list of zarr ids');
  const name = (k: string) => (typeof o[k] === 'string' ? o[k].slice(0, 80) : '');
  return {
    sub: name('sub'),
    stain: name('stain'),
    sample: name('sample'),
    session: name('session'),
    mode: o.mode === 'strip' || o.mode === 'image' ? o.mode : 'slab',
    strips: strips as string[],
  };
}

/**
 * Check a queue file (untrusted): `{"items": [...]}` or a list; each item has a position (finite numbers, `dims` of them)
 * and optionally an id, a zoom and a question. `slab` says which slab the positions are on; it is null for a list and for the
 * exports made before #249, which do not say. Throws with the first problem.
 */
export function readQueue(text: string, dims: number): { items: ReviewItem[]; slab: ReviewSlab | null } {
  if (text.length > MAX_QUEUE_BYTES) throw new Error(`queue file over ${MAX_QUEUE_BYTES >> 10} KB`);
  const j: unknown = JSON.parse(text);
  const list = Array.isArray(j) ? j : j && typeof j === 'object' ? (j as { items?: unknown }).items : undefined;
  if (!Array.isArray(list) || !list.length) throw new Error('no items (expected {"items": [...]})');
  if (list.length > MAX_ITEMS) throw new Error(`more than ${MAX_ITEMS} items`);
  const slab = Array.isArray(j) ? null : readSlab((j as { slab?: unknown }).slab);
  const seen = new Set<string>();
  const items = list.map((x, k) => {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const pos = o.position;
    if (!Array.isArray(pos) || pos.length !== dims || !pos.every((v) => typeof v === 'number' && Number.isFinite(v)))
      throw new Error(`item ${k + 1}: position must be ${dims} numbers`);
    let id = typeof o.id === 'string' && o.id.length <= 80 ? o.id : `item${k + 1}`;
    while (seen.has(id)) id += "'";
    seen.add(id);
    const it: ReviewItem = { id, position: pos as number[] };
    if (typeof o.crossSectionScale === 'number' && o.crossSectionScale > 0 && Number.isFinite(o.crossSectionScale))
      it.crossSectionScale = o.crossSectionScale;
    if (typeof o.question === 'string') it.question = o.question.slice(0, 300);
    return it;
  });
  return { items, slab };
}

/** The image a decision was made on (a record's `view.image`, #273): what `imageRecord` names. */
const IMAGES = ['even', 'stored', 'seams', 'mixed'];

/**
 * A review saved in a project file (#253): the `allineate.review/1` object exportReview writes, from a file (untrusted). Its
 * queue is checked as a queue file's (readQueue) and must name its slab; each record belongs to one item of the queue and has
 * a decision, reasons, a note, a reviewer and a time of bounded length, the view it was made in (`dims` coordinates) and the
 * visible layers. Throws with the first problem. Opens at the first item without a decision.
 */
export function readReview(x: unknown, dims: number): ReviewState {
  const o = (x && typeof x === 'object' && !Array.isArray(x) ? x : {}) as Record<string, unknown>;
  if (o.schema !== 'allineate.review/1') throw new Error('not a review (allineate.review/1)');
  const q = readQueue(JSON.stringify({ items: o.items, slab: o.slab ?? null }), dims);
  if (!q.slab) throw new Error('it does not say which slab it is for');
  const ids = new Set(q.items.map((it) => it.id));
  if (!Array.isArray(o.records) || o.records.length > q.items.length) throw new Error('records: a list of at most one per item required');
  const records: Record<string, ReviewRecord> = {};
  const text = (v: unknown, max: number, what: string): string => {
    if (typeof v !== 'string' || v.length > max) throw new Error(`${what}: a text of at most ${max} characters required`);
    return v;
  };
  const nums = (v: unknown): v is number[] =>
    Array.isArray(v) && v.length === dims && v.every((n) => typeof n === 'number' && Number.isFinite(n));
  o.records.forEach((x, k) => {
    const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const at = `record ${k + 1}`;
    if (typeof r.item !== 'string' || !ids.has(r.item) || records[r.item]) throw new Error(`${at}: an item of the queue, once, required`);
    if (!DECISIONS.includes(r.decision as Decision)) throw new Error(`${at}: decision must be one of ${DECISIONS.join(', ')}`);
    if (!Array.isArray(r.reasons) || r.reasons.length > REASONS.length) throw new Error(`${at}: reasons must be a list`);
    const view = (r.view && typeof r.view === 'object' ? r.view : {}) as Record<string, unknown>;
    if (!nums(view.position)) throw new Error(`${at}: view.position must be ${dims} numbers`);
    const scale = view.crossSectionScale;
    if (scale !== undefined && !(typeof scale === 'number' && scale > 0 && Number.isFinite(scale)))
      throw new Error(`${at}: view.crossSectionScale must be a positive number`);
    const image = view.image;
    if (image !== undefined && !IMAGES.includes(image as string)) throw new Error(`${at}: view.image must be one of ${IMAGES.join(', ')}`);
    if (!Array.isArray(r.layers) || r.layers.length > 200) throw new Error(`${at}: layers must be a list of at most 200 names`);
    records[r.item] = {
      item: r.item,
      decision: r.decision as Decision,
      reasons: r.reasons.map((v, i) => text(v, 80, `${at}: reason ${i + 1}`)),
      note: text(r.note, 2000, `${at}: note`),
      reviewer: text(r.reviewer, 200, `${at}: reviewer`),
      time: text(r.time, 40, `${at}: time`),
      view: {
        position: [...view.position],
        ...(scale !== undefined ? { crossSectionScale: scale as number } : {}),
        ...(image !== undefined ? { image: image as string } : {}),
      },
      layers: r.layers.map((v, i) => text(v, 200, `${at}: layer ${i + 1}`)),
    };
  });
  const first = q.items.findIndex((it) => !records[it.id]);
  return { items: q.items, records, i: first < 0 ? 0 : first, slab: q.slab, ...(o.queue_without_slab === true ? { unnamed: true } : {}) };
}

export const clampIndex = (s: ReviewState, i: number): number => Math.max(0, Math.min(s.items.length - 1, i));
export const step = (s: ReviewState, delta: number): ReviewState => ({ ...s, i: clampIndex(s, s.i + delta) });

/** Record a decision on the current item and move to the next undecided one after it (or stay at the end). */
export function decide(s: ReviewState, rec: Omit<ReviewRecord, 'item'>): ReviewState {
  const it = s.items[s.i];
  if (!it) return s;
  const records = { ...s.records, [it.id]: { ...rec, item: it.id, reasons: [...rec.reasons] } };
  let i = s.i;
  for (let k = s.i + 1; k < s.items.length; k++)
    if (!records[s.items[k]!.id]) {
      i = k;
      break;
    }
  if (i === s.i && s.i < s.items.length - 1) i = s.i + 1;
  return { ...s, records, i };
}

export function progress(s: ReviewState): { done: number; total: number; counts: Record<Decision, number> } {
  const counts: Record<Decision, number> = { accept: 0, reject: 0, unsure: 0 };
  let done = 0;
  for (const it of s.items) {
    const r = s.records[it.id];
    if (r) {
      done++;
      counts[r.decision]++;
    }
  }
  return { done, total: s.items.length, counts };
}

/** The review as JSON: the slab, the queue and one record per decided item. */
export function exportReview(s: ReviewState, meta: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      schema: 'allineate.review/1',
      note: 'Reviewer names are self-asserted (no signatures yet).',
      ...meta,
      slab: s.slab,
      ...(s.unnamed ? { queue_without_slab: true } : {}),
      items: s.items,
      records: s.items.map((it) => s.records[it.id]).filter(Boolean),
    },
    null,
    1,
  );
}

const csvCell = (v: unknown): string => {
  let t = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; // a CSV opens in a spreadsheet: text never starts a formula
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
export function reviewCsv(s: ReviewState): string {
  const head = ['item', 'decision', 'reasons', 'note', 'reviewer', 'time', 'position', 'crossSectionScale'];
  head.push('subject', 'stain', 'sample', 'session', 'strips', 'queue_without_slab', 'image');
  const b = s.slab;
  const slab = [b?.sub, b?.stain, b?.sample, b?.session, b?.strips.join(' '), s.unnamed ? 'yes' : ''];
  const rows = s.items
    .map((it) => s.records[it.id])
    .filter((r): r is ReviewRecord => !!r)
    .map((r) => [
      r.item,
      r.decision,
      r.reasons.join('; '),
      r.note,
      r.reviewer,
      r.time,
      r.view.position.join(' '),
      r.view.crossSectionScale ?? '',
      ...slab,
      r.view.image ?? '',
    ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}

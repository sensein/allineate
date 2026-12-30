// Made-up strips of a slab in the two forms of DANDI:000108 (issue #242), from the same voxels: `old` is OME-Zarr 0.4 in Zarr v2, `new` is 0.6 in Zarr v3
// with shards. Used by the unit tests of the reader and by strip_forms_test.mjs. No files: a store is a Map from path to bytes (zarr_stores.mjs).
import { makeZarr } from './zarr_stores.mjs';

const AXES = [{ name: 't', type: 'time', unit: 'second' }, { name: 'c', type: 'channel' }, ...['z', 'y', 'x'].map((name) => ({ name, type: 'space', unit: 'micrometer' }))];
const steps = (sp, at) => [{ type: 'scale', scale: [1, 1, ...sp] }, { type: 'translation', translation: [0, 0, ...at] }];

/**
 * One strip. `value(z, y, x)`: its counts; `sp`, `at`: voxel size and place as stated (um; z, y, x); `levels`. New form only: `fix`: { scale, shift }, the correction that it
 * carries (place now = scale * stated place + shift); `was`: the id of the zarr before, `earlier`: those before that one; `filled`: camera images that were missing are empty parts now
 */
export function makeStrip(form, { shape, value, sp, at, levels = 3, fix = null, was = null, earlier = null, filled = false }) {
  const isNew = form === 'new', chunk = [1, 1, 16, 32, 32];
  const store = makeZarr({ v: isNew ? 3 : 2, version: isNew ? '0.6' : '0.4', axes: AXES, shape: [1, 1, ...shape], dtype: 'uint16', value: ([, , z, y, x]) => value(z, y, x), chunk, shard: isNew ? [1, 1, 1, 8, 3] : null, scale: [1, 1, ...sp], place: [0, 0, ...at], levels, codecName: 'blosc' });
  const put = (k, x) => store.set(k, Buffer.from(JSON.stringify(x)));
  if (!isNew) {   // old files state one place for all levels
    const d = JSON.parse(store.get('.zattrs')); d.multiscales[0].datasets.forEach((q, l) => { q.coordinateTransformations = steps(sp.map((v) => v * 2 ** l), at); }); put('.zattrs', d); return store;
  }
  const d = JSON.parse(store.get('zarr.json')), m = d.attributes.ome.multiscales[0], k = fix ? fix.scale : [1, 1, 1], now = sp.map((v, a) => v * k[a]), place = at.map((v, a) => v * k[a] + (fix ? fix.shift[a] : 0));
  m.coordinateSystems = ['slab', ...(fix ? ['original'] : [])].map((name) => ({ name, axes: AXES }));
  m.datasets.forEach((q, l) => { q.coordinateTransformations = [{ type: 'sequence', name: `level-${q.path}-to-slab`, input: { path: q.path }, output: { name: 'slab' }, transformations: steps(now.map((v) => v * 2 ** l), place.map((v, a) => v + (now[a] * (2 ** l - 1)) / 2)) }]; });
  if (fix) m.coordinateTransformations = [{ type: 'sequence', name: 'correction', input: { name: 'original' }, output: { name: 'slab' }, transformations: steps(k, fix.shift) }];
  d.attributes.allineate = { corrected: !!fix, ...(fix ? { transforms: { correction: { how: 'made up', ...(filled ? { missing_images: 'made up' } : {}) } } } : {}), numbers_before: { ome_zarr_version: '0.4', zarr_id: was, ...(earlier ? { earlier_zarr_ids: earlier } : {}), coordinateTransformations: [{ path: '0', coordinateTransformations: steps(sp, at) }] } };
  put('zarr.json', d); return store;
}

/** the archive's list of the files of a store, as S3 answers it: `q` are the parameters of the request, the prefix starts with zarr/<id>/ */
export function listOf(id, store, q) {
  const all = [...store.keys()].map((k) => `zarr/${id}/${k}`).filter((k) => k.startsWith(q.get('prefix') || '') && k > (q.get('start-after') || '')).sort(), most = +(q.get('max-keys') || 1000), keys = all.slice(0, most);
  return `<ListBucketResult><KeyCount>${keys.length}</KeyCount><IsTruncated>${all.length > most}</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}</ListBucketResult>`;
}

// ---- a slab of three strips of one made-up tissue. The files state the strips as if they lay in a row; they do not, and their voxels are lower than stated
export const SHAPE = [16, 192, 320], SP = [2.5, 3.6, 2.5], H = 3.4, STEP = 160;
const OFF = [[0, 0, 0], [5, 40, -15], [-5, 20, 20]];                              // um (z, y, x) that each strip lies from where it is stated
export const STATED = OFF.map((_, i) => [1000, 500 + i * STEP * SP[1], 200]), TRUE = STATED.map((p, i) => p.map((v, a) => +(v + OFF[i][a] + (a === 1 ? (SHAPE[1] / 2) * (SP[1] - H) : 0)).toFixed(6)));
export const FIX = STATED.map((p, i) => ({ scale: [1, H / SP[1], 1], shift: TRUE[i].map((v, a) => v - p[a] * [1, H / SP[1], 1][a]) }));
/** the row of the slab in joins.json */
export const JOIN = { knots: OFF.map((o, i) => [STATED[i][1] + (SHAPE[1] / 2) * SP[1], ...o]), stains: { NN: { h: H, strips: TRUE.map((p, i) => [i + 1, ...p]), seams: [[1, 2, 176, 1, 0, 0], [2, 3, 176, 1, 0.1, 0.1]] } } };
/** counts of the tissue at a true place (um): never 0 */
const tissue = (z, y, x) => Math.round(900 + 500 * Math.sin(y / 37) * Math.cos(x / 53) + 300 * Math.sin((x + y) / 19) + 2 * (z - 1000));
/** the store of strip `i`, 0 to 2. New ones carry their correction */
export const strip = (form, i, was = null, change = {}) => makeStrip(form, { shape: SHAPE, value: (z, y, x) => tissue(TRUE[i][0] + (z + 0.5) * SP[0], TRUE[i][1] + (y + 0.5) * H, (change.fix || FIX[i]).shift[2] + STATED[i][2] + (x + 0.5) * SP[2]), sp: SP, at: STATED[i], ...(form === 'new' ? { fix: FIX[i], was } : {}), ...change });
/** the same strip with room for missing camera images: it begins `BEFORE` voxels further left than the file before, which is before the slab's zero point, and ends as many further right */
export const BEFORE = 100;
export const filledStrip = (i, was = null) => strip('new', i, was, { filled: true, fix: { ...FIX[i], shift: FIX[i].shift.map((v, a) => v - (a === 2 ? BEFORE * SP[2] : 0)) }, shape: [SHAPE[0], SHAPE[1], SHAPE[2] + 2 * BEFORE] });

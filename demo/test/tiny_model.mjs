// Small networks that a browser test runs in place of the site's models: they are in the repository (packages/runtime/test/fixtures, about 1 to 2 kB each,
// scripts/make_tiny_onnx.py), so nothing is downloaded, and a tile takes milliseconds. What they find means nothing.
//   tiny         a mask, as unet3d_tissue
//   tiny_cells   objects, as unet3d_nuclei: bright spots about the size of a cell
//   slow_cells   the same as tiny_cells, but a tile takes seconds on a software GPU: for a run that is cancelled or paused
// `await tinyModels(ctx)` adds them to the registry of every page of the browser context. `change(entry)` may return another entry, for one that is retired, say.
import { createHash } from 'crypto';
import fs from 'fs';
import { fileURLToPath } from 'url';

const DIR = fileURLToPath(new URL('../../packages/runtime/test/fixtures/', import.meta.url));
const file = (name) => { const b = fs.readFileSync(DIR + name); return [{ name, precision: 'fp32', bytes: b.length, sha256: createHash('sha256').update(b).digest('hex') }]; };
const MASK = { kind: 'threshold', channel: 0, threshold: 0.5 }, CELLS = { kind: 'instances', prob: 0, dist: 1, fg_thr: 0.5, seed_thr: 0.6, min_volume_um3: 50 };
const MODELS = [
  { id: 'tiny', like: 'unet3d_tissue', label: 'Tiny network of the unit tests (mask)', file: 'tiny3d.onnx', outputs: ['tissue_prob'], decode: MASK, core: 96, halo: 16 },
  { id: 'tiny_cells', like: 'unet3d_nuclei', label: 'Tiny network of the unit tests (cells)', file: 'cells3d.onnx', outputs: ['nuclei_prob', 'nuclei_dist'], decode: CELLS, core: 96, halo: 16 },
  { id: 'slow_cells', like: 'unet3d_nuclei', label: 'Slow network of the tests (cells)', file: 'slow3d.onnx', outputs: ['nuclei_prob', 'nuclei_dist'], decode: CELLS, core: 128, halo: 16 },
];

/** the entries, made from those of the site's own networks in the registry `reg` */
export const tinyEntries = (reg) => MODELS.map((m) => {
  const like = reg.models.find((q) => q.id === m.like), { card, ...rest } = like;
  return { ...rest, id: m.id, label: m.label, files: file(m.file), zoom_um_per_px: [0.01, 1000], run: { ...like.run, inputs: [{ ...like.run.inputs[0], planes: [3, 27] }], settings: like.run.settings.map((q) => ({ ...q, default: m.decode[q.name] })) },
    onnx: { input: 'x', outputs: m.outputs, multiple: [4, 16, 16], decode: m.decode, tile: { core: m.core, halo: m.halo }, z_context: 1, norm: 'view', px_per_voxel: 2 } };
});
/** the registry `reg` with the small networks in it */
export const withTiny = (reg, change = (e) => e) => ({ ...reg, models: [...reg.models, ...tinyEntries(reg).map(change)] });
/** what makes an entry one that left the menu, and that only a link still names */
export const retired = (e) => ({ ...e, status: 'retired', status_reason: 'made up for the tests' });

/** every page of `ctx` (a browser context or a page) gets the small networks beside the site's models */
export async function tinyModels(ctx, change) {
  await ctx.route('**/models/registry.json', async (r) => { const got = await r.fetch(); return r.fulfill({ response: got, json: withTiny(await got.json(), change) }); });
  await ctx.route(/\/models\/weights\/(tiny3d|cells3d|slow3d)\.onnx$/, (r) => r.fulfill({ path: DIR + new URL(r.request().url()).pathname.split('/').pop() }));
}

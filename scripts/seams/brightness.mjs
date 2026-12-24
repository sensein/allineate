// Brightness of the same tissue in the two strips of every seam, in the rows around the cut (issue #295, docs/models/STRIPS.md): stored
// counts and with even illumination, level 2, up to 6 blocks per seam. Run after a first scripts/build_joins.py, which gives the cuts.
//   node scripts/seams/brightness.mjs <measured>/part*.jsonl <out>/b<part>.jsonl      env: PART and OF, for one share of the images
import fs from 'node:fs';
import { Zarr } from '../../demo/zarr.js';
import { EvenField } from '../../demo/illumination.js';
const files = process.argv.slice(2), out = fs.createWriteStream(files.pop()), DEMO = new URL('../../demo/', import.meta.url), LEVEL = 2, F = 2 ** LEVEL;
const { slabs } = JSON.parse(fs.readFileSync(new URL('joins.json', DEMO))), images = new Map();
for (const line of files.flatMap((f) => fs.readFileSync(f, 'utf8').trim().split('\n'))) {
  const r = JSON.parse(line), slab = [r.sub, r.ses, r.sample].join('/'), key = slab + '/' + r.stain, t = slabs[slab]?.stains[r.stain];
  const s = t?.seams.find((q) => q[0] === r.a && q[1] === r.b), at = (n) => t.strips.find((q) => q[0] === n);
  if (!s || !r.blocks.length) continue;
  const d = [r.sc[0], t.h, r.sc[2]].map((v, i) => (at(r.b)[i + 1] - at(r.a)[i + 1]) / v); // from one strip to the next, in voxels
  images.set(key, [...(images.get(key) || []), { ...r, d, cut: s[2] }]);
}
const stats = (v) => { v.sort(); return [0.05, 0.25, 0.5, 0.75, 0.95, 0.99].map((p) => +Math.log(v[Math.floor(p * (v.length - 1))] + 1).toFixed(3)); };
for (const [k, [key, seams]] of [...images].entries()) {
  if (k % +(process.env.OF || 1) !== +(process.env.PART || 0)) continue;
  let field = null;
  const file = new URL(`illumination/${key.replaceAll('/', '_')}.json`, DEMO);
  try { field = new EvenField(JSON.parse(fs.readFileSync(file))); } catch { /* none for this image */ }
  const strips = new Map(), open = async (id) => { if (!strips.has(id)) { const z = new Zarr(id); await z.init(); strips.set(id, z); } return strips.get(id); };
  for (const r of seams) {
    const ids = [r.za, r.zb], z = await Promise.all(ids.map(open)), blocks = [];
    // a strip that the correction does not know is shown as stored beside corrected ones
    const known = ids.map((id) => !!field && field.knows(id)), even = known.includes(true);
    for (const b of r.blocks.slice(0, 6)) {
      // the middle of a measured block (its corner is in voxels of level 3), at the row of the cut
      const box = (d) => { 
        const [c0, c1, c2] = [b.z * 8 + 128, r.cut, b.x * 8 + 192].map((v, i) => Math.round((v - d[i]) / F)); 
        return [c0 - 24, c0 + 24, c1 - 5, c1 + 5, c2 - 48, c2 + 48]; };
      const at = [box([0, 0, 0]), box(r.d)]; if (at.some((q, i) => q.some((v, a) => v < 0 || v > z[i].levels[LEVEL].shape[a >> 1]))) continue;
      const raw = await Promise.all(z.map((m, i) => m.counts(LEVEL, ...at[i])));
      const light = (v, i) => stats(Float32Array.from(!known[i] ? v : field.corrected(ids[i], z[i].levels[LEVEL].sp, at[i], v)));
      blocks.push({ s: raw.map((v) => stats(Float32Array.from(v))), e: even ? raw.map(light) : null });
    }
    out.write(JSON.stringify({ za: r.za, zb: r.zb, blocks }) + '\n');
  }
}
out.end();

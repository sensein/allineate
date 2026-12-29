// The record of the archive's lists (archive_lists.json) against the archive itself, without a browser (#414). The browser tests get these
// lists from the record (archive_lists.mjs), so this test is what tells us when the archive has changed.
//   node tests/browser/archive_lists_test.mjs                    compare: one list for each strip, four at a time
//   node tests/browser/archive_lists_test.mjs --write            write the record again, for the strips it holds
//   node tests/browser/archive_lists_test.mjs --write <id> ...   the same, with these strips too (the last lines of a browser test name them)
// A slab is recorded whole: a page that closes early has asked for some of its strips only, and the next run asks for the others.
// When to write it again: when the nightly check names a difference, and a person agrees that the archive has changed. Until then the
// difference is a finding, not a reason to change the record. And when a test opens a strip that is not in the record.
// It runs every night in .github/workflows/live-check.yml, whose tests are those that name process.env.LIVE; a failure goes into its issue.
// Env: RESULT_JSON
import fs from 'node:fs';
import { Zarr } from '../../packages/app/site/zarr.js';
import { LISTS, listOf, pieces, recordedFiles, strips, wanted } from './archive_lists.mjs';

const RECORD = new URL('./archive_lists.json', import.meta.url), AT_ONCE = 4, WAITS = [0, 10000, 30000], MOST = 300000;   // ms before each round (the later ones only for strips without an answer), and for all of it
const COARSE = ['4', '5', '6'], FINER = ['0', '1', '2', '3'];                       // every strip of the catalog has seven levels; held() looks at the last three
const real = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const files = new Map(); let source = 'archive';                                    // strip -> the files in its last list from the archive
globalThis.fetch = async (url, how) => {
  if (!LISTS.test(String(url))) throw new Error(`not a list: ${url}`);
  if (source === 'record') return new Response(listOf(recordedFiles(String(url))).body);
  const r = await real(url, how); if (!r.ok) return r;
  const text = await r.text(), { id, from } = wanted(String(url)); if (from) files.set(id, [...text.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]));
  return new Response(text);
};
/** what the page says about a strip, from this source: 'all', 'part', 'none', or null */
function page(id) {
  const z = new Zarr(id), held = (l) => { const g = (strips[id] || {})[l]; return g && typeof g[0] === 'number' ? g : [1, 1, 1]; };
  z.levels = [...FINER, ...COARSE].map((l) => ({ path: l, shape: held(l), chunks: [1, 1, 1] }));   // as many pieces as recorded
  return z.held(undefined, []);                                                     // asked once: the next round asks again
}
/** the pieces of a level in the last list */
const now = (id, l) => files.get(id).flatMap((f) => (f.startsWith(`zarr/${id}/${l}/0/0/`) ? [f.split('/').slice(5).join('/')] : [])).sort();
const said = new Map(), errors = new Map(), t0 = Date.now();
async function ask(ids) {
  for (const wait of WAITS) {
    const left = ids.filter((id) => !said.has(id)); if (!left.length) return;
    await sleep(wait);
    await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let id; Date.now() - t0 < MOST && (id = left.shift()); ) try { const s = await page(id); if (!files.has(id)) throw new Error('refused'); said.set(id, s); } catch (e) { errors.set(id, e.message); } }));
  }
}

const at = process.argv.indexOf('--write');
if (at > 0) {
  const ids = [...Object.keys(strips), ...process.argv.slice(at + 1)], out = {}, slab = (a) => [a.sub, a.session, a.sample, a.stain].join();
  const catalog = JSON.parse(fs.readFileSync(new URL('../../packages/app/site/assets.json', import.meta.url), 'utf8')), slabs = new Set(catalog.filter((a) => ids.includes(a.zarr)).map(slab));
  ids.push(...catalog.filter((a) => slabs.has(slab(a))).map((a) => a.zarr)); ids.splice(0, ids.length, ...[...new Set(ids)].sort());
  await ask(ids);
  const none = ids.filter((id) => !said.has(id)); if (none.length) { console.error(`no answer for ${none.length} strips, nothing is written: ${none.join(' ')}`); process.exit(1); }
  for (const id of ids) {
    const levels = COARSE.map((l) => [l, now(id, l)]);
    if (!levels.some(([, p]) => p.length)) for (const l of FINER.toReversed()) {    // no piece here: the page then asks for each finer level
      const r = await real(`https://dandiarchive.s3.amazonaws.com/?list-type=2&max-keys=1&prefix=zarr/${id}/${l}/0/`), n = (await r.text()).match(/<KeyCount>(\d)</);
      if (!n) { console.error(`no answer for level ${l} of ${id}, nothing is written`); process.exit(1); }
      if (n[1] === '0') levels.unshift([l, []]);
    }
    out[id] = Object.fromEntries(levels.map(([l, p]) => {
      const grid = [0, 1, 2].map((a) => Math.max(-1, ...p.map((q) => +q.split('/')[a])) + 1);
      return [l, p.length && String(pieces(grid).sort()) === String(p) ? grid : p];
    }));
  }
  const what = 'Which pieces the data archive holds of each strip that the browser tests open: level -> grid [z, y, x], all there. Written by archive_lists_test.mjs --write, which says when.';
  fs.writeFileSync(RECORD, `{\n"what": ${JSON.stringify(what)},\n"strips": {\n${ids.map((id) => `${JSON.stringify(id)}: ${JSON.stringify(out[id])}`).join(',\n')}\n}\n}\n`);
  console.log(`${ids.length} strips written, ${ids.length - Object.keys(strips).length} of them new, in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  process.exit(0);
}

const checks = [], check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const ids = Object.keys(strips), some = (a) => a.slice(0, 20).join(' ; ') + (a.length > 20 ? ` ; and ${a.length - 20} more` : '');
await ask(ids);
const silent = ids.filter((id) => !said.has(id)), told = ids.filter((id) => said.has(id));
check('the archive answers for every recorded strip', ids.length > 400 && !silent.length, `${told.length} of ${ids.length}${silent.length ? `; not for ${some(silent.map((id) => `${id} (${errors.get(id) || 'not asked: no time left'})`))}` : ''}`);
const other = told.flatMap((id) => COARSE.flatMap((l) => { const was = pieces(strips[id][l]).toSorted(), is = now(id, l); return String(was) === String(is) ? [] : [`${id} level ${l}: ${was.length} pieces recorded, ${is.length} now`]; }));
check('the archive holds the pieces that the record says', told.length && !other.length, other.length ? `${other.length} levels differ: ${some(other)}` : `${told.length} strips`);
source = 'record'; const differ = []; const count = {};
for (const id of told) { const s = await page(id); count[s] = (count[s] || 0) + 1; if (s !== said.get(id)) differ.push(`${id}: ${s} from the record, ${said.get(id)} from the archive`); }
check('the page reads a list of the archive as it reads the recorded one', told.length && !differ.length, differ.length ? some(differ) : JSON.stringify(count));
if (process.env.RESULT_JSON) fs.writeFileSync(process.env.RESULT_JSON, JSON.stringify({ checks }));
const bad = checks.filter((c) => !c.ok).length;
console.log(`${checks.length - bad} of ${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
process.exit(bad ? 1 : 0);

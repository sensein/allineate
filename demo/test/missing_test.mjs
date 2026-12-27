// Strips the archive lists but does not hold completely: a slab opens with the strips that exist and the page names the others;
// when none can be shown the page says so and the slab from before is gone; a server error is an error, not a missing strip.
// The gaps are made here (routes answer 404 / 500); the rest is read from DANDI. Env: SITE=<assembled tree>, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8439), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const BASE = `http://127.0.0.1:${PORT}/`, assets = JSON.parse(fs.readFileSync(path.join(process.env.SITE, 'assets.json'), 'utf8'));
const NN = assets.filter((a) => a.sub === 'MITU01h3' && a.sample === '4' && a.stain === 'NN').sort((a, b) => a.chunk - b.chunk);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const link = (ui) => `${BASE}index.html#s=` + encodeURIComponent(JSON.stringify({ v: 1, ui }));
const SLAB = { sub: 'MITU01h3', stain: 'NN', sample: '4', session: NN[0].session, mode: 'slab' };
/** a page where `answer(zarr id, path in it)` gives the status of a metadata file (undefined: as in the archive), and `listing(zarr id, how often it was asked for)` what a listing gets: 'break' (the connection), 'hang' (no answer), { status, body }, or { wait } (ms, then as in the archive); `limits`: time limits of the page (Zarr) in place of its own; `worker` false: a browser without a service worker */
async function open(url, answer, listing = () => undefined, limits = {}, worker = true) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } }), page = await ctx.newPage(), asked = page.asked = new Map(), waits = page.waits = new Set(); page.most = 0;   // most: listings at the same time
  page.on('request', (r) => { if (r.url().includes('list-type')) { waits.add(r); page.most = Math.max(page.most, waits.size); } }); for (const e of ['requestfinished', 'requestfailed']) page.on(e, (r) => waits.delete(r));
  if (!worker) await ctx.addInitScript(() => { delete Navigator.prototype.serviceWorker; });
  await ctx.addInitScript(() => { delete AbortSignal.any; });                       // as in a browser from before 2024: the slabs must open there too
  await ctx.route(/dandiarchive\.s3\.amazonaws\.com\/zarr\//, (r) => {
    const [, id, file] = r.request().url().match(/zarr\/([0-9a-f-]{36})\/(.*)$/), status = answer(id, file);
    return status ? r.fulfill({ status, headers: { 'access-control-allow-origin': '*' }, body: '<?xml version="1.0"?><Error/>' }) : r.continue();
  });
  await ctx.route(/dandiarchive\.s3\.amazonaws\.com\/\?/, async (r) => {           // a listing: as in the archive, without the chunks the test says are missing
    const [, zarr] = new URL(r.request().url()).searchParams.get('prefix').split('/'), n = (asked.get(zarr) || 0) + 1; asked.set(zarr, n);
    const how = listing(zarr, n); if (how === 'hang') return; if (how === 'break') return r.abort('connectionreset');
    if (how && how.wait) await new Promise((w) => setTimeout(w, how.wait)); else if (how) return r.fulfill({ headers: { 'access-control-allow-origin': '*' }, ...how });
    const lost = (e) => { if (!page.isClosed() && !/closed|disposed/.test(e.message)) console.log(`a listing of the archive broke off: ${e.message.split('\n')[0]}`); r.abort('connectionreset').catch(() => {}); return null; };   // passed on: left open, it would hold back the note without a word (#395)
    let q = null; for (let i = 0; i < 6; i++) { q = await r.fetch().catch(lost); if (!q || q.ok()) break; await new Promise((w) => setTimeout(w, 1000 * 2 ** i)); }
    if (!q) return;
    if (!q.ok()) { console.log(`the archive answers a listing with ${q.status()}`); return r.fulfill({ response: q }).catch(() => {}); }   // passed on: no keys in an error does not mean no data
    const text = await q.text().catch(lost); if (text === null) return;
    const keys = [...text.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]).filter((k) => { const [, id, file] = k.match(/^zarr\/([0-9a-f-]{36})\/(.*)$/); return !answer(id, file); });
    return r.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/xml', body: `<ListBucketResult><KeyCount>${keys.length}</KeyCount><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}</ListBucketResult>` }).catch(() => {});
  });
  await page.goto(url); await page.waitForFunction(() => !!window.__shell, null, { timeout: 60000 });   // the slab opens once the modes code is there: after this
  await page.evaluate(async (v) => { Object.assign((await import('./zarr.js')).Zarr, v); }, limits);
  await page.waitForFunction(() => !!window.__modes, null, { timeout: 60000 });
  return page;
}
const viewer = (p) => p.waitForFunction(() => { const h = window.__shell.hook(); return !!(h && h.ready && h.core && h.core.layerSourceUrls().length); }, null, { timeout: 90000 }).then(() => true, () => false);
const record = (p) => p.evaluate(() => { const e = document.getElementById('missnote'); window.__said = []; new MutationObserver(() => { if (e.textContent || window.__said.length) window.__said.push(e.textContent); }).observe(e, { childList: true }); });   // every note from now on
const missnote = async (p, re) => { await p.waitForFunction((s) => new RegExp(s).test(document.getElementById('missnote').textContent), re, { timeout: 60000 }).catch(() => {}); return p.textContent('#missnote'); };
const layerIds = (p) => p.evaluate(() => window.__shell.hook().core.layerSourceUrls().map((u) => u.split('/slab/')[1]));
check('the slab of this test has strips to leave out', NN.length >= 3, `${NN.length} strips`);

const gone = NN[0], half = NN[NN.length - 1];                                    // no metadata at all; one coarse level missing
let p = await open(link(SLAB), (id, f) => ((id === gone.zarr && f === '.zattrs') || (id === half.zarr && f === '4/.zarray') ? 404 : undefined));
let up = await viewer(p), t = await missnote(p, 'does not hold');
const ids = up ? await layerIds(p) : [];
check('two strips are not complete in the archive: the others are shown', up && ids.length === 1 && ids[0].split('+').length === NN.length - 2 && !ids[0].includes(gone.zarr) && !ids[0].includes(half.zarr), String(ids));
check('... and the page names them', new RegExp(`does not hold all of strips ${gone.chunk} and ${half.chunk} of this slab \\(NN\\) in the version this app uses`).test(t), t);
await p.screenshot({ path: path.join(SHOTS, 'missing_strips.png') });
// an older link can still name them
const url = await p.evaluate(() => window.__shell.shareUrl()), old = new URLSearchParams(new URL(url).hash.slice(1)).get('s'); await p.context().close();
p = await open(`${BASE}index.html#s=` + encodeURIComponent(old.replace(ids[0] || '-', `${gone.zarr}+${ids[0]}`)), (id, f) => (id === gone.zarr && f === '.zattrs' ? 404 : undefined));
up = await viewer(p);
const st = up ? await p.evaluate(async () => { const u = window.__shell.hook().core.layerSourceUrls()[0].replace('precomputed://', ''); return (await document.getElementById('ng').contentWindow.fetch(u + '/info')).status; }) : 0;
check('a link that names a missing strip opens too', st === 200, String(st)); await p.context().close();

p = await open(link(SLAB), (id, f) => (id === NN[1].zarr && !/\.z(attrs|array)$/.test(f) ? 404 : undefined)); up = await viewer(p); t = await missnote(p, 'no image data');
check('a strip with metadata but no image data keeps its place, and the page names it', up && (await layerIds(p))[0].includes(NN[1].zarr) && new RegExp(`no image data for strip ${NN[1].chunk} of this slab \\(NN\\)`).test(t), t); await p.context().close();

p = await open(link(SLAB), (id, f) => ((id === NN[1].zarr && /^4\/0\/0\/0\/0\//.test(f)) || (id === NN[2].zarr && /^[1-9]\/0\//.test(f)) ? 404 : undefined)); await viewer(p); t = await missnote(p, '^Strips');
check('strips with parts missing (a few pieces of one level, or all but the finest level): one sentence names them', t.trim() === `Strips ${NN[1].chunk} and ${NN[2].chunk} of this slab (NN) are incomplete in the archive: parts are missing, also at some zoom levels. Black areas there are missing data, not empty tissue.`, t); await p.context().close();

// one strip alone (#401): the same words for it, and nothing about its neighbors
const few = (id, f) => ((id === NN[1].zarr && /^4\/0\/0\/0\/0\//.test(f)) || (id === NN[2].zarr && !/\.z(attrs|array)$/.test(f)) ? 404 : undefined), part1 = 'This strip (NN) is incomplete in the archive: parts are missing, also at some zoom levels. Black areas there are missing data, not empty tissue.';
const alone = (i) => link({ ...SLAB, mode: 'strip', strip: NN[i].zarr });
p = await open(alone(1), few); await record(p); await viewer(p); t = await missnote(p, 'incomplete');
check('a strip that is open alone and has parts missing: the page says so', t.trim() === part1 && [...p.asked.keys()].join() === NN[1].zarr, `${t} | asked for ${p.asked.size}`);
await p.evaluate(() => { const e = document.getElementById('missnote'); for (let q = e; q; q = q.parentElement) if (q.tagName === 'DETAILS') q.open = true; }); await p.screenshot({ path: path.join(SHOTS, 'missing_alone.png') });
const strip = (i) => p.evaluate((id) => { const e = document.getElementById('strip'); e.value = id; e.dispatchEvent(new Event('change', { bubbles: true })); }, NN[i].zarr);
await strip(2); t = await missnote(p, 'no image data'); check('... one without any image data too', /^The archive has no image data for this strip \(NN\)/.test(t.trim()) && !/incomplete/.test(t), t);
await strip(0); await viewer(p); for (let i = 0; i < 300 && !p.asked.get(NN[0].zarr); i++) await p.waitForTimeout(100); await p.waitForTimeout(3000); t = await p.textContent('#missnote'); check('... and nothing about a whole one', p.asked.get(NN[0].zarr) === 1 && t === '' && await p.isHidden('#missnote'), t); await p.context().close();
p = await open(alone(1), few, () => 'hang', { newsLimit: 8000 }); await viewer(p); t = await missnote(p, 'has not said'); check('... an archive that does not answer: the page says that it does not know', t.trim() === 'The archive has not said whether this strip (NN) is complete.', t); await p.context().close();
// without a service worker Neuroglancer reads the strips of the slab itself
p = await open(link(SLAB), few, undefined, {}, false); up = await viewer(p); t = await missnote(p, 'incomplete');
check('a whole slab in a browser without a service worker: the page names its strips', up && !(await p.evaluate(() => 'serviceWorker' in navigator)) && t.trim() === `The archive has no image data for strip ${NN[2].chunk} of this slab (NN): the place stays black where no other strip covers it. ${part1.replace('This strip (NN)', `Strip ${NN[1].chunk} of this slab (NN)`)}`, t); await p.context().close();

// a slab opens on a plane inside the tissue: the middle of this one's grid is outside it
p = await open(link({ sub: 'MITU01', stain: 'YO', sample: '128', mode: 'slab' }), () => undefined); await viewer(p);
await p.waitForFunction(() => /This plane is/.test(document.getElementById('slabdepth').textContent), null, { timeout: 60000 }).catch(() => {}); t = await p.textContent('#slabdepth');
check('a slab opens on a plane inside the tissue', /from the middle of the slab here/.test(t) && !/outside/.test(t), t); await p.screenshot({ path: path.join(SHOTS, 'opens_inside.png') }); await p.context().close();
// ... and all stains of an acquisition on the same one: the best planes of these two, each alone, are 2 mm apart
const planes = []; for (const stain of ['YO', 'NN']) { p = await open(link({ sub: 'MITU01h3', stain, sample: '12', session: '20220219h16m37s36', mode: 'slab' }), () => undefined); await viewer(p); planes.push(await p.evaluate(() => { const h = window.__shell.hook(), c = window.__shell.current; return h.core.position()[h.core.dimensionNames().indexOf('z')] * c.sp[0] + c.off[0]; })); await p.context().close(); }
check('two stains of an acquisition open on the same plane', Math.abs(planes[0] - planes[1]) < 5, planes.map((v) => v.toFixed(0)).join(' and ') + ' um');

// Explore opens the other stains as hidden layers: each at its own place, also when its outermost strip is missing
const LEC = assets.filter((q) => q.sub === 'MITU01h3' && q.sample === '4' && q.stain === 'LEC' && q.session === SLAB.session).map((q) => q.zarr);
p = await open(link(SLAB), () => undefined); await viewer(p);
const place = await p.evaluate(async (ids) => { const { Slab } = await import('./zarr.js'), z = new Slab(ids); await z.init(); const y = z.members.map((m) => m.levels[0].tr[1]), k = y.indexOf(Math.min(...y)); return { first: z.ids[k] }; }, NN.map((q) => q.zarr)); await p.context().close();
p = await open(link({ ...SLAB, stain: 'LEC' }), (id, f) => (id === place.first && f === '.zattrs' ? 404 : undefined)); await viewer(p);
const hid = await p.evaluate(async ([lec, nn, gone_, ses]) => {
  const c = await window.__shell.openSample({ sub: 'MITU01h3', sample: '4', stain: 'LEC', session: ses, channels: ['NN'] }), { Slab } = await import('./zarr.js');
  const layer = () => { const h = window.__shell.hook(); return h && h.ready && h.core && h.core.layers().find((l) => /^NN /.test(l.name)); };
  for (let i = 0; i < 300 && !layer(); i++) await new Promise((q) => setTimeout(q, 200));
  if (!layer()) return { none: true, c: c && c.channels, layers: window.__shell.hook() && window.__shell.hook().core.layers().map((l) => l.name), um: 0, want: [], got: [], log: document.getElementById('bn-log').textContent.slice(-600), at: document.getElementById('sample').value };
  const a = new Slab(lec), b = new Slab(nn.filter((i) => i !== gone_)); await a.init(); await b.init(); const L = a.levels[0], M = b.levels[0], s = layer().source;
  return { layer: c && c.channels.map((q) => q.stain), want: [2, 1, 0].map((k) => (M.origin[k] - L.origin[k]) / L.sp[k]), got: s.transform ? s.transform.matrix.map((m) => m[3]) : [0, 0, 0], um: (M.origin[1] - L.origin[1]) };
}, [LEC, NN.map((q) => q.zarr), place.first, SLAB.session]);
check('a hidden stain without its outermost strip is at its own place on the main stain', Math.abs(hid.um) > 1000 && hid.want.every((v, i) => Math.abs(v - hid.got[i]) < 0.01), JSON.stringify(hid)); await p.context().close();

// the pickers: from a slab that opens to one of which the archive holds nothing
p = await open(link(SLAB), (id) => (NN.some((a) => a.zarr === id) ? undefined : 404)); up = await viewer(p);
const pick = (v) => p.evaluate((v_) => { for (const [id, x] of Object.entries(v_)) { const e = document.getElementById(id); if (e.value !== x) { e.value = x; e.dispatchEvent(new Event('change', { bubbles: true })); } } }, v);
await pick({ stain: 'YO' });
await p.waitForFunction(() => !document.getElementById('openfail').hidden, null, { timeout: 60000 }).catch(() => {});
t = await p.textContent('#openfail');
const left = await p.evaluate(() => ({ hook: !!window.__shell.hook(), current: window.__shell.current }));
check('no strip can be shown: the page says so, and the slab from before is gone', up && /cannot be shown: the archive has no strip of this slab that can be placed/.test(t) && !left.hook && !left.current, `${t} ${JSON.stringify(left)}`);
await p.screenshot({ path: path.join(SHOTS, 'missing_all.png') });
await pick({ stain: 'NN', sample: '4', session: SLAB.session });
check('... and the next slab opens again', await viewer(p) && await p.isHidden('#openfail')); await p.context().close();

// a listing that fails or hangs, beside an incomplete strip: the note must not leave out a strip, or stay away, without a word (#395)
const holes = (id, f) => ((id === NN[1].zarr || id === NN[2].zarr) && /^4\/0\/0\/0\/0\//.test(f) ? 404 : undefined);
const cut = (k) => `${k.length > 1 ? 'Strips' : 'Strip'} ${k.map((i) => NN[i].chunk).join(' and ')} of this slab (NN) ${k.length > 1 ? 'are' : 'is'} incomplete in the archive: parts are missing, also at some zoom levels. Black areas there are missing data, not empty tissue.`;
p = await open(link(SLAB), holes, (id, n) => (id === NN[2].zarr && n === 1 ? 'break' : undefined)); await viewer(p); t = await missnote(p, '^Strips');
check('a listing that fails once is asked for again: both incomplete strips are named', t.trim() === cut([1, 2]), t); await p.context().close();

const open_ = (k) => `The archive has not said whether strip${k.length > 1 ? 's' : ''} ${k.map((i) => NN[i].chunk).join(', ').replace(/, (\d+)$/, ' and $1')} of this slab (NN) ${k.length > 1 ? 'are' : 'is'} complete.`;
const SOON = { newsLimit: 8000 };                                                // the note names strips without an answer after 8 s, not 20 s: a shorter test
let down = true; p = await open(link(SLAB), holes, (id) => (id === NN[2].zarr && down ? { status: 503 } : undefined), SOON);
await record(p);
await viewer(p); t = await missnote(p, 'has not said'); let n = p.asked.get(NN[2].zarr);
check('an archive that is busy: the page names the incomplete strip, and the one without an answer', t.trim() === `${cut([1])} ${open_([2])}`, t); check('... which it asked for 3 times at most until then', n <= 3, String(n));
await p.screenshot({ path: path.join(SHOTS, 'missing_no_answer.png') }); down = false; t = await missnote(p, '^Strips'); const said = await p.evaluate(() => window.__said);
check('... and when the archive answers again, the note says what is missing', t.trim() === cut([1, 2]), t); check('... the note changed three times at most', said.length <= 3, JSON.stringify(said)); await p.context().close();

p = await open(link(SLAB), holes, (id) => (id === NN[1].zarr ? undefined : 'hang')); await viewer(p); t = await missnote(p, 'incomplete');
check('listings that hang do not hold back what is known', t.trim() === cut([1]), t); t = await missnote(p, 'has not said');
check('... after its own limit (20 s) the page names the strips without an answer', t.trim() === `${cut([1])} ${open_([0, 2, 3])}`, t); check('... and only two listings take a connection from the image', p.most === 2, String(p.most));
const ends = (q, re) => q.waitForEvent('requestfailed', { predicate: (r) => re.test(r.url()), timeout: 20000 }).then(() => true, () => false); let stopped = ends(p, /list-type/);
await pick({ stain: 'YO' }); check('... they stop when another slab is opened', await stopped); await p.context().close();

p = await open(link(SLAB), holes, (id) => (id === NN[0].zarr ? { status: 503 } : id === NN[2].zarr ? { status: 404 } : id === NN[3].zarr ? { status: 200, contentType: 'text/html', body: '<!doctype html><title>Sign in</title>' } : undefined), SOON); await viewer(p); t = await missnote(p, 'has not said');
check('answers that do not tell (404, a web page): the page names these strips too', t.trim() === `${cut([1])} ${open_([2, 3])}`, t);
await p.waitForTimeout(17000); n = [0, 2, 3].map((i) => p.asked.get(NN[i].zarr)); check('... it does not ask for them again, and waits longer each time for one that is busy (0, 5 and 15 s)', n.join() === '3,1,1', String(n)); await p.context().close();

// whole strips behind a slow connection, with the page's own limit: of six, two answer at once, two 12 s later and two another 12 s later. There is news in time, so none is named
const LONG = { sub: 'MITU01', stain: 'NN', sample: '10', session: '20211012h17m50s50' }, six = assets.filter((a) => Object.entries(LONG).every(([k, v]) => a[k] === v)), turn = [];
p = await open(link({ ...LONG, mode: 'slab' }), () => undefined, (id) => { if (!turn.includes(id)) turn.push(id); return turn.indexOf(id) < 2 ? undefined : { wait: 12000 }; }); await record(p); await viewer(p); const t0 = Date.now();
for (let i = 0; i < 600 && (p.asked.size < six.length || p.waits.size); i++) await p.waitForTimeout(100); const took = Math.round((Date.now() - t0) / 1000); await p.waitForTimeout(1500); t = await p.evaluate(() => window.__said.join(' '));
check('whole strips that answer slowly: the page says nothing about them at any time', six.length === 6 && p.asked.size === 6 && !p.waits.size && took > 20 && t === '', `${p.asked.size} listings in ${took} s ${t}`); await p.context().close();
// the strips are asked for anew when even illumination is switched: the time counts from there, and from each answer after it
p = await open(link(SLAB), () => undefined, (id, n) => (id === NN[0].zarr || id === NN[1].zarr ? undefined : n < 3 ? 'hang' : { wait: id === NN[2].zarr ? 4000 : 10000 }), SOON); await record(p); await viewer(p);
const askedFor = async (n) => { for (let i = 0; i < 300 && !(p.asked.get(NN[2].zarr) >= n && p.asked.get(NN[3].zarr) >= n); i++) await p.waitForTimeout(100); return Date.now(); };
const at = [await askedFor(1)]; for (const n of [2, 3]) { await p.waitForTimeout(4500); await p.click('#even'); at.push(await askedFor(n)); }
for (let i = 0; i < 300 && p.waits.size; i++) await p.waitForTimeout(100); await p.waitForTimeout(1500); t = await p.evaluate(() => window.__said.join(' '));
check('... nor when they are asked for anew', [2, 3].every((i) => p.asked.get(NN[i].zarr) === 3) && !p.waits.size && t === '', `${at.slice(1).map((v, i) => ((v - at[i]) / 1000).toFixed(1)).join(' and ')} s apart ${t}`); await p.context().close();
// two strips hang, and the others get their turn when the time limit ends (here 9.5 s, not 60 s): the two stay named meanwhile
p = await open(link(SLAB), () => undefined, (id) => (id === NN[0].zarr || id === NN[1].zarr ? 'hang' : undefined), { ...SOON, quietLimit: 9500 }); await record(p);
await viewer(p); t = await missnote(p, 'whether strips \\d+ and \\d+ of'); await p.waitForTimeout(3000); const kept = await p.evaluate(() => window.__said);
check('a strip that the note names stays named until its own answer, also when others answer', kept.length > 1 && kept[0].trim() === open_([0, 1, 2, 3]) && kept.at(-1).trim() === open_([0, 1]) && kept.every((v) => new RegExp(`strips ${NN[0].chunk}(,| and) ${NN[1].chunk}\\b`).test(v)), JSON.stringify(kept)); await p.context().close();

// the metadata of a second stain, read for its note when it is shown, stop with the slab too
p = await open(link(SLAB), () => undefined); await viewer(p); await p.evaluate((o) => window.__shell.openSample({ ...o, channels: ['LEC'] }), SLAB);
await p.waitForFunction(() => { const h = window.__shell.hook(); return h && h.ready && h.core.layers().some((l) => l.name.startsWith('LEC ')); }, null, { timeout: 90000 }); await p.waitForTimeout(2000);
await p.context().route((u) => u.pathname.endsWith(`${LEC[0]}/.zattrs`), (r) => (r.request().frame() === p.mainFrame() ? undefined : r.fallback()));
const asks = p.waitForRequest((r) => r.url().endsWith(`${LEC[0]}/.zattrs`) && r.frame() === p.mainFrame(), { timeout: 20000 }).then(() => true, () => false);
await p.evaluate(() => window.__shell.hook().core.setLayers((c) => c.map((l) => (l.name.startsWith('LEC ') ? { ...l, visible: true } : l)))); const began = await asks; stopped = ends(p, /\.zattrs$/);
await pick({ stain: 'YO' }); check('the metadata read for the note stop with the slab', began && await stopped, String(began)); await p.context().close();

p = await open(link(SLAB), (id, f) => (id === gone.zarr && f === '.zattrs' ? 500 : undefined));
await p.waitForFunction(() => !document.getElementById('openfail').hidden, null, { timeout: 60000 }).catch(() => {}); t = await p.textContent('#openfail');
check('a server error is not a missing strip: the slab does not open with a gap', /HTTP 500/.test(t) && await p.isHidden('#missnote'), t); await p.context().close();
// stains whose stated positions disagree: the page says by how much, only while both are shown
const both = async (o, main, other) => { const p_ = await open(link({ ...o, stain: main, mode: 'slab' }), () => undefined); await viewer(p_);
  await p_.evaluate(([o_, m, s]) => window.__shell.openSample({ ...o_, stain: m, channels: [s] }), [o, main, other]); await p_.waitForFunction((s) => { const h = window.__shell.hook(); return h && h.ready && h.core.layers().some((l) => l.name.startsWith(s + ' ')); }, other, { timeout: 90000 }); await p_.waitForTimeout(2000);
  const t0 = await p_.textContent('#placenote'); await p_.evaluate((s) => window.__shell.hook().core.setLayers((c) => c.map((l) => (l.name.startsWith(s + ' ') ? { ...l, visible: true } : l))), other);
  await p_.waitForFunction(() => document.getElementById('placenote').textContent, null, { timeout: 15000 }).catch(() => {}); const t1 = await p_.textContent('#placenote'); await p_.context().close(); return [t0, t1]; };
const far = await both({ sub: 'MITU01', sample: '25', session: '20220315h17m32s36' }, 'YO', 'NN');
check('two stains that the archive places apart: a note with the size, once both are shown', far[0] === '' && far[1] === 'The archive states different positions for these stains; they may not line up: most strips of NN are up to 3.8 mm from YO along y.', JSON.stringify(far));
const near = await both({ sub: 'MITU01h3', sample: '4', session: SLAB.session }, 'LEC', 'NN'); check('two stains at the same stated place: no note', near.join('') === '', JSON.stringify(near));
// a strip whose file says 1 um, where all the others agree on another size: the slab has theirs, and the page says so
const bar = (q) => q.evaluate(async () => { const h = window.__shell.hook(), u = h.core.layerSourceUrls()[0].replace('precomputed://', ''), i = await (await document.getElementById('ng').contentWindow.fetch(u + '/info')).json(), d = h.core.state().dimensions; return { even: h.core.layerSourceUrls()[0].endsWith('~j'), nm: i.scales[0].resolution.map((v) => +v.toFixed(1)), um: ['x', 'y', 'z'].map((k) => +(d[k][0] * 1e6).toFixed(3)), high: Math.round(i.scales[0].size[1] * i.scales[0].resolution[1] / 1e6) }; });
const right = (b) => b.nm.join() === '2563.3,3625,2563.3' && b.um.join() === '2.563,3.625,2.563' && b.high > 50;
p = await open(link({ sub: 'MITU01', stain: 'LEC', sample: '110', mode: 'slab' }), () => undefined); await viewer(p); t = await missnote(p, 'voxel size'); const b1 = await bar(p);
check('the page says that the size of strip 1 was replaced, and by what', /^The file of strip 1 of this slab \(LEC\) states a voxel size of 1 x 1 x 1 µm\. All other strips state 2\.563 x 3\.625 x 2\.563 µm, so the page uses that for it too\.$/.test(t.trim()), t);
await p.waitForTimeout(6000); await p.screenshot({ path: path.join(SHOTS, 'strip1_size.png') }); await p.click('#even'); await p.waitForTimeout(3000); const b2 = await bar(p);
check('the slab has that size, with even illumination on and off', right(b1) && right(b2) && b1.even !== b2.even, JSON.stringify([b1, b2])); await p.context().close();
const S110 = assets.filter((q) => q.sub === 'MITU01' && q.sample === '110' && q.stain === 'LEC').sort((x, y) => x.chunk - y.chunk);
p = await open(link({ sub: 'MITU01', stain: 'LEC', sample: '110', mode: 'strip', strip: S110[0].zarr }), () => undefined); await viewer(p); t = await missnote(p, 'voxel size'); check('that strip alone: the page says that its scale bar is wrong', /Sizes and the scale bar are wrong here/.test(t), t); await p.context().close();
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill();
console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);

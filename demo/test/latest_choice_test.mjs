// The slab on screen is always the one the page names (issue #247): choices that overtake each other, answers that come late, in
// reverse or never, failures of a slab that was replaced, a sample opened from Explore, a project file loaded while another slab
// is chosen, and links whose names do not fit their image. The archive's answers are delayed here. And a stain that was hidden comes once
// it is wanted, however busy the archive is (issue #371). Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8441), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const BASE = `http://127.0.0.1:${PORT}/`, assets = JSON.parse(fs.readFileSync(path.join(process.env.SITE, 'assets.json'), 'utf8')), byId = new Map(assets.map((a) => [a.zarr, a]));
const SUB = 'MITU01h3', SES = '20211209h18m42s25', AT = (stain) => ({ sub: SUB, stain, sample: '4', session: SES });
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const link = (ui, ng) => `${BASE}index.html#s=` + encodeURIComponent(JSON.stringify({ v: 1, ui, ...(ng ? { ng } : {}) }));
/** a page; `rules[stain]` = { wait: ms before each metadata answer of sample 4 (Infinity: never), status } */
async function open(url, rules = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } }), p = await ctx.newPage(); p.rules = rules;
  p.on('dialog', (d) => d.accept());
  await ctx.route(/dandiarchive\.s3\.amazonaws\.com\/zarr\/.*\/\.z(attrs|array)$/, async (r) => {
    const a = byId.get(r.request().url().match(/zarr\/([0-9a-f-]{36})/)[1]), q = a && a.sub === SUB && a.sample === '4' && a.session === SES && p.rules[a.stain];
    if (q && q.wait === Infinity) return;                                       // never answered
    if (q && q.wait) await sleep(q.wait);
    await (q && q.status ? r.fulfill({ status: q.status, headers: { 'access-control-allow-origin': '*' }, body: '<Error/>' }) : r.continue()).catch(() => {});
  });
  await p.goto(url); await p.waitForFunction(() => !!window.__shell && !!document.body.dataset.hwMode, null, { timeout: 60000 }); return p;
}
const shown = (p, stain) => p.waitForFunction((s) => { const c = window.__shell.current, h = window.__shell.hook(); return !!(c && (!s || c.at.stain === s) && h && h.ready && h.core && h.core.layerSourceUrls().length); }, stain, { timeout: 90000 }).then(() => true, () => false);
const pick = (p, v) => p.evaluate((v_) => { for (const [id, x] of Object.entries(v_)) { const e = document.getElementById(id); e.value = x; e.dispatchEvent(new Event('change', { bubbles: true })); } }, v);
/** every name the page gives, and the slab its image layer reads */
const names = (p) => p.evaluate(() => {
  const h = window.__shell.hook(), v = (i) => document.getElementById(i).value, c = window.__shell.current, t = (i) => { const e = document.getElementById(i); return e && !e.hidden ? e.textContent : ''; };
  let share = null; try { const s = JSON.parse(new URLSearchParams(new URL(window.__shell.shareUrl()).hash.slice(1)).get('s')).ui; share = [s.sub, s.stain, s.sample, s.session].join('/'); } catch (e) { share = 'none: ' + e.message; }
  return { pick: [v('sub'), v('stain'), v('sample'), v('session')].join('/'), current: c && [c.at.sub, c.at.stain, c.at.sample, c.at.session].join('/'), share, line: document.getElementById('hw-dataline').title,
    id: h && h.core ? ((h.core.layerSourceUrls().find((u) => /\/slab\//.test(u)) || '').split('/slab/')[1] || '').slice(0, 36) : null, wait: t('openwait'), fail: t('openfail'), notes: t('missnote') + t('evennote') + t('slabdepth') };
});
const is = (n, at) => { const k = [at.sub, at.stain, at.sample, at.session].join('/'), a = byId.get(n.id); return !!a && [a.sub, a.stain, a.sample, a.session].join('/') === k && n.pick === k && n.current === k && n.share === k && n.line.startsWith(`${at.sub} · ${at.stain} · sample ${at.sample}`) && !n.wait && !n.fail; };
const settled = async (p, stain, extra) => { const ok = await shown(p, stain); await sleep(extra); const n = await names(p); return { ok: ok && is(n, AT(stain)), n: JSON.stringify(n).slice(0, 420) }; };

let p = await open(link({ ...AT('NN'), mode: 'slab' })); await shown(p, 'NN'); let r = await settled(p, 'NN', 2500);
check('one slab: pickers, current, link, top line and image layer name the same one', r.ok, r.n);
p.rules = { YO: { wait: 1500 } };
await pick(p, { stain: 'YO' }); let n = await names(p);
check('at the moment of the choice the slab before is gone: no viewer, no link, no notes, and the page says what is opening', !n.id && !n.current && /^none/.test(n.share) && n.wait === 'Opening MITU01h3 YO sample 4…'.replace('sample 4', `sample ${n.pick.split('/')[2]}`) && !n.notes, JSON.stringify(n));
await pick(p, { sample: '4', session: SES });
await pick(p, { stain: 'LEC' }); await pick(p, { sample: '4' });
r = await settled(p, 'LEC', 7000); check('a slow slab that was replaced never comes back', r.ok, r.n);
p.rules = { YO: { wait: 1500, status: 404 } };
await pick(p, { stain: 'YO' }); await pick(p, { sample: '4', session: SES }); await sleep(600); await pick(p, { stain: 'NN' }); await pick(p, { sample: '4' });
r = await settled(p, 'NN', 6000); check('the late failure of a slab that was replaced changes nothing', r.ok, r.n);
p.rules = { YO: { wait: 2500 }, LEC: { wait: 700 } };
await pick(p, { stain: 'YO' }); await pick(p, { sample: '4', session: SES }); await sleep(500); await pick(p, { stain: 'LEC' }); await pick(p, { sample: '4' });
r = await settled(p, 'LEC', 8000); check('answers in reverse order: the latest choice stays', r.ok, r.n);
p.rules = {}; for (const s of ['YO', 'NN', 'LEC', 'YO', 'NN']) { await pick(p, { stain: s }); await sleep(120); } await pick(p, { sample: '4' });
r = await settled(p, 'NN', 4000); check('five quick choices: the last one', r.ok, r.n);
p.rules = { YO: { wait: Infinity } }; await pick(p, { stain: 'YO' }); await pick(p, { sample: '4', session: SES }); await sleep(8000); n = await names(p);
check('a slab that never answers: nothing is shown under its name', !n.id && !n.current && /^Opening MITU01h3 YO sample 4/.test(n.wait) && !n.fail, JSON.stringify(n)); await p.screenshot({ path: path.join(SHOTS, 'opening.png') });
p.rules = { YO: { status: 404 } }; await pick(p, { stain: 'NN' }); await pick(p, { sample: '4' }); await shown(p, 'NN'); await pick(p, { stain: 'YO' }); await pick(p, { sample: '4', session: SES });
await p.waitForFunction(() => !document.getElementById('openfail').hidden, null, { timeout: 30000 }).catch(() => {}); await sleep(1500); n = await names(p);
const rows = await p.evaluate(() => document.querySelectorAll('#ch-rows > *').length);
check('a failure leaves no channels, notes or plane line of the slab before', /YO sample 4 cannot be shown/.test(n.fail) && !n.notes && !n.wait && rows === 0, `${rows} rows ${JSON.stringify(n)}`);

// Explore: two samples chosen one after the other, the first one slower
p.rules = { YO: { wait: 2500 } };
const two = await p.evaluate(async (ses) => { const o = (stain) => window.__shell.openSample({ sub: 'MITU01h3', sample: '4', stain, session: ses, channels: [] }), a = o('YO'); await new Promise((q) => setTimeout(q, 300)); const b = o('LEC'); return (await Promise.all([a, b])).map((c) => c && c.at.stain); }, SES);
r = await settled(p, 'LEC', 5000); check('openSample: the replaced one resolves to nothing, the latest to its slab', JSON.stringify(two) === '[null,"LEC"]' && r.ok, JSON.stringify(two) + r.n);
const bad = await p.evaluate(() => window.__shell.openSample({ sub: 'MITU01h3', sample: 'none', stain: 'YO' }).then(() => 'opened', (e) => e.message)); n = await names(p);
check('a sample that does not exist changes neither the pickers nor the view', /no YO slab/.test(bad) && is(n, AT('LEC')), `${bad} ${JSON.stringify(n)}`);

// a project file: its slab is replaced while it loads, so its labels must not go to the other one
p.rules = {}; const file = await p.evaluate(async () => { await window.__project.save(); return window.__project.last.ok; });
const bytes = await p.evaluate(async () => { const c = URL.createObjectURL; let got = null; URL.createObjectURL = (b) => { got = b; return c(b); }; await window.__project.save(); URL.createObjectURL = c; return [...new Uint8Array(await got.arrayBuffer())]; });
p.rules = { LEC: { wait: 2000 } };
const load = p.evaluate((b) => window.__project.load(new File([new Uint8Array(b)], 'x.allineate.zip')).then(() => window.__project.last), bytes); await sleep(900); await pick(p, { stain: 'NN' }); await pick(p, { sample: '4' });
const said = await load; r = await settled(p, 'NN', 5000); check('a project whose slab is replaced while it loads says that its labels were not loaded', file && said && !said.ok && /another slab was chosen/.test(said.msg) && r.ok, JSON.stringify(said) + r.n);
// a link that names one slab and holds another (made while two slabs were being opened, before this fix)
const good = await p.evaluate(() => JSON.parse(new URLSearchParams(new URL(window.__shell.shareUrl()).hash.slice(1)).get('s'))); await p.context().close();
p = await open(link({ ...good.ui, sub: 'MITU01', stain: 'YO', sample: '90', session: '' }, good.ng)); r = await settled(p, 'NN', 4000); n = await names(p);
check('a link whose names do not fit its image: the image is shown under its own name, and the page says so', r.ok && /names MITU01 YO sample 90, but its image is MITU01h3 NN sample 4/.test(await p.textContent('#imagenote')), r.n); await p.context().close();
// one strip: which one it is belongs to its name
p = await open(link({ ...AT('NN'), mode: 'strip' })); await shown(p, 'NN'); const one = await p.evaluate(() => { const s = JSON.parse(new URLSearchParams(new URL(window.__shell.shareUrl()).hash.slice(1)).get('s')); return { ...s, others: [...document.getElementById('strip').options].map((o) => o.value).filter((v) => v !== s.ui.strip) }; });
// A hidden stain (issue #371): the files that describe it are read with low priority. Here such a read never gets a connection, as when the
// archive has other reads to answer: it waits until the page gives it up. `p.blocks`: the strips whose blocks were asked for
async function busy(url) {
  const q = await browser.newPage({ viewport: { width: 1200, height: 800 } }); q.blocks = new Set();
  q.on('request', (r_) => { const m = /\/zarr\/([0-9a-f-]{36})\/\d+\/0\/0\//.exec(r_.url()); if (m) q.blocks.add(m[1]); });
  await q.addInitScript(() => {
    const real = window.fetch, held = (window.__held = new Set());
    window.fetch = (u, o) => (o?.priority !== 'low' ? real(u, o) : new Promise((_, no) => {
      const id = /zarr\/([0-9a-f-]{36})\//.exec(String(u))?.[1]; held.add(id); o.signal?.addEventListener('abort', () => { held.delete(id); no(o.signal.reason); }, { once: true });
    }));
  });
  await q.goto(BASE + url); return q;
}
/** the image layers: name, on screen, strips, and whether files of theirs still wait */
const stains = (q) => q.evaluate(() => { const held = document.getElementById('ng').contentWindow.__held; return window.__shell.hook().core.layers().filter((l) => l.type === 'image').map((l) => { const ids = /\/slab\/([0-9a-f+-]+)/.exec(JSON.stringify(l.source))[1].split('+'); return { name: l.name, shown: l.visible !== false, waits: ids.some((i) => held.has(i)), ids }; }); }).catch(() => []);
const until = async (f, ms = 60000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await f()) return true; return false; };
const comes = (q, s) => until(() => s.ids.some((i) => q.blocks.has(i))), brief = (l) => JSON.stringify(l.map((s) => [s.name, s.shown ? 'shown' : 'hidden', s.waits ? 'waits' : '']));
{
  const q = await busy('index.html?review=example'), ready = () => q.waitForFunction(() => { const s = window.__modes.structures.state; return s.ready && !document.querySelector('#hw-set-right').disabled; }, null, { timeout: 90000 }).then(() => true, () => false);
  await q.waitForSelector('#hw-card-start', { timeout: 60000 }); await q.fill('#hw-set-name', 'Ann'); await q.click('#hw-card-start'); const first = await ready(); await until(async () => (await stains(q)).filter((s) => s.waits).length === 2);
  const l = await stains(q), [, next, other] = l; check('Review: the first stain comes, the hidden ones wait behind it', first && l.length === 3 && !l[0].waits && next.waits && other.waits && !next.shown, brief(l));
  const even = await q.evaluate((ids) => Promise.race([window.__shell.hook().even(ids).then((a) => typeof a.ok), new Promise((res) => setTimeout(() => res('no answer'), 60000))]), other.ids), m = await stains(q);
  check('a hidden stain that something else needs waits no longer; the other one does', even === 'boolean' && !m[2].shown && !m[2].waits && m[1].waits, `${even} ${brief(m)}`);
  const early = next.ids.some((i) => q.blocks.has(i)); await q.keyboard.press('f'); const came = await comes(q, next); check('F: the next stain asks for its blocks, and its picture comes', !early && came && await ready(), brief(await stains(q))); await q.close();
}
{
  const q = await busy('index.html?app=explore'); await q.waitForFunction(() => !!window.__shell && !!document.body.dataset.hwMode, null, { timeout: 60000 }); await q.evaluate(() => { void window.__shell.openSample({ sub: 'MITU01', sample: '105', stain: 'YO', channels: ['NN'] }); });
  await until(async () => (await stains(q))[1]?.waits); const press = () => q.locator('#ch-rows > .ch-row').nth(1).locator('.ch-mute').evaluate((b) => b.click()), l = await stains(q); check('Explore: a stain added to the slab is hidden, and waits', l.length === 2 && !l[1].shown && l[1].waits, brief(l));
  await press(); await until(async () => !(await stains(q))[1].waits, 5000); await press(); const m = await stains(q); await press();
  check('switched on, off and on again before its files are there: it asks for its blocks', !m[1].shown && !m[1].waits && await comes(q, l[1]), brief(m)); await q.close();
}
// the output of a Python run stays readable, but not as the output of the slab that comes next
await p.evaluate(() => { window.__shell.hook().runPython = async () => ({ ok: true, out: 'n = 5' }); document.getElementById('pyrun').click(); }); await sleep(300);
const out = () => p.evaluate(() => document.getElementById('pyout').textContent), before = await out(); await pick(p, { stain: 'LEC' }); const after = await out();
check('the output of a Python run is marked once its slab is gone', before === 'n = 5' && after === 'Output from MITU01h3 NN sample 4, in a view that is closed now:\nn = 5', JSON.stringify([before, after])); await p.context().close();
p = await open(link({ ...one.ui, strip: one.others[0] }, one.ng)); await shown(p, 'NN'); await sleep(2500); n = await names(p); const cur = await p.evaluate(() => ({ ids: window.__shell.current.ids, strip: document.getElementById('strip').value })), num = (z) => byId.get(z).chunk;
check('a one-strip link that names another strip: the strip of the image is shown, and the page says so', cur.ids.join() === one.ui.strip && cur.strip === one.ui.strip && (await p.textContent('#imagenote')).includes(`sample 4, strip ${num(one.others[0])}, but its image is MITU01h3 NN sample 4, strip ${num(one.ui.strip)} (`), JSON.stringify([cur, await p.textContent('#imagenote')])); await p.context().close();
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill();
console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);

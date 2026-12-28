// The slabs of one brain on its MRI (#267): the card and the list open the same four images, the MRI and one stain on; the page names the
// slab at the cross and where one clicks, opens it at the same point of the brain, and leads back to it. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { knownAssets } from './dandi_assets.mjs';
const PORT = +(process.env.PORT || 8474), SHOTS = process.env.SHOT_DIR || '.', SITE = process.env.SITE, HERE = path.dirname(fileURLToPath(import.meta.url)), URL0 = `http://127.0.0.1:${PORT}/index.html`;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), json = (f) => JSON.parse(fs.readFileSync(path.join(SITE, f), 'utf8'));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const card = json('collections/index.json').datasets.find((d) => d.features?.slabs), view = card.front.view, files = [...view.ui.image.files, ...view.ui.image.beside].map((f) => f.path);
const errors = []; const p = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage(); let lost = false; await knownAssets(p.context(), () => lost); p.on('pageerror', (e) => errors.push(e.message));
const start = async () => { await p.goto(URL0 + '?app=explore'); await p.waitForSelector(`#hw-start .f-card[data-dataset="${card.id}"]`, { timeout: 60000 }); };
const ready = (image) => p.waitForFunction((image) => { const c = window.__shell?.current, h = c && window.__shell.hook(); return c && !!c.image === image && h && h.ready; }, image, { timeout: 180000 }).then(() => true, (e) => (console.log('      ' + String(e.message).slice(0, 300)), false));
const now = () => p.evaluate(() => { const c = window.__shell.current, h = window.__shell.hook(), im = c.image; return { files: im ? [im.files[0], ...(im.beside || []).map((b) => b.file)].map((f) => f.dandi.path) : [], on: h.core.layers().filter((l) => l.visible !== false).map((l) => l.name), all: h.core.layers().length, at: h.core.position(), names: h.core.dimensionNames(), sample: c.at && c.at.sample, layout: h.core.state().layout }; });
const chip = () => p.textContent('#hw-stackchip'), said = (re) => p.waitForFunction((s) => new RegExp(s).test(document.getElementById('hw-stackchip')?.textContent || ''), re, { timeout: 30000 }).then(() => true, () => false);
const xyz = (s) => ['x', 'y', 'z'].map((n) => s.at[s.names.indexOf(n)]), far = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

await start();
check('the card says what it is, and that the slabs were placed by software', /0\.12 mm/.test(await p.textContent(`#hw-start .f-card[data-dataset="${card.id}"]`)));
await p.click(`#hw-start .f-card[data-dataset="${card.id}"] .f-button`); let up = await ready(true), s = await now();
check('the card opens the MRI and the stack in each stain', up && JSON.stringify(s.files) === JSON.stringify(files), s.files.join(' ')); check('the MRI and one stain are on, the others are there', s.on.length === 2 && s.all === files.length, `${s.on.join()} of ${s.all}`);
check('all lie in the space of the MRI', await p.waitForFunction(() => { const t = document.body.textContent; return /placed by the space/.test(t) && !/not aligned/.test(t); }, null, { timeout: 30000 }).then(() => true, () => false));
check('the bar names what is open', await p.waitForFunction((t) => [...document.querySelectorAll('button')].some((b) => b.textContent === t), `${card.id.slice(0, 6)}: ${card.name[0].toLowerCase()}${card.name.slice(1)}`, { timeout: 10000 }).then(() => true, () => false));
check('models and Python are off for them', await p.isDisabled('#run') || await p.evaluate(() => !document.querySelector('#model option:not([value=""])')));
const cards = () => p.evaluate((id) => [...document.querySelectorAll(`#hw-ex-list .hw-ex-card[data-set="${id}"]`)].length, card.id);
check('the list is that of the card, with one entry', await cards() === 1, `${await cards()}`); check('its title has the number of the dandiset', new RegExp(`DANDI ${card.id.slice(0, 6)}: ${card.name}$`).test(await p.evaluate(() => document.querySelector('#hw-explore h3, #hw-explore h2').textContent)));

check('the page names the slab at the cross', await said('^Slab \\w+ at the cross'), await chip()); const from = xyz(s), sample = /^Slab (\w+)/.exec(await chip())?.[1];
await p.screenshot({ path: path.join(SHOTS, 'slab-stack.png') });
await p.click('#hw-stackchip button'); up = await ready(false); await said('^Show in the stack'); s = await now(); check('its button opens that slab', up && s.sample === sample, `${sample}: ${s.sample}`);
check('not in the middle, but where the cross was', up && await p.evaluate(() => { const c = window.__shell.current, q = window.__shell.hook().core.position(); return Math.abs(q[0] - c.shape[2] / 2) > 5; }), String(xyz(s))); await p.screenshot({ path: path.join(SHOTS, 'slab-stack-slab.png') });
{ const [a, b] = await p.evaluate(() => ['#hw-stackchip button', '#hw-fit'].map((q) => document.querySelector(q)?.getBoundingClientRect().toJSON())); check('over a slab the way back stands beside Fit', a.width > 0 && (!b || a.right <= b.left || a.bottom <= b.top), JSON.stringify([a, b])); }
lost = true; await p.click('#hw-stackchip button'); check('when the archive does not answer, it says so and the slab stays', await p.waitForFunction(() => /could not be opened/.test(document.getElementById('told')?.textContent || ''), null, { timeout: 30000 }).then(() => true, () => false) && await p.evaluate(() => !window.__shell.current.image)); lost = false;
await p.click('#hw-stackchip button'); up = await ready(true); await said('^Slab'); s = await now(); check('and back is the same point of the brain', up && far(xyz(s), from) < 0.6, `${from} ${xyz(s)}`); check('with the same slab at it', /^Slab (\w+)/.exec(await chip())?.[1] === sample, await chip());

// a sample with two scans opens the one of the stack, and a slab without a known place says so
const go = (to) => p.waitForFunction(([x, y, z]) => { const c = window.__shell.hook().core; if (Math.abs(c.position()[0] - x) < 0.01) return true; c.moveTo({ x, y, z }); return false; }, to, { polling: 1000 }).then(() => true, () => false);
const back = async () => { await p.click('#hw-stackchip button'); const ok = await ready(true); await said('^Slab'); return ok; }, scan = () => p.evaluate(() => { const a = window.__shell.current.at; return `${a.sample} ${a.session} ${a.stain}`; });
await go([324.4, 979.8, 627.1]); check('it names a slab whose sample was imaged twice', await said('^Slab 73 at the cross\\.'), await chip());
await p.click('#hw-stackchip button'); up = await ready(false); await said('^Show in the stack'); check('and opens the scan that is in the stack, not the first one', up && await scan() === '73 20211119h19m23s36 NN', await scan());
await back(); s = await now(); check('and back is the same point again', far(xyz(s), [324.4, 979.8, 627.1]) < 0.6, String(xyz(s)));
await go([324, 1019.2, 599.3]); check('for a slab without a known place it says so before', await said('^Slab 67 at the cross\\. The same point is not known in this slab: it opens in the middle\\.'), await chip());
await p.click('#hw-stackchip button'); up = await ready(false); check('there it says so too, and has no button that does nothing', up && await said('^It is not known exactly where this slab lies') && await p.isVisible('#hw-stackchip') && !await p.isVisible('#hw-stackchip button'), `${await scan()} | ${await chip()}`);
await p.screenshot({ path: path.join(SHOTS, 'slab-stack-lost.png') }); await start(); await p.click(`#hw-start .f-card[data-dataset="${card.id}"] .f-button`); await ready(true); await said('^Slab');

await p.waitForFunction(() => { const c = window.__shell.hook().core; if (c.position()[0] === 5) return true; c.moveTo({ x: 5, y: 5, z: 5 }); return false; }, null, { polling: 1000 }).catch(() => {}); check('outside of the brain there is no slab to open', await said('^No slab at the cross') && !await p.isVisible('#hw-stackchip button'), await chip());
await p.evaluate(() => window.__modes.setMode('annotate')); await p.waitForTimeout(500); check('Annotate does not have it', !await p.isVisible('#hw-stackchip'));

await start(); await p.fill('#hw-ex-text', 'slabs on MRI').catch(() => p.fill('#hw-explore input[type=search], #hw-explore input', 'slabs on MRI')); await p.waitForFunction((id) => document.querySelector(`#hw-ex-list .hw-ex-card[data-set="${id}"]`), card.id, { timeout: 60000 }).catch(() => {});
await p.click(`#hw-ex-list .hw-ex-card[data-set="${card.id}"] .hw-ex-thumb`); up = await ready(true); s = await now(); check('the entry of the list opens the same view as the card', up && JSON.stringify(s.files) === JSON.stringify(files) && s.on.length === 2 && s.layout === view.ng.layout && far(xyz(s), view.ng.position) < 0.1, `${s.on.join()} ${s.layout} ${xyz(s)}`);
{ let asked = 0; await p.route('**/stack-slabs.json', (r) => { asked++; return r.fulfill({ status: 404, body: '' }); }); await start(); asked = 0; /* not the requests of the page before */ await p.click(`#hw-start .f-card[data-dataset="${card.id}"] .f-button`); await ready(true); await p.waitForTimeout(5000); check('the list of the slabs is asked for three times at most when it does not come', asked > 0 && asked <= 3, String(asked)); await p.unroute('**/stack-slabs.json'); }
check('no page errors', !errors.length, errors.join(' // ')); check('nothing was refused by the policy of the site', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);

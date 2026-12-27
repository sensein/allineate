// Python in the Run tab (issue #450): the code stands in a drawer beside the image, what it marks is proposed as outlines, and code of others never
// runs by itself. One made-up strip (zarr_stores.mjs); Python comes from the site itself. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
import { makeZarr, serveZarrs } from './zarr_stores.mjs';
const PORT = +(process.env.PORT || 8499), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), SITE = process.env.SITE;
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 600) : '')); };

// ---- a strip with a bright disk that has a dark hole, a bright square, and one that is small
const um = (name) => ({ name, type: 'space', unit: 'micrometer' }), ID = 'e4500000-0000-4000-8000-000000000450';
const bright = (y, x) => { const r = Math.hypot(y - 90, x - 80); return (r < 50 && r > 14) || (y >= 60 && y < 130 && x >= 170 && x < 230) || (y >= 160 && y < 168 && x >= 150 && x < 158); };
const store = makeZarr({ v: 2, codecName: 'blosc', dtype: 'uint16', axes: [{ name: 't', type: 'time', unit: 'second' }, { name: 'c', type: 'channel' }, um('z'), um('y'), um('x')], shape: [1, 1, 8, 192, 256], chunk: [1, 1, 8, 64, 64],
  scale: [1, 1, 5, 2, 2], levels: 3, value: ([, , , y, x]) => (bright(y, x) ? 2000 : 20) });
const strip = { zarr: ID, sub: 'MADEUP', session: '20260101h00m00s00', sample: '1', stain: 'YO', chunk: 1 }, link = { v: 1, ui: { sub: strip.sub, stain: strip.stain, sample: strip.sample, session: strip.session, mode: 'slab', app: 'annotate' } };
const until = (p, f, ms = 30000, arg = null) => p.waitForFunction(f, arg, { timeout: ms }).then(() => true, () => false);
async function open(it = link) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }), p = await ctx.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(e.message)); p.on('dialog', (d) => d.accept());
  await ctx.route((u) => u.hostname !== '127.0.0.1', (r) => { p.errs.push(`asked for ${r.request().url()}`); return r.abort(); });
  await serveZarrs(ctx, new Map([[ID, store]]));
  await ctx.route(/dandiarchive\.s3\.amazonaws\.com\/\?/, (r) => { const q = new URL(r.request().url()).searchParams, keys = [...store.keys()].map((k) => `zarr/${ID}/${k}`).filter((k) => k.startsWith(q.get('prefix')) && k > (q.get('start-after') || '')).sort();
    return r.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/xml', body: `<ListBucketResult><KeyCount>${keys.length}</KeyCount><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}</ListBucketResult>` }); });
  await ctx.route('**/assets.json', (r) => r.fulfill({ json: [strip] }));
  await p.goto(`http://127.0.0.1:${PORT}/index.html#s=${encodeURIComponent(JSON.stringify(it))}`);
  check('the page opens the strip in Annotate', await until(p, () => { const h = window.__modes && window.__shell.hook(); return !!(h && h.ready && h.core && h.core.layerSourceUrls().length && window.__modes.mode === 'annotate'); }, 90000), p.errs.join(' ; ')); return p;
}const p = await open(), text = (q) => p.textContent(q), T = (js) => p.evaluate(`(() => { const t = window.__shell.hook().trace; return ${js}; })()`), found = () => T('t.proposals()'), shapes = () => T('t.regions()');
const layers = () => p.evaluate(() => window.__shell.hook().core.layers().map((l) => l.name).filter((n) => !/^trace/.test(n)).join()), mainWidth = () => p.$eval('main', (e) => Math.round(e.getBoundingClientRect().width));
const run = async (b = '#hw-run-go') => { await p.click(b); const ok = await until(p, () => !document.getElementById('hw-run-result').hidden && document.getElementById('hw-run-progress').hidden, 180000); return ok ? text('#hw-run-result') : 'nothing after three minutes'; };
const write = (code) => p.fill('#hw-code-text', code);

// ---- the drawer
await p.keyboard.press('r'); await until(p, () => document.querySelector('#hw-run-model')?.options.length >= 3); await p.selectOption('#hw-run-model', 'python:example');
check('the example is in the list of models, with its setting', (await p.inputValue('#hw-run-set-smooth')) === '300' && /^9 lines, by this site/.test(await text('#hw-run-coderow')), await text('#hw-run-panel'));
check('the drawer is closed at first', !(await p.isVisible('#hw-code'))); const wide = await mainWidth(), had = await layers();
await p.click('#hw-run-code'); check('Read code pulls the drawer out, and the image keeps the rest', (await p.isVisible('#hw-code-text')) && (await mainWidth()) < wide - 200, `${wide} -> ${await mainWidth()}`);
check('the example is only read', await p.$eval('#hw-code-text', (e) => e.readOnly && /ng\.read/.test(e.value)));
{ const w = await mainWidth(); await p.click('#hw-code-larger'); check('Larger makes it larger, and leaves the image room', (await mainWidth()) < w && (await mainWidth()) >= 200, await mainWidth()); await p.click('#hw-code-larger'); }
await p.click('#hw-sidetabs [data-side="list"]'); check('it goes with the tab', !(await p.isVisible('#hw-code'))); await p.click('#hw-sidetabs [data-side="run"]'); check('... and comes back with it', await p.isVisible('#hw-code'));

for (const width of [1194, 1024]) { await p.setViewportSize({ width, height: 834 }); await until(p, () => true); await new Promise((r) => setTimeout(r, 900));
  const o = await p.evaluate(() => { const b = (q) => { const r = document.querySelector(q).getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }, [f, g, m] = ['#hw-fl', '#hw-fr', 'main'].map(b); return { over: f[0] < g[2] && g[0] < f[2] && f[1] < g[3] && g[1] < f[3], out: Math.max(f[2], g[2]) - m[2] }; }); check(`at ${width} px the buttons on the image do not cover each other`, !o.over && o.out <= 0, JSON.stringify(o)); }
await p.setViewportSize({ width: 1440, height: 900 });

// ---- the example runs; what it marks is proposed
await until(p, () => !document.getElementById('hw-run-go').disabled); await p.fill('#hw-run-set-smooth', '5000'); check('a setting out of its range cannot run, and it says why', (await p.isDisabled('#hw-run-go')) && (await p.isDisabled('#hw-code-go')) && /from 0 to 2000/.test(await text('#hw-run-problem')), await text('#hw-run-problem'));
await p.fill('#hw-run-set-smooth', '4'); await p.fill('#hw-run-leave', '0.001'); const said = await run('#hw-code-go'), list = await found();
check('it finds the disk and the square', /^2 shapes found on plane \d+\./.test(said) && list.length === 2, said + JSON.stringify(list)); check('what it printed is under the code', /^bright side of \d/.test(await text('#hw-code-out')), await text('#hw-code-out'));
check('no layer was added', (await layers()) === had, await layers()); check('they are on the image, with dashes', await until(p, () => document.getElementById('ng').contentDocument.querySelectorAll('[data-trace-proposals] polygon').length === 2, 10000));
{ const want = Math.PI * (50 * 50) * 4e-6, big = Math.max(...list.map((x) => x.area + 0)); check('the disk has its place and size', Math.abs(big - (want - Math.PI * 14 * 14 * 4e-6)) < 0.15 * want, `${big} of ${want}`); }
await p.screenshot({ path: path.join(SHOTS, 'run_python.png') });
{ const size = () => p.evaluate(() => { const d = document.getElementById('ng').contentDocument; return Math.max(...[...d.querySelectorAll('[data-trace-proposals] polygon')].map((e) => e.getBBox().width)); }), w = await size(); await p.click('#hw-code-larger'); await new Promise((r) => setTimeout(r, 1500)); const n = await size(); await p.click('#hw-code-larger'); await new Promise((r) => setTimeout(r, 1500));
  check('they stay on the tissue when the drawer changes the size of the image', w > 0 && Math.abs(n - w) < 1 && Math.abs((await size()) - w) < 1, `${w} ${n}`); }
{ const n = await p.evaluate(async () => { const d = document.getElementById('ng').contentDocument, w = d.defaultView; let n = 0; const o = new w.MutationObserver(() => n++); o.observe(d.querySelector('[data-trace-proposals]'), { childList: true, subtree: true }); for (let i = 0; i < 60; i++) await new Promise((r) => w.requestAnimationFrame(r)); o.disconnect(); return n; }); check('while nothing moves they are not drawn again', n <= 1, `${n} in 60 frames`); }
await run(); check('the same again takes the place of the open ones', (await found()).length === 2);
await p.click('#hw-run-see'); await p.click('#hw-found li:first-child button.hw-found-keep'); check('Keep makes an annotation of it', await until(p, () => window.__shell.hook().trace.regions().length === 1, 60000));
{ const s = (await T('t.shapes()'))[0], r = s.params.run, id = (await shapes())[0].id; check('it says which code and settings made it', r.model === 'python' && /^[0-9a-f]{64}$/.test(r.code_sha256) && r.settings.smooth === 4 && r.input.stain === 'YO', JSON.stringify(r));
  await p.evaluate(([i]) => { const t = window.__shell.hook().trace; t.edit(i, { op: 'translate', d: [1, 1] }); t.select(i); }, [id]); await until(p, () => document.getElementById('hw-history')); const h = await text('#hw-history').catch(() => ''); check('its history says Python code, not a model', /Drafted by Python code \(allineate\.run python@[0-9a-f]{12}\)/.test(h), h); }
await p.evaluate(() => window.__shell.hook().trace.discard()); await p.evaluate(() => window.__shell.hook().trace.select(null));

// ---- code of one's own
await p.click('#hw-sidetabs [data-side="run"]'); p.removeAllListeners('dialog'); let asked = ''; p.on('dialog', (d) => { asked = d.message(); d.accept(); });
await p.click('#hw-code-copy'); check('Change this code makes it the person\'s own, without asking when there is only a demo', !asked && (await p.inputValue('#hw-run-model')) === 'python:own' && !(await p.$eval('#hw-code-text', (e) => e.readOnly)), asked);
await write('# setting: cut 4, 0 to 9\nv = await ng.read(depth=3)\nprint("cut", cut, v.data.shape[0])\nawait ng.annotations([[0, 1, 1]], view=v)\nawait ng.segmentation(v.data > cut, view=v, name="<img src=x onerror=alert(1)>")');
check('the settings follow the code', await until(p, () => document.querySelector('#hw-run-set-cut')?.value === '4' && !document.querySelector('#hw-run-set-smooth'))); await p.fill('#hw-run-set-cut', '5');
const mine = await run('#hw-code-go'); check('it runs with the setting; the two large pieces are found, points are named as left out', /^2 shapes/.test(mine) && /1 smaller piece left out/.test(mine) && /1 point not shown/.test(mine) && /^cut 5(\.0)? 3/.test(await text('#hw-code-out')) && (await layers()) === had, mine + (await text('#hw-code-out')));
check('no text of the code becomes a label', (await found()).every((x) => x.label.text === 'tissue')); await p.evaluate(() => window.__shell.hook().trace.discard());
await write('v = await ng.read(depth=1)\nprint("so far")\nnothing_here'); const bad = await run('#hw-code-go'); check('an error is said in one line, and in full under the code', /^NameError: name 'nothing_here' is not defined/.test(bad) && /^so far[^]*line 3/.test(await text('#hw-code-out')), bad + ' | ' + (await text('#hw-code-out')));
await write('v = await ng.read(depth=1)'); const none = await run('#hw-code-go'); check('code that marks nothing says so', /did not call ng\.segmentation/.test(none), none);
await write('import numpy as np\nv = await ng.read(depth=1)\nclass V:\n    data = np.zeros((1, 2, 2))\nawait ng.segmentation(np.ones((1, 2, 2)), view=V)'); const odd = await run('#hw-code-go'); check('marks of another shape are refused', /^ng\.segmentation: .*shape of the last ng\.read/.test(odd) && !(await found()).length, odd);
await write('# setting: cut\nprint(1)'); check('a setting that cannot be read stops the run, with its line', (await until(p, () => /Line 1 of the code/.test(document.getElementById('hw-run-problem').textContent))) && (await p.isDisabled('#hw-code-go')));
await p.focus('#hw-code-text'); await p.keyboard.type('rf'); check('letters are typed, not taken as keys of the page', (await p.isVisible('#hw-code')) && /rf/.test(await p.inputValue('#hw-code-text')));
const kept = await p.inputValue('#hw-code-text'); await p.hover('#hw-dataline'); /* Neuroglancer takes the focus when the image comes under the mouse */ await p.keyboard.press('Escape'); check('Escape closes the drawer, and the focus goes to its button', !(await p.isVisible('#hw-code')) && (await p.evaluate(() => document.activeElement.id)) === 'hw-run-code', await p.evaluate(() => `${document.body.dataset.hwCode} ${document.activeElement.tagName} ${document.activeElement.id}`)); check('the image has its width back', (await mainWidth()) === wide);
await p.click('#hw-run-code'); check('the code is still there', (await p.inputValue('#hw-code-text')) === kept);
await p.selectOption('#hw-run-model', 'python:example'); asked = ''; await p.click('#hw-code-copy'); check('code of one\'s own is replaced only after asking', /takes the place/.test(asked), asked);

// ---- blind, and code that a file brings
await p.evaluate(() => { const b = document.getElementById('hw-blind'); b.checked = true; b.dispatchEvent(new Event('change')); }); check('blind closes it: no result of software can be made', await until(p, () => getComputedStyle(document.getElementById('hw-code')).display === 'none' || !document.getElementById('hw-code').offsetParent, 5000)); await p.evaluate(() => { const b = document.getElementById('hw-blind'); b.checked = false; b.dispatchEvent(new Event('change')); });
await until(p, () => !!document.getElementById('hw-code').offsetParent, 5000); await p.setViewportSize({ width: 820, height: 1100 }); check('on a narrow page it stands under the image, and all of it is in reach', await p.evaluate(() => { const c = document.getElementById('hw-code').getBoundingClientRect(), m = document.querySelector('main').getBoundingClientRect(); return c.top >= m.bottom - 1 && c.left >= 0 && c.right <= innerWidth && c.bottom <= innerHeight && m.height > 200; }));

{ const code = 'print("from the file")\nv = await ng.read(depth=1)', zip = path.join(SHOTS, 'run_python.allineate.zip'); await p.setViewportSize({ width: 1440, height: 900 }); await write(code);
  await p.evaluate(() => { document.getElementById('proj-editor').checked = true; document.getElementById('proj-names').checked = false; }); const [f] = await Promise.all([p.waitForEvent('download', { timeout: 120000 }), p.click('#hw-save-project')]); await f.saveAs(zip);
  const q = await open(), out = () => q.evaluate(() => window.__shell.hook().pyOut || ''), mine = await q.inputValue('#pycode'); q.removeAllListeners('dialog'); q.on('dialog', (d) => d.accept()); await q.setInputFiles('#proj-load', zip);
  check('code of a project file waits for a person: it is not in the editor, and has not run', (await until(q, () => { const b = document.getElementById('rv-bar'); return b && !b.hidden && /editor/.test(b.textContent); }, 120000)) && (await q.inputValue('#pycode')) === mine && !(await out()).includes('from the file'));
  await until(q, () => window.__modes.mode === 'annotate' && window.__shell.hook()?.trace?.regions().length === 1, 60000);
  { const sha = await q.evaluate(() => window.__shell.hook().trace.shapes()[0].params.run.code_sha256), files = await q.evaluate(async (b) => { const { readProject, isShapeCode } = await import('./project.js'), r = await readProject(Uint8Array.from(atob(b), (c) => c.charCodeAt(0))); return r.manifest.model_runs.filter(isShapeCode).map((x) => [x.code.sha256, r.code.get(x.code.entry)]); }, fs.readFileSync(zip).toString('base64'));
    check('the file holds the code that drafted the kept shape, once, and nobody had to ask for it', files.length === 1 && files[0][0] === sha && /ng\.util\.otsu/.test(files[0][1]), JSON.stringify(files)); check('it is there for the next save', await q.evaluate((s) => /otsu/.test(window.__shell.runCodes.get(s) || ''), sha)); } await q.click('#rv-bar-review'); check('both codes can be read, as from the file', (await q.locator('#rv-dialog .rv-item[data-kind="editor"]').count()) === 2 && /otsu/.test(await q.textContent('#rv-dialog')), await q.textContent('#rv-bar')); await q.locator('#rv-dialog .rv-item[data-kind="editor"]', { hasText: 'from the file' }).locator('button.rv-editor').click(); await q.click('#rv-close').catch(() => {});
  check('read and taken over, it is in the drawer, which says where it came from', (await until(q, () => !!document.getElementById('hw-code').offsetParent, 20000)) && (await q.inputValue('#hw-code-text')) === code && /^From the project file run_python\.allineate\.zip\. Read it before you run it: it can read and change what this page can, such as your shapes\.$/.test(await q.textContent('#hw-code-from')), await q.textContent('#hw-code-from'));
  check('it has still not run: only the button runs it', !(await out()).includes('from the file') && !(await q.evaluate(() => window.__shell.hook().trace.proposals().length))); await until(q, () => !document.getElementById('hw-code-go').disabled); await q.click('#hw-code-go');
  check('the button does', await until(q, () => /from the file/.test(document.getElementById('hw-code-out').textContent), 180000)); await q.fill('#hw-code-text', 'print(2)'); check('after a change it says that too', await until(q, () => /then changed/.test(document.getElementById('hw-code-from').textContent), 5000)); check('no page errors there', !q.errs.length, q.errs.join(' ; ')); }

// ---- code that does not end: what is not saved is in the browser before it runs, and comes back
{ const c = await open(), shapes = (q) => q.evaluate(() => window.__shell.hook().trace.shapes().map((s) => JSON.stringify(s.vertices)));
  await c.evaluate(async () => { const h = window.__shell.hook(), t = h.trace, q = h.core.position(), n = h.core.dimensionNames(), at = (y, x) => { const g = [...q]; g[n.indexOf('y')] = y; g[n.indexOf('x')] = x; return g; }; window.__shape = (d) => t.trace([at(70 + d, 60), at(70 + d, 100), at(110 + d, 100)], 'z', { task: 'regions', cls: 5, mode: 'add' }, { kind: 'polygon', fill: false }); await window.__shape(0); });
  await c.click('#hw-run-open'); await until(c, () => document.querySelector('#hw-run-model')?.options.length >= 3); await c.selectOption('#hw-run-model', 'python:own'); await c.click('#hw-run-code'); await c.fill('#hw-code-text', 'print("begun")'); await until(c, () => !document.getElementById('hw-code-go').disabled);
  await c.click('#hw-code-go'); await until(c, () => /begun/.test(document.getElementById('hw-code-out').textContent), 180000); await c.fill('#hw-code-text', 'while True:\n    pass'); await until(c, () => !document.getElementById('hw-code-go').disabled);
  // a shape, and Run at once: sooner than the page writes by itself (0.4 s)
  await c.evaluate(async () => { await window.__shape(9); document.getElementById('hw-code-go').click(); }); await new Promise((r) => setTimeout(r, 3000));
  check('the page stands still', await Promise.race([c.evaluate(() => 1).then(() => false), new Promise((r) => setTimeout(() => r(true), 3000))]));
  // the browser says that the page does not answer, and the person ends it: the process with the most work is that of the page
  const cdp = await browser.newBrowserCDPSession(), all = (await cdp.send('SystemInfo.getProcessInfo')).processInfo.filter((x) => x.type === 'renderer').sort((a, b) => b.cpuTime - a.cpuTime), ended = new Promise((r) => c.once('crash', () => r(true))); process.kill(all[0].id, 'SIGKILL'); await Promise.race([ended, new Promise((r) => setTimeout(r, 10000))]);
  const n = await c.context().newPage(); n.errs = []; n.on('pageerror', (e) => n.errs.push(e.message)); await n.goto(`http://127.0.0.1:${PORT}/index.html#s=${encodeURIComponent(JSON.stringify(link))}`);
  check('opened again, the page offers what was not saved', await until(n, () => { const d = document.getElementById('draft-dialog'); return !!d && /2 changed shapes/.test(d.textContent); }, 120000), await n.evaluate(() => document.getElementById('draft-dialog')?.textContent || 'no question'));
  await n.click('#draft-dialog button:has-text("Bring it back")'); check('both shapes come back, also the one drawn right before the run', await until(n, () => window.__shell.hook()?.trace?.shapes().length === 2, 60000), (await shapes(n)).join());
  check('and so does the code, which has not started', (await n.inputValue('#pycode')).startsWith('while True') && !(await n.evaluate(() => window.__shell.hook().pyOut || '')) && !n.errs.length, n.errs.join(' ; ')); }

check('no page errors', !p.errs.length, p.errs.join(' ; ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);

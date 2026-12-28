// Saved shapes and comments after a reload in which the image could not be read (issue #527), as without a network: they are back with the next
// reload that has it, however often it failed. Another image that the person opens meanwhile is what a reload opens. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8463), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const URL1 = `http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01h3&stain=LEC&sample=4`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 900) : '')); };
await ctx.addInitScript(() => { try { if (window.top === window) sessionStorage.setItem('hw-annotator', 'Ana'); } catch { /* a frame without storage */ } });
let off = false; await ctx.route(/dandiarchive/, (r) => (off === true || (off && !/\/(\.z\w+|zarr\.json)(\?|$)/.test(r.request().url())) ? r.abort('internetdisconnected') : r.fallback()));   // 'data': what describes the image comes, its data does not
const p = await ctx.newPage(); p.on('dialog', (d) => d.accept()); p.on('pageerror', (e) => check('page error', false, e.message));
const until = (f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
const ready = () => until(() => { const c = window.__shell && window.__modes && window.__shell.current, h = c && window.__shell.hook(); return !!(h && h.ready && h.trace && h.core.layerSourceUrls().length); }, null, 90000);
const draw = (dx) => p.evaluate(async (d) => { const h = window.__shell.hook(), c = h.core.position(), n = h.core.dimensionNames(); await h.trace.trace([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => c.map((v, i) => v + (n[i] === 'x' ? x + d : n[i] === 'y' ? y : 0))), 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); }, dx);
const talk = (a) => p.evaluate(async (a_) => { const t = window.__shell.hook().trace; await t.edit(t.shapes()[0].id, { op: 'comment', act: a_ }); }, a);
const state = () => p.evaluate(() => { const t = window.__shell.hook().trace; return { shapes: t.shapes().length, records: t.shapes().map((s) => t.records(s.id)), mine: t.shapes().map((s) => t.records(s.id).map((r) => t.wrote(r.id))), unsaved: window.__shell.unsavedCount, told: document.getElementById('told').textContent }; });
/** loads the page again; how many shapes are to come back */
const again = async (n) => { await p.reload(); await ready(); await until((k) => { const t = window.__shell.hook().trace; return t.shapes().length === k && !t.busy; }, n); await sleep(1200); return state(); };
/** what the page says about comments that did not come back; it may say for a moment what else happened */
const says = async (re) => { await until((r) => new RegExp(r).test(document.getElementById('told').textContent), re.source, 15000); return state(); };
/** a reload without the network: the page has started, and has no image */
const without = async () => { off = true; await p.reload(); const ok = await until(() => !!(window.__modes && window.__project && window.__shell) && !window.__shell.current && !(window.__shell.hook() || {}).ready); await sleep(4000); off = false; return ok; };
const back = async (was) => { const now = await again(2); return [JSON.stringify(now.records) === JSON.stringify(was.records) && now.mine[0].every(Boolean) && now.unsaved === 0, JSON.stringify(now)]; };

await p.goto(URL1); await ready(); await sleep(1000); await draw(0); await draw(800); await talk({ op: 'add', text: 'Still here.' }); await p.evaluate(() => { const t = window.__shell.hook().trace; t.saved(t.mark()); }); const was = await state(); await again(2);
check('without the image the page starts, and says so', await without(), await p.evaluate(() => document.querySelector('main').innerText.slice(0, 200))); await p.screenshot({ path: path.join(SHOTS, 'reload_offline.png') });
check('the next reload has the shapes and the comment again, and nothing is unsaved', ...(await back(was)));
await without(); await without(); check('... also after two reloads without the image', ...(await back(was)));
await without(); await p.click('#hw-modeswitch button[data-mode="review"]'); await sleep(500); await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.click('#hw-modeswitch button[data-mode="annotate"]'); await sleep(500); check('... and after a change of mode there', ...(await back(was)));
await without(); off = true; await p.evaluate(() => window.__shell.openSample({ sub: 'MITU01h3', stain: 'NN', sample: '4', session: '20211209h18m42s25' })); await sleep(500); off = false; check('... and after another image that did not come up either', ...(await back(was)));
off = 'data'; await p.reload(); await until(() => !!(window.__modes && window.__project && window.__shell)); await sleep(8000); off = false; check('... and when only the data of the image cannot be read', ...(await back(was)));

// ---- another image is opened after that: a reload opens it, not the first one
await without(); await p.evaluate(() => { void window.__shell.openSample({ sub: 'MITU01h3', stain: 'NN', sample: '4', session: '20211209h18m42s25' }); }); await until(() => { const c = window.__shell.current, h = c && window.__shell.hook(); return !!(c && c.at.stain === 'NN' && h && h.ready && h.core.layerSourceUrls().length); }); await sleep(1500);
await p.reload(); await ready(); await sleep(2000); { const now = await state(), at = await p.evaluate(() => window.__shell.current.at.stain); check('another image that was opened after such a start: a reload opens that one', at === 'NN' && now.shapes === 0, JSON.stringify([at, now])); }
// ---- a page that was opened from a packed link (#466): the same, with what was drawn since, and when the link itself could not be read at first
await p.goto('about:blank'); await p.goto(URL1); await ready(); await sleep(1000); await draw(0); const link = await p.evaluate(() => window.__shell.shareUrl());
const shapes = (n) => until((k) => { const t = window.__shell.hook().trace; return t && t.shapes().length === k && !t.busy; }, n);
off = true; await p.goto('about:blank'); await p.goto(link); await until(() => !!(window.__modes && window.__project && window.__shell)); await sleep(4000); off = false; await p.reload(); await ready(); check('a packed link that was opened without the network: a reload has its shape', !/#s=(%7B|\{)/i.test(link) && await shapes(1), `${link.length} characters`);
await draw(800); await p.evaluate(() => { const t = window.__shell.hook().trace; t.saved(t.mark()); }); await sleep(500); const drawn = await state(); check('a page from a packed link starts without the image too', await without()); check('... and the next reload has the shape of the link and the one drawn since', drawn.shapes === 2 && (await back(drawn))[0], JSON.stringify(await state()));

check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);

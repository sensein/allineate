// The view keeps its one panel while a person draws (issue #285). Two things in Neuroglancer turn one panel into four: its button in
// the corner of the panel, also under a point of a shape that is placed there, and the Space key. The next shape then lands elsewhere.
// Draws two shapes in a row in the one-panel view, the first with a point on that button and Space pressed after it, and checks where
// the second one is. With no shape begun, the button still works. Typed text that was not chosen as a label is said to be unused.
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { ctl } from './controls.mjs';
import { watchCsp } from './csp_watch.mjs';   // and with it the answers of other services from a record (#414)
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8461), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const checks = [], problems = []; page.on('pageerror', (e) => problems.push(e.message.slice(0, 200)));
const check = (name, ok, detail = '') => { checks.push(ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const done = async () => { check('no page errors', !problems.length, problems.join('; ')); check('no policy violations, and no request to the live DANDI API', csp.ok(), csp.summary()); await page.screenshot({ path: path.join(OUT, 'one_panel.png') }).catch(() => {}); await browser.close(); srv.close();
  const bad = checks.filter((c) => !c).length; console.log(`one_panel: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(bad ? 1 : 0); };

await page.goto(`http://localhost:${PORT}/?app=annotate&sub=MITU01`);
await page.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return !!(h && h.ready && h.trace); }, null, { timeout: 150000 });
const frame = page.frames().find((f) => /\/ng\/index\.html/.test(f.url()));
await frame.waitForFunction(() => window.viewer.layout.toJSON() === 'xy' && (window.viewer.state.toJSON().layers || []).some((l) => l.type === 'image'), null, { timeout: 60000 });
const layout = () => frame.evaluate(() => window.viewer.layout.toJSON());
const fb = await (await page.$('#ng')).boundingBox();
/** the middle of the corner button now (the bar above the panel can still grow while the page starts), on the page */
const corner = async () => { const c = await frame.evaluate(() => { const r = document.querySelector('.neuroglancer-data-panel-layout-controls button').getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return { x, y, on: !!document.elementFromPoint(x, y)?.closest('button') }; });
  if (!c.on) throw new Error('the corner button is covered'); return [fb.x + c.x, fb.y + c.y]; };
const cx = fb.x + fb.width / 2, cy = fb.y + fb.height / 2;
/** global x, y (voxels) under a point of the page, from the panel on screen */
const under = (x, y) => frame.evaluate(([px, py]) => {
  const p = [...window.viewer.display.panels].find((q) => q.sliceView), b = p.element.getBoundingClientRect(), m = p.sliceView.projectionParameters.value.invViewMatrix, u = px - b.left - b.width / 2, v = py - b.top - b.height / 2;
  return [m[0] * u + m[4] * v + m[12], m[1] * u + m[5] * v + m[13]];
}, [x - fb.x, y - fb.y]);
const shapes = () => page.evaluate(() => { const t = window.__shell.hook().trace; return t.shapes().map((s) => ({ vertices: s.vertices, level: s.level })); });
async function polygon(pts) {
  const n = (await shapes()).length; for (const [x, y] of pts) { await page.mouse.click(x, y); await page.waitForTimeout(60); } await page.keyboard.press('Enter');
  await page.waitForFunction((k) => window.__shell.hook().trace.shapes().length > k, n, { timeout: 60000 }).catch(() => {});
}
await page.click('#hw-more'); await page.click('#hw-ngown'); await page.keyboard.press('Escape');   // Neuroglancer's own buttons, the one in the corner too
await ctl(page, '#trace-tool', 'polygon'); await ctl(page, '#trace-fill', false); await ctl(page, '#trace-simplify', '0');
await page.waitForFunction(() => { const o = window.__shell.hook().trace.options(); return o.on && o.tool === 'polygon'; }); await page.waitForTimeout(1500);
await polygon([[cx - 60, cy], [cx + 80, cy + 60], await corner()]); await page.waitForTimeout(400);
check('a point on the corner button is a point of the shape, and the view keeps one panel', (await shapes()).length === 1 && (await shapes())[0].vertices.length === 3 && await layout() === 'xy', JSON.stringify([await layout(), (await shapes()).length]));
await page.keyboard.press('Space'); await page.waitForTimeout(400);
check('Space while drawing keeps one panel', await layout() === 'xy', String(await layout()));
const square = [[cx - 120, cy - 80], [cx + 40, cy - 80], [cx + 40, cy + 70], [cx - 120, cy + 70]], want = []; for (const [x, y] of square) want.push(await under(x, y));
await polygon(square);
const s2 = (await shapes())[1], f = s2 && 2 ** s2.level, px = Math.abs((await under(cx + 1, cy))[0] - (await under(cx, cy))[0]);
const off = s2 && s2.vertices.length === 4 ? Math.max(...s2.vertices.map((v, i) => Math.max(Math.abs((v[1] + 0.5) * f - want[i][0]), Math.abs((v[0] + 0.5) * f - want[i][1])))) / px : NaN;
check('the second shape in a row is where it was drawn', off < 2, `at most ${off.toFixed(2)} pixels off`);
await page.mouse.click(...(await corner())); await page.waitForTimeout(500);
check('with no shape begun, the corner button still changes the panels, and draws nothing', await layout() === '4panel-alt' && (await shapes()).length === 2, String(await layout()));
await page.click('#hw-label'); await page.fill('#trace-label-q', 'claustrum'); await page.click('#hw-rail button[data-tool="edit"]'); await page.waitForTimeout(500);
check('typed text that was not chosen is said not to be the label', /"claustrum" is typed but not chosen/.test(await page.textContent('#trace-label-current')), await page.textContent('#trace-label-current'));
await page.click('#hw-label'); await page.fill('#trace-label-q', 'claustrum'); await page.press('#trace-label-q', 'Enter'); const picked = () => page.evaluate(() => window.__shell.hook().trace.options().label?.text);
const chosen = await picked(); for (const t of ['polygon', 'freehand']) await page.click(`#hw-rail button[data-tool="${t}"]`); await page.waitForTimeout(300);
check('a chosen label stays when the tool changes', !!chosen && chosen === await picked(), `${chosen} -> ${await picked()}`);
{ await page.keyboard.press('2'); await page.waitForTimeout(1000); const now = await page.evaluate(() => window.__shell.currentLabel().text), key = await page.evaluate(() => [...document.querySelectorAll('#regions-list .region-head')].map((e) => e.textContent)); check('a number chooses the label that the list shows with it', now !== chosen && !(await picked()) && key.some((t) => t.toLowerCase().includes(now.toLowerCase().replaceAll('_', ' ')) && /draws next2$/.test(t)), `${now} | ${key.join(' / ')}`); }
await done();

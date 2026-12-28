// The tools of a shape where one works on it (#410): the trash at the end of its row, also of a shape that is not selected, with Undo; Fill,
// Open, Simplify and Delete point in the bar as soon as a shape is selected, without a menu; the trash in the bar while the row is not on
// the screen; no word for a tool that is not there. With a mouse, and with fingers on a tablet both ways. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { recordedLists } from './archive_lists.mjs';   // no list of files is asked of the archive (#414)
const PORT = +(process.env.PORT || 8471), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 500) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
recordedLists(browser);
const TOOLS = ['#hw-sel-fill', '#trace-toggle-closed', '#trace-simplify-shape', '#trace-del-vertex'];
for (const [size, width, height, touch] of [['1440x900', 1440, 900, false], ['1180x820', 1180, 820, true], ['820x1180', 820, 1180, true]]) {
  const p = await (await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch })).newPage(); p.on('pageerror', (e) => check(`${size}: page error`, false, e.message));
  await p.goto(`http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01&sample=98&stain=YO`); await p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 }); await sleep(1500);
  const wait = (f, a = null, ms = 15000) => p.waitForFunction(f, a, { timeout: ms }).then(() => true, () => false);
  const ids = () => p.evaluate(() => window.__shell.hook().trace.shapes().map((s) => s.id)), picked = () => p.evaluate(() => (window.__shell.hook().trace.selection() || {}).id || null);
  const count = (n) => wait((k) => window.__shell.hook().trace.shapes().length === k && document.querySelectorAll('#regions-list li[data-id]').length === k, n, 90000);
  const go = (sel) => (touch ? p.tap(sel) : p.click(sel)), row = (id) => `#regions-list li[data-id="${id}"]`, told = () => p.textContent('#told');
  const o = await (await p.$('#ng')).boundingBox(), cx = o.x + o.width / 2, cy = o.y + o.height / 2;
  await p.click('#hw-rail button[data-tool="freehand"]'); if (await p.isVisible('#hw-coarse-ok')) await p.click('#hw-coarse-ok'); await p.click('#hw-fill');
  check(`${size}: no tool for a shape is there while one draws`, !(await p.isVisible(TOOLS[2])));
  for (const [i, dx] of [[1, -110], [2, 0], [3, 110]]) { await p.mouse.move(cx + dx + 30, cy); await p.mouse.down(); for (let k = 1; k <= 12; k++) await p.mouse.move(cx + dx + 30 * Math.cos(k * 0.52), cy + 30 * Math.sin(k * 0.52)); await p.mouse.up(); await count(i); }
  const [A, B, C] = await ids();

  // ---- a shape is chosen on the image: its tools are in the bar, with names
  await p.click('#hw-rail button[data-tool="edit"]'); if (touch) await p.touchscreen.tap(cx, cy); else await p.mouse.click(cx, cy);
  check(`${size}: a click on a shape selects it`, await wait((id) => (window.__shell.hook().trace.selection() || {}).id === id && document.querySelector('#regions-list li[aria-current]')?.dataset.id === id, B), await picked()); await sleep(600);
  const bar = await p.evaluate((l) => l.map((s) => { const e = document.querySelector(s), r = e.getBoundingClientRect(), top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { says: e.textContent, tip: e.title, icon: !!e.querySelector('svg'), off: e.disabled, seen: r.width >= 44 && r.height >= 44 && r.right <= innerWidth && r.bottom <= innerHeight && (e === top || e.contains(top) || (top && top.contains(e))) }; }), TOOLS);
  check(`${size}: Fill, Open, Simplify and Delete point are in the bar, each an icon with a word, and no menu is open`, bar.every((b) => b.seen && b.icon) && bar.map((b) => b.says).join() === 'Remove fill,Open,Simplify,Delete point' && (await p.isHidden('#hw-more-pop')), JSON.stringify(bar));
  check(`${size}: Delete point says what it needs`, bar[3].off && /Click a point first/.test(bar[3].tip) && !bar[2].off, JSON.stringify(bar));
  check(`${size}: the box of the shape says how many points it has, and how far Simplify may go`, /^\d+ points$/.test(await p.textContent('#trace-selection')) && await p.isVisible('#hw-shape #trace-edit-tol'), await p.textContent('#trace-selection'));
  await p.screenshot({ path: path.join(SHOTS, `shape_tools_${size}.png`) });
  const points = (id) => p.evaluate((i) => window.__shell.hook().trace.shapes().find((s) => s.id === i).vertices.length, id), shape = (id) => p.evaluate((i) => { const s = window.__shell.hook().trace.shapes().find((x) => x.id === i); return [s.closed, s.fill].join(); }, id);
  { const n = await points(B); await p.selectOption('#trace-edit-tol', '4'); await go('#trace-simplify-shape'); check(`${size}: Simplify leaves fewer points, and says how many`, await wait(([i, k]) => window.__shell.hook().trace.shapes().find((s) => s.id === i).vertices.length < k, [B, n]) && /^Simplified: \d+ of \d+ points are left\.Undo$/.test(await told()), `${n} ${await points(B)} ${await told()}`); }
  await go('#trace-toggle-closed'); check(`${size}: Open makes it a line, and the button then says Close`, await wait(() => document.getElementById('trace-toggle-closed').textContent === 'Close') && (await shape(B)) === 'false,false', await shape(B));
  await go('#trace-toggle-closed'); check(`${size}: Close closes it, without a fill`, await wait(() => document.getElementById('trace-toggle-closed').textContent === 'Open') && (await shape(B)) === 'true,false' && (await p.textContent('#hw-sel-fill')) === 'Fill', await shape(B));
  await go('#hw-sel-fill'); check(`${size}: and Fill fills it`, await wait(() => document.getElementById('hw-sel-fill').textContent === 'Remove fill', null, 30000) && (await shape(B)) === 'true,true', await shape(B));

  // ---- the trash of a row
  const look = (id) => p.evaluate((s) => { const li = document.querySelector(s), e = li.querySelector('.region-del'), r = e.getBoundingClientRect(), y = li.querySelector('.region-shown').getBoundingClientRect(), n = li.querySelector('.region-label'); return { on: getComputedStyle(e).opacity === '1', w: Math.round(r.width), h: Math.round(r.height), gap: Math.round(r.left - y.right), end: r.right <= li.getBoundingClientRect().right + 1, name: e.getAttribute('aria-label'), tip: e.title, cut: n.scrollWidth > n.clientWidth }; }, row(id));
  await p.mouse.move(cx, cy); const mine = await look(B), other = await look(C);
  check(`${size}: the selected row ends with a trash that has a name and a tip`, mine.on && mine.end && mine.name === 'Delete Cortex 2' && mine.tip === mine.name && !mine.cut, JSON.stringify(mine));
  if (touch) check(`${size}: every row shows it, 44 px and not right beside the eye`, other.on && other.w >= 44 && other.h >= 44 && other.gap >= 8 && !other.cut, JSON.stringify(other));
  else { check(`${size}: another row shows it when one points at the row`, !other.on, JSON.stringify(other)); await p.hover(`${row(C)} .region-go`); check(`${size}: ... there it is`, (await look(C)).on);
    await p.mouse.move(cx, cy); await p.focus(`${row(A)} .region-shown`); await p.keyboard.press('Tab'); check(`${size}: or when the keyboard reaches it`, (await look(A)).on && await p.evaluate(() => document.activeElement.className === 'region-del')); }
  check(`${size}: the bar has no Delete while the row is there`, await p.isHidden('#trace-del-shape'));
  await go(`${row(C)} .region-del`); check(`${size}: it deletes a shape that is not selected, and the selected one stays selected`, await count(2) && (await ids()).join() === [A, B].join() && (await picked()) === B, (await ids()).join());
  check(`${size}: the page says which, with Undo`, (await told()) === 'Cortex 3 deleted.Undo', await told());
  await go('#told button'); check(`${size}: one Undo brings it back`, await count(3) && (await ids()).join() === [A, B, C].join(), (await ids()).join());
  await sleep(600);
  if (!touch) { await p.dblclick(`${row(A)} .region-del`); check(`${size}: a double click deletes one shape, not the next one too`, await count(2) && (await sleep(800), (await ids()).join() === [B, C].join()), (await ids()).join()); await p.keyboard.press('Control+z'); await count(3);
    await p.focus(`${row(A)} .region-del`); await p.keyboard.press('Enter'); await count(2); await sleep(200); check(`${size}: by key, the keyboard is then on the row beside it`, await p.evaluate((i) => document.activeElement.className === 'region-go' && document.activeElement.closest('li').dataset.id === i, B), await p.evaluate(() => document.activeElement.className)); await p.keyboard.press('Control+z'); await count(3); }

  // ---- without the row on the screen the bar has the trash
  await go(`${row(B)} .region-go`); await wait((id) => (window.__shell.hook().trace.selection() || {}).id === id, B);
  await go('#hw-list'); check(`${size}: with the list closed, the bar shows the trash of the selected shape`, await wait(() => { const e = document.getElementById('trace-del-shape'); return e.offsetParent && e.getAttribute('aria-label') === 'Delete Cortex 2'; }) && await p.isHidden('#hw-small') && !(await p.isVisible('#hw-side')), await p.getAttribute('#trace-del-shape', 'aria-label')); await p.screenshot({ path: path.join(SHOTS, `shape_tools_closed_${size}.png`) });
  await go('#trace-del-shape'); check(`${size}: and it deletes it, with Undo`, await wait(() => window.__shell.hook().trace.shapes().length === 2) && (await told()) === 'Cortex 2 deleted.Undo', await told()); await go('#told button'); await wait(() => window.__shell.hook().trace.shapes().length === 3); await go('#hw-list');
  await go(`${row(B)} .region-go`); await p.fill('#regions-filter', 'nothing has this name'); check(`${size}: also when the row is filtered out`, await wait(() => !!document.getElementById('trace-del-shape').offsetParent)); await p.fill('#regions-filter', '');

  // ---- the menu
  await go('#hw-more'); await sleep(400); const card = await p.$eval('#hw-more-pop', (e) => e.innerText);
  check(`${size}: the menu has no tool of a shape and no word for a tool that is not there`, !/polyline|vert(ex|ices)|traced|trace:|selected shape|Open \/ close/i.test(card) && /New shapes/.test(card), card.replace(/\s+/g, ' '));
  if (!touch) { await p.keyboard.press('Escape'); await p.evaluate(() => { const v = document.getElementById('ng').contentWindow.viewer, s = v.state.toJSON(), l = s.layers.find((x) => x.name === 'trace outlines'), a = l.annotations[0]; l.annotations.push({ type: 'polyline', id: 'by-hand', points: a.points, props: a.props }); v.state.restoreState(s); }); await sleep(1500); await go('#hw-more');
    check(`${size}: a line of the viewer's own tool brings the button that fills it`, await wait(() => { const e = document.getElementById('trace-polylines'); return e.offsetParent && /Fill lines drawn in Neuroglancer/.test(e.textContent); })); await p.click('#trace-polylines'); check(`${size}: ... and it makes a shape of it`, await wait(() => window.__shell.hook().trace.shapes().length === 4, null, 60000), (await ids()).join()); }
  // ---- the bar at other widths of a window with a mouse: nothing lies on something else, and the image stays where it is when a shape is selected
  if (!touch) { await p.keyboard.press('Escape');
    const over = () => p.evaluate(() => { const l = [...document.querySelectorAll('#hw-rail :is(button, select, input, label)')].filter((e) => e.offsetParent && !e.closest('.hw-pop, #hw-marks') && !e.querySelector('button, select, input')).map((e) => [e.id || e.textContent.trim(), e.getBoundingClientRect()]).filter(([, r]) => r.width && r.height), bad = [];
      l.forEach(([a, r], i) => { if (r.right > innerWidth + 0.5) bad.push(`${a} leaves the window`); for (const [b, q] of l.slice(i + 1)) if (Math.min(r.right, q.right) - Math.max(r.left, q.left) > 1 && Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) > 1) bad.push(`${a} on ${b}`); }); return bad; });
    for (const w of [901, 960, 1080, 1130, 1280, 1440]) for (const open of [true, false]) {
      await p.setViewportSize({ width: w, height: 900 }); if ((await p.evaluate(() => !document.body.classList.contains('hw-nolist'))) !== open) await p.click('#hw-list'); await sleep(300);
      const top = () => p.evaluate(() => document.getElementById('ng').getBoundingClientRect().top); await p.evaluate(() => window.__shell.hook().trace.select(null)); await sleep(300); const t0 = await top();
      await p.evaluate((id) => window.__shell.hook().trace.select(id), B); await sleep(400); const seen = await p.isVisible(TOOLS[2]), bad = await over(), t1 = await top();
      check(`a window of ${w} px, the list ${open ? 'open' : 'closed'}: no control in the bar lies on another`, seen && !bad.length, bad.join('; ')); check(`... and the image does not move when a shape is selected`, t0 === t1, `${t0} ${t1}`);
      if (w === 960) await p.screenshot({ path: path.join(SHOTS, `shape_tools_960_${open ? 'list' : 'nolist'}.png`) }); }
    await p.click('#hw-list'); }
  if (size === '820x1180') { await go(`${row(B)} .region-go`); await sleep(500); const box = await p.evaluate(() => { const e = document.getElementById('hw-shape'), o = document.getElementById('hw-one').getBoundingClientRect(), r = e.getBoundingClientRect(); return { h: Math.round(r.height), needs: e.scrollHeight, one: Math.round(o.height), side: Math.round(document.getElementById('hw-side').getBoundingClientRect().height) }; });
    check(`${size}: the box of the shape is not cut to a strip: it has its height, or that of the panel`, box.h >= 160 && (box.h >= box.needs - 1 || box.one >= box.side - 4), JSON.stringify(box)); }
  await p.context().close();
}
// ---- the bar has the same height with every tool and with a selected shape, also with letters about 10 % wider: the image does not jump
for (const [width, height, touch] of [[1194, 834, true], [1180, 820, true], [1024, 768, true], [834, 1194, true], [820, 1180, true], [768, 1024, true], [1180, 820, false], [1024, 768, false]]) {
  const p = await (await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch })).newPage(); await p.goto(`http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01&sample=98&stain=YO`);
  await p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 }); await sleep(1000);
  await p.evaluate(async () => { const h = window.__shell.hook(), c = h.core.position(), n = Object.keys(h.core.state().dimensions), ix = n.indexOf('x'), iy = n.indexOf('y'); await h.trace.trace([[0, 0], [700, 0], [700, 700], [0, 700]].map(([x, y]) => { const q = [...c]; q[ix] += x; q[iy] += y; return q; }), 'z', { mode: 'add' }, { kind: 'polygon', fill: false }); });
  const seen = {}, next = { as: new Set(), wide: new Set() }, high = async (k) => { await sleep(300); seen[k] = await p.$eval('#ng', (e) => Math.round(e.getBoundingClientRect().height)); const at = await p.$eval('#hw-plane-next', (e) => { const r = e.getBoundingClientRect(); return `${Math.round(r.x)},${Math.round(r.y)}`; }); (k.endsWith(' wide') ? next.wide : next.as).add(at); }, tool = (t) => p.click(`#hw-rail button[data-tool="${t}"]`);
  for (const wide of ['', ' wide']) { if (wide) await p.addStyleTag({ content: '#hw-rail, #hw-rail * { letter-spacing:0.6px !important; }' });
    await tool('edit'); await p.evaluate(() => window.__shell.hook().trace.select(null)); await high(`none${wide}`); await tool('freehand'); await high(`freehand${wide}`); await p.click('#hw-fill'); check(`${width}x${height}: Close and fill brings Add and Cut out`, await p.isVisible('#hw-sub')); await high(`fill${wide}`); await p.click('#hw-fill');
    await tool('edit'); await p.evaluate(() => { const t = window.__shell.hook().trace; t.select(t.shapes()[0].id); }); await p.waitForSelector('#trace-simplify-shape', { state: 'visible', timeout: 10000 }); await high(`shape${wide}`); }
  check(`${width}x${height}, ${touch ? 'fingers' : 'mouse'}: the image keeps its height with every tool`, new Set(Object.values(seen)).size === 1, JSON.stringify(seen)); if (touch) check(`${width}x${height}, fingers: the plane buttons stay where they are`, next.as.size === 1 && next.wide.size === 1, `${[...next.as].join(' ')} / wide: ${[...next.wide].join(' ')}`); await p.context().close(); }
await browser.close(); srv.kill(); console.log(fails ? `${fails} FAILED` : 'all passed'); process.exit(fails ? 1 : 0);

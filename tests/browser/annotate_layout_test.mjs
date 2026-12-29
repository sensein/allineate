// The layout of Annotate: the tools in one bar, the labels and the list of annotations always on screen, and nothing that has to be scrolled at
// four window sizes (a 16-inch laptop, a small laptop, a tablet both ways). Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { ctl } from './controls.mjs';
import { watchCsp } from './csp_watch.mjs';   // and with it the answers of other services from a record (#414)
const PORT = +(process.env.PORT || 8467), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 500) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser);
const SIZES = [['1728x1000', 1728, 1000, false], ['1440x790', 1440, 790, false], ['1194x834', 1194, 834, true], ['834x1194', 834, 1194, true]];
/** what does not fit its box, and what lies outside the window or under something else */
const problems = (p) => p.evaluate(() => {
  const out = [], seen = (e) => e.getClientRects().length > 0, name = (e) => e.id || e.className || e.textContent.trim().slice(0, 20);
  if (document.documentElement.scrollHeight > innerHeight || document.documentElement.scrollWidth > innerWidth) out.push('the page scrolls');
  for (const e of document.querySelectorAll('.hw-panel, #hw-labels, #hw-shape, #hw-top')) if (seen(e) && (e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1)) out.push(`${name(e)} is cut: ${e.scrollWidth}x${e.scrollHeight} in ${e.clientWidth}x${e.clientHeight}`);
  for (const e of document.querySelectorAll('#hw-rail button, #hw-planenav :is(button, select, input), #hw-labels :is(button, select, input), #hw-shape :is(button, select)')) {
    if (!seen(e) || e.closest('.hw-pop') || (e.closest('#hw-marks') && matchMedia('(pointer: coarse)').matches)) continue;   // with fingers the slider takes the taps for the marks (touch_test.mjs)
    const r = e.getBoundingClientRect(), top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (r.x < 0 || r.y < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5 || !(e === top || e.contains(top) || (top && top.contains(e)))) out.push(`${name(e)} is not in reach`); }
  return out; });
for (const [size, width, height, touch] of SIZES) {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch }), p = await ctx.newPage(); p.on('pageerror', (e) => check(`${size}: page error`, false, e.message));
  await p.goto(`http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01`); await p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 }); await sleep(1500);
  const wait = (f, a = null, ms = 15000) => p.waitForFunction(f, a, { timeout: ms }).then(() => true, () => false);
  for (const set of ['regions', 'layers']) { await p.click('#hw-label'); await p.selectOption('#trace-task', set); await sleep(300); await p.keyboard.press('Escape'); const bad = await problems(p); check(`${size}: everything is on screen with the label set ${set}`, !bad.length, bad.join('; ')); }
  await ctl(p, '#trace-task', 'regions');
  const o = await (await p.$('#ng')).boundingBox(), cx = o.x + o.width / 2, cy = o.y + o.height / 2;
  check(`${size}: the image keeps most of the window`, o.width * o.height > 0.4 * width * height, `${o.width}x${o.height}`);
  await p.click('#hw-rail button[data-tool="freehand"]'); if (await p.isVisible('#hw-coarse-ok')) await p.click('#hw-coarse-ok');
  for (const [i, dx] of [[1, -110], [2, 0], [3, 110]]) { await p.mouse.move(cx + dx + 30, cy); await p.mouse.down(); for (let k = 1; k <= 12; k++) await p.mouse.move(cx + dx + 30 * Math.cos(k * 0.52), cy + 30 * Math.sin(k * 0.52)); await p.mouse.up(); await wait((n) => window.__shell.hook().trace.shapes().length === n, i, 90000); }
  const rows = () => p.$$eval('#regions-list li[data-id]', (l) => l.map((e) => { const r = e.getBoundingClientRect(), b = e.parentElement.getBoundingClientRect(); return { on: e.getAttribute('aria-current') === 'true', seen: r.top >= b.top - 1 && r.bottom <= b.bottom + 1 }; }));
  await wait(() => document.querySelectorAll('#regions-list li[data-id]').length === 3 && document.querySelector('#regions-list li[data-id]:nth-last-child(1 of [data-id])').getAttribute('aria-current') === 'true');
  { const r = await rows(); check(`${size}: the shape that was just drawn is marked in the list, on screen`, r.length === 3 && r[2].on && r[2].seen && r.filter((x) => x.on).length === 1, JSON.stringify(r)); }
  const high = () => p.$eval('#ng', (e) => e.getBoundingClientRect().height), drawn = await high();
  await p.click('#hw-rail button[data-tool="edit"]'); await p.click('#regions-list li[data-id]:nth-child(1 of [data-id]) .region-go'); await wait(() => document.querySelector('#regions-list li[data-id]').getAttribute('aria-current') === 'true'); await sleep(300);
  { const r = await rows(), bad = await problems(p); check(`${size}: Edit shows its buttons, and the shape stays in view in the list`, r[0].on && r[0].seen && await p.isVisible('#trace-simplify-shape') && await p.isVisible('#regions-list li[aria-current] .region-del') && !(await p.isVisible('#hw-add')) && !bad.length, JSON.stringify([r, bad])); }
  await p.click('#hw-rail button[data-tool="freehand"]'); await p.click('#hw-fill'); await sleep(200); check(`${size}: and with "Close and fill" on`, await high() === drawn && await p.isVisible('#hw-sub'), `${drawn} ${await high()}`); { const bad = await problems(p); check(`${size}: every button of a drawing tool is in reach`, !bad.length, bad.join('; ')); } await p.click('#hw-fill'); await p.click('#hw-rail button[data-tool="edit"]');
  check(`${size}: the image keeps its height in Edit`, await high() === drawn, `${drawn} ${await high()}`);
  await p.screenshot({ path: path.join(SHOTS, `annotate_${size}.png`) });
  { // other computers have wider fonts. The words of the bar at the top are spread to one width, whatever the fonts here are (366 px with narrow ones, about
    // 405 px in CI, 434 px here: some 40 px more for the whole bar than in CI). One row, nothing cut, in each thing that Save can say
    const bar = await p.evaluate(async () => {
      const top = document.getElementById('hw-top'), saved = document.getElementById('hw-saved'), [count, text] = saved.children, was = [saved.dataset.n, count.hidden, count.textContent, text.textContent], out = [], one = top.offsetHeight;
      const wide = document.head.appendChild(document.createElement('style')); const probe = document.getElementById('copy').appendChild(document.createElement('span')); probe.style.cssText = 'position:fixed;white-space:nowrap;'; probe.textContent = 'Explore Annotate Compare Review Workbench Save Share List';
      const own = probe.getBoundingClientRect().width, more = Math.max(0, (434 - own) / probe.textContent.length); probe.remove(); wide.textContent = `#hw-top, #hw-top * { letter-spacing:${more}px !important; }`;
      for (const [n, said] of [['0', ''], ['128', ' not saved'], ['0', 'Saved 14:02']]) {
        saved.dataset.n = n; count.hidden = n === '0'; count.textContent = n; text.textContent = said; await new Promise(requestAnimationFrame);
        const kids = [...top.querySelectorAll('button, a')].filter((e) => e.getClientRects().length && !e.closest('.hw-pop')), box = kids.map((e) => e.getBoundingClientRect());
        out.push({ said: said || 'nothing', words: Math.round(own), width: top.scrollWidth, room: top.clientWidth, height: top.offsetHeight, one, outside: kids.filter((e, i) => box[i].left < 0 || box[i].right > innerWidth + 0.5).map((e) => e.id || e.textContent), least: Math.round(Math.min(...box.map((b) => b.width))) }); }
      wide.remove(); [saved.dataset.n, count.hidden, count.textContent, text.textContent] = was; return out; });
    check(`${size}: the bar at the top has room for a wider font`, bar.every((b) => b.width <= b.room && b.height <= b.one && !b.outside.length && (!touch || b.least >= 44)), JSON.stringify(bar)); }

  // what opens under a button of the bar
  for (const id of ['hw-label', 'hw-display', 'hw-more']) { await p.keyboard.press('Escape'); await p.click(`#${id}`); await sleep(150); const r = await p.$eval(`#${id}-pop`, (e) => { const b = e.getBoundingClientRect(); return { in: b.x >= 0 && b.y >= 0 && b.right <= innerWidth && b.bottom <= innerHeight && b.height > 40, wide: e.scrollWidth <= e.clientWidth + 1, open: [...document.querySelectorAll('.hw-pop')].filter((x) => !x.hidden).length }; }); check(`${size}: ${id} opens in the window, alone`, r.in && r.wide && r.open === 1, JSON.stringify(r)); }
  await p.keyboard.press('Escape'); check(`${size}: Esc closes it and the button has the keyboard`, await p.isHidden('#hw-more-pop') && await p.evaluate(() => document.activeElement.id === 'hw-more'));
  await p.click('#hw-more'); await p.mouse.click(cx, cy + 90); await sleep(200); check(`${size}: a press on the image closes it`, await p.isHidden('#hw-more-pop') && await p.getAttribute('#hw-more', 'aria-expanded') === 'false');
  // what is open closes first; the polygon that was begun stays
  const placing = () => p.evaluate(() => window.__shell.hook().trace.info().placing);
  await p.click('#hw-rail button[data-tool="polygon"]'); for (const [dx, dy] of [[-60, 90], [0, 90]]) { await p.mouse.click(cx + dx, cy + dy); await sleep(80); }
  { const said = []; for (const id of ['hw-label', 'hw-display', 'hw-more']) { await p.click(`#${id}`); await sleep(100); await p.keyboard.press('Escape'); await sleep(100); said.push(await p.isHidden(`#${id}-pop`), await placing()); }
    check(`${size}: Esc closes what is open and keeps the polygon`, said.join() === 'true,2,true,2,true,2', said.join()); }
  await p.click('#hw-more'); await p.focus('#hw-blind'); await p.focus('#hw-list'); await sleep(100); check(`${size}: what is open closes when the keyboard goes on`, await p.isHidden('#hw-more-pop') && await placing() === 2);
  await p.click('#hw-more'); await p.check('#hw-blind'); await sleep(300); const blind = await p.textContent('#hw-chip'); await p.uncheck('#hw-blind'); await sleep(300); check(`${size}: the image says that one labels blind`, /blind/i.test(blind) && !/blind/i.test(await p.textContent('#hw-chip')), blind); await p.click('#hw-more');

  // a window that is too small: a message; the page under it is as it was when there is room again
  await p.setViewportSize({ width: 720, height: Math.max(height, 790) }); await sleep(400); check(`${size}: at half the width of a laptop Annotate works, and the bar at the top is not cut`, await p.isHidden('#hw-small') && await p.$eval('#hw-top', (e) => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight + 1));
  for (const [w, h] of [[390, 844], [844, 390]]) {
    await p.setViewportSize({ width: w, height: h }); await sleep(400); const shown = await p.isVisible('#hw-small') && /needs a larger window/.test(await p.textContent('#hw-small')) && await p.isVisible('#hw-small-kept');
    await p.keyboard.press('Escape'); await p.keyboard.press('Enter'); await p.keyboard.press('Backspace'); await p.setViewportSize({ width, height }); await sleep(400);
    const now = await p.evaluate(() => { const t = window.__shell.hook().trace; return [window.__modes.mode, t.shapes().length, t.info().placing, t.unsaved().count].join(); });
    check(`${size}: too small at ${w}x${h}, and nothing is lost when there is room again`, shown && await p.isHidden('#hw-small') && now === 'annotate,3,2,3', now); }
  await p.keyboard.press('Escape'); await sleep(200); if (await placing()) await p.keyboard.press('Escape');   // the first one closes the menu that Enter opened from the top bar

  // the first save asks for a name, once
  if (size === '1440x790') {
    const author = () => p.evaluate(() => [...new Set(window.__shell.hook().trace.shapes().map((s) => s.author))].join()), files = []; p.on('download', (d) => files.push(d));
    await p.click('#hw-save-project'); await p.waitForSelector('#who[open]'); await p.keyboard.press('Escape'); await sleep(500); check('no file when the question is canceled', !files.length && await author() === 'anonymous');
    await p.click('#hw-save-project'); await p.waitForSelector('#who[open]'); await p.keyboard.type('AB'); await p.keyboard.press('Enter'); await wait(() => /^saved /.test(document.getElementById('proj-status').textContent)); await wait(() => document.getElementById('hw-unsaved').hidden);
    check('the first save asks for a name and keeps it with the shapes', files.length === 1 && await author() === 'AB' && await p.isHidden('#hw-unsaved'), await author());
    await p.keyboard.press('Control+z'); await p.keyboard.press('Control+Shift+z'); await sleep(300); check('undo does not take the name away', await author() === 'AB');
    await p.click('#hw-save-project'); await sleep(2500); check('the next save does not ask', files.length === 2 && !(await p.isVisible('#who')), files.length);
    await p.click('#hw-project'); check('the name and the label file are in the menu of Save', await p.inputValue('#trace-annotator') === 'AB' && await p.isVisible('#trace-export') && await p.isVisible('#trace-load')); await p.click('#hw-project');
    await p.setViewportSize({ width: 390, height: 844 }); await sleep(400); await p.click('#hw-small-explore'); await sleep(600); check('the message leads to Explore', await p.evaluate(() => window.__modes.mode) === 'explore' && await p.isHidden('#hw-small'), JSON.stringify(await p.evaluate(() => [window.__modes.mode, [...document.querySelectorAll('dialog[open]')].map((d) => d.id + ' ' + d.textContent.slice(0, 200))])));
  }
  await ctx.close();
}
{ // Esc with the keyboard in the image: the shape first, then the tool. A click on an outline adds no point.
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 790 } }), p = await ctx.newPage(); await p.goto(`http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01`);
  await p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 }); await sleep(1500);
  const T = (f) => p.evaluate(`(() => { const t = window.__shell.hook().trace; return ${f}; })()`), b = await p.locator('#ng').boundingBox(), at = (x, y) => [b.x + b.width / 2 + x, b.y + b.height / 2 + y];
  const focused = () => p.evaluate(() => document.activeElement.id === 'ng'), go = async (x, y) => { await p.mouse.move(...at(x, y), { steps: 4 }); };
  await p.click('#hw-rail button[data-tool="freehand"]'); await go(-80, -60); await p.mouse.down(); for (const [x, y] of [[80, -60], [80, 60], [-80, 60], [-80, -55]]) await go(x, y); await p.mouse.up();
  await p.waitForFunction(() => window.__shell.hook().trace.shapes().length === 1 && !window.__shell.hook().trace.busy, null, { timeout: 120000 });
  check('after drawing, Esc in the image goes back to Select', await focused() && (await p.keyboard.press('Escape'), await sleep(200), await T('t.options().tool')) === 'edit', await T('t.options().tool'));
  await p.click('#hw-rail button[data-tool="polygon"]'); await p.mouse.click(...at(150, 100)); await p.mouse.click(...at(190, 120)); await sleep(200);
  await p.keyboard.press('Escape'); await sleep(200); check('Esc cancels the polygon and keeps the tool', await focused() && (await T('[t.info().drawing, t.options().tool].join()')) === 'false,polygon', await T('[t.info().drawing, t.options().tool].join()'));
  await p.keyboard.press('Escape'); await sleep(200); check('the next Esc goes back to Select', (await T('t.options().tool')) === 'edit');
  await p.mouse.click(...at(0, 0)); await sleep(300); const n = await T('t.shapes()[0].vertices.length'); check('a click selects the shape', await T('!!t.selection()'));
  await p.mouse.click(...at(0, -60)); await sleep(900); check('a click on the outline adds no point', (await T('t.shapes()[0].vertices.length')) === n && (await T('t.selection().vertex')) === null, `${n} ${await T('JSON.stringify([t.shapes()[0].vertices.length, t.selection()])')}`);
  await go(0, -60); await p.mouse.down(); await go(0, -90); await p.mouse.up(); await sleep(1200); check('a drag of the outline adds one', (await T('t.shapes()[0].vertices.length')) === n + 1, await T('t.shapes()[0].vertices.length'));
  await p.keyboard.press('Control+z'); await sleep(500); check('undo takes it away, and no point is chosen', (await T('t.shapes()[0].vertices.length')) === n && (await T('t.selection().vertex')) === null, await T('JSON.stringify(t.selection())')); await ctx.close();
}
{ // a tool that is picked in the first moment, before the page has noticed the new viewer, stays
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 790 } }), p = await ctx.newPage(); await p.goto(`http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01`);
  await p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); if (!(h && h.ready && h.trace)) return false; const t = document.getElementById('trace-tool'); t.value = 'polygon'; t.dispatchEvent(new Event('change')); return true; }, null, { timeout: 120000, polling: 'raf' });
  await sleep(1500); const tool = await p.evaluate(() => { const o = window.__shell.hook().trace.options(); return [o.on, o.tool].join(' '); }); check('a tool picked as soon as the viewer is there stays', tool === 'true polygon', tool); await ctx.close();
}
check('no policy violations, and no request to the live DANDI API', csp.ok(), csp.summary()); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);

// Aligning two images that are open together by software (issue #654); align3d_test.mjs runs it with its archive and its pages. Three slides
// are made up: one, the same one turned, stretched, moved, and in another contrast, and one without tissue. First the way of a
// person: the button in the list, before and after, keep, drop, a link, and the tool in Run. Then the parts that need WebGPU, with the one
// that Chromium plays on the CPU: it finds the same transform as the CPU version, and a device that is lost in the middle ends on the CPU.
import { chromium } from 'playwright';
import { makeZarr } from './zarr_stores.mjs';

const [W, H] = [640, 520], rad = (5 * Math.PI) / 180;
/** from -1..1 in the first slide to -1..1 in the second one */
const T = [Math.cos(rad) * 1.03, -Math.sin(rad) * 0.98, 0.04, Math.sin(rad) * 1.03, Math.cos(rad) * 0.98, -0.03];
const D = T[0] * T[4] - T[1] * T[3], back = (X, Y) => [(T[4] * (X - T[2]) - T[1] * (Y - T[5])) / D, (T[0] * (Y - T[5]) - T[3] * (X - T[2])) / D];
function tissue(x, y) {
  const r = Math.hypot(x / 0.75, y / 0.68) + 0.05 * Math.sin(5 * Math.atan2(y, x) + 1); if (r > 1) return 0;
  const inner = r + 0.12 * Math.sin(9 * Math.atan2(y, x + 0.1)) * r < 0.7, grain = 0.08 * Math.sin(31 * x + 5 * Math.sin(7 * y)) * Math.cos(27 * y - 3 * x) + 0.05 * Math.sin(13 * x * y + 11 * x);
  return Math.hypot(x - 0.12, (y + 0.1) / 1.6) < 0.09 ? 0.1 : (inner ? 0.75 : 0.45) + grain;
}
const um = (n) => ({ name: n, type: 'space', unit: 'micrometer' });
const slide = (f) => makeZarr({ version: '0.5', axes: [{ name: 'c', type: 'channel' }, um('y'), um('x')], shape: [1, H, W], chunk: [1, 128, 128], dtype: 'uint16', scale: [1, 1, 1], levels: 2, value: ([, y, x]) => Math.round(9000 * Math.max(0, f((2 * x) / (W - 1) - 1, (2 * y) / (H - 1) - 1))) });
export const SLIDES = [
  ['first_FS.ome.zarr', slide(tissue)],
  ['second_FS.ome.zarr', slide((X, Y) => { const v = tissue(...back(X, Y)); return v && 1 - 0.8 * v; })],
  ['empty_FS.ome.zarr', slide((X, Y) => 0.5 + 0.002 * Math.sin(40 * X) * Math.sin(40 * Y))],
];
/** where the second slide lies: the farthest that a place of it is from where it belongs, in pixels of the first one */
const off = (m) => Math.max(...[[-0.6, -0.6], [0.6, -0.6], [0, 0], [-0.6, 0.6], [0.6, 0.6]].map(([X, Y]) => {
  const px = (v, n) => ((v + 1) * (n - 1)) / 2 + 0.5, q = [0.5, px(T[3] * X + T[4] * Y + T[5], H), px(T[0] * X + T[1] * Y + T[2], W)], at = m.map((r) => r[0] * q[0] + r[1] * q[1] + r[2] * q[2] + r[3]);
  return Math.hypot(at[1] - px(Y, H), at[2] - px(X, W));
}));

export async function alignAuto({ check, fresh, pick, up, shot, frame, url, archive }) {
  const lies = (p) => p.evaluate(() => { const v = window.__shell.current.image, b = v.beside[0]; return { how: b.how, by: b.hand && b.hand.by, matrix: b.matrix, layout: window.__shell.hook().core.viewer.layout.toJSON(), names: window.__shell.hook().core.layers().map((l) => l.name), rows: document.querySelector('#layerlist').innerText }; });
  const open = async (p, a, b) => { await p.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); await pick(p, a, b, 'on'); return up(p, a.replace('_FS', '')); };
  const done = (p) => p.waitForFunction(() => ['ala-keep', 'ala-close'].some((id) => { const e = document.getElementById(id); return e && !e.hidden && !document.getElementById('autoalign').hidden; }), null, { timeout: 90000 });
  const press = (p) => p.click('#layerlist li:nth-child(2) button:has-text("Align automatically")'), says = (p) => p.evaluate(() => [document.getElementById('ala-say').textContent, document.getElementById('ala-more').textContent]);
  /** nothing of the page lies over the bar: along its lines a press meets the bar itself */
  const clear = (p) => p.evaluate(() => { const b = document.getElementById('autoalign'), r = b.getBoundingClientRect(); let n = 0; for (let x = r.left + 8; x < r.right - 8; x += 24) for (let y = r.top + 6; y < r.bottom - 4; y += 12) if (!b.contains(document.elementFromPoint(x, y))) n++; return r.height > 40 && r.bottom <= innerHeight + 1 && n === 0; });
  const views = (p) => frame(p).evaluate(() => [...window.viewer.layerSpecification.subsets].map((s) => [...s.layerManager.managedLayers].filter((l) => l.visible).map((l) => l.name)));

  const A = await fresh(`${url}?app=annotate&sub=MITU01`); const U = await open(A, 'first_FS', 'second_FS'); await shot(A, 'auto_open'); if (U.fail || U.how?.length !== 1) return check('automatic: the two slides open', false, JSON.stringify(U)); const was = await lies(A);
  check('automatic: the slide starts off its place, and can be aligned by software', !U.fail && off(was.matrix) > 15 && /Align automatically/.test(was.rows), `${off(was.matrix)} ${U.rows}`);
  // Stop, while the worker is held back: a real click, so nothing may lie over the bar
  { await frame(A).evaluate(() => { window.__Worker = window.Worker; window.Worker = class extends EventTarget { postMessage() {} terminate() {} }; });
    await press(A); await A.waitForSelector('#ala-stop:visible', { timeout: 20000 }); await A.waitForTimeout(1000); await shot(A, 'auto_runs'); const line = await A.textContent('#ala-say'), over = await clear(A), hit = await A.click('#ala-stop', { timeout: 5000 }).then(() => true, () => false); await A.waitForTimeout(500); await frame(A).evaluate(() => { window.Worker = window.__Worker; }); const s = await lies(A);
    check('while it runs the bar is in sight, and Stop ends it with nothing changed', hit && over && /^(Aligning|Reading)/.test(line) && !(await A.isVisible('#autoalign')) && JSON.stringify(s.matrix) === JSON.stringify(was.matrix), `${hit} ${over} ${line}`); }
  await A.click('button[data-tool="freehand"]'); await press(A); await done(A); const said = await says(A); let v = await views(A); await A.waitForTimeout(1500); await shot(A, 'auto_found');
  check('before and after are side by side, each with both images', v.length === 2 && ['Before: ', 'After: '].every((t, i) => v[i].filter((n) => n.startsWith(t)).length === 2), JSON.stringify(v));
  check('the page says that software did it and nobody checked, how far it moved, and that it ran on the CPU', /^Fitted by software, not checked\./.test(said[0]) && /^Moved by up to \d+ .m, turned by [45]\.\d°/.test(said[1]) && /Ran on the CPU, without WebGPU, in [\d.]+ s\./.test(said[1]), said.join(' | '));
  // nothing is drawn on before and after, with the tool that was on or with a key
  { const box = await (await A.$('#ng')).boundingBox(), shapes = () => A.evaluate(() => { const t = window.__shell.hook().trace; return [t.shapes().length, t.hold('') ? 'drawing' : ''].join(); }), at = [box.x + box.width * 0.75, box.y + box.height / 2], had = await shapes();
    await A.mouse.move(...at); await A.mouse.down(); for (const [x, y] of [[60, 0], [60, 60], [0, 60], [0, 5]]) await A.mouse.move(at[0] + x, at[1] + y, { steps: 5 }); await A.mouse.up(); await A.waitForTimeout(1200); const drag = await shapes();
    await A.keyboard.press('p'); for (const [x, y] of [[0, 0], [60, 0], [60, 60]]) await A.mouse.click(at[0] + x, at[1] + y); await A.waitForTimeout(500); const keys = await shapes(); check('no tool draws on before and after', had === '0,' && drag === had && keys === had, [had, drag, keys].join(' | ')); }
  const mid = await lies(A), link = await A.evaluate(() => window.__shell.shareUrl()); check('nothing is changed yet', mid.how === was.how && JSON.stringify(mid.matrix) === JSON.stringify(was.matrix));
  await A.click('#ala-drop'); await A.waitForTimeout(1200); let r = await lies(A); check('"Drop it" leaves the image where it was, in one view', r.how === was.how && JSON.stringify([r.matrix, r.layout, r.names]) === JSON.stringify([was.matrix, was.layout, was.names]) && !(await A.isVisible('#autoalign')), JSON.stringify(r));
  const place = () => A.evaluate(() => { const c = window.__shell.hook().core, n = c.dimensionNames(), q = c.position(); return ['x', 'y'].map((k) => q[n.indexOf(k)].toFixed(1)).join(); }), spot = async () => { await A.evaluate(() => { const c = window.__shell.hook().core; c.moveTo({ x: 200.5, y: 300.5 }); }); return place(); };
  const looked = await spot(); await press(A); await done(A); await A.click('#ala-keep'); await A.waitForTimeout(2500); r = await lies(A); const kept = await place(); check('the view is where the person looked after "Keep it"', looked === '200.5,300.5' && kept === looked, `${looked} ${kept}`);
  check('"Keep it" lays the slide where it belongs, and the list says who did it', r.how === 'hand' && r.by === 'software' && off(r.matrix) < 2 && /fitted by software, not checked/.test(r.rows) && r.layout === 'xy', `${off(r.matrix)} px, ${JSON.stringify(r)}`); await shot(A, 'auto_kept');
  check('   and the tools are free again', await A.evaluate(() => !document.getElementById('hw-rail').inert && !document.body.classList.contains('hw-busy')));
  { const B = await fresh(await A.evaluate(() => window.__shell.shareUrl())), u = await up(B, 'first'), q = await lies(B); check('a link brings it back, still as made by software', !u.fail && q.by === 'software' && off(q.matrix) < 2 && /fitted by software, not checked/.test(q.rows), JSON.stringify([u.fail, q])); await B.context().close(); }
  { const B = await fresh(link), u = await up(B, 'first'), q = await lies(B); check('a link made while before and after were on screen shows the images as they were', !u.fail && q.how === was.how && q.layout === 'xy' && q.names.every((n) => !/Before|After/.test(n)), JSON.stringify(q)); await B.context().close(); }
  await A.click('#layerlist button:has-text("Back to the file")'); await A.waitForTimeout(1500); r = await lies(A); check('"Back to the file\'s place" takes it back', r.how === was.how && JSON.stringify(r.matrix) === JSON.stringify(was.matrix), JSON.stringify(r));

  // ---- the tool in Run is the same one
  await A.click('#hw-modeswitch button[data-mode="annotate"]'); await A.evaluate(() => document.querySelector('#hw-sidetabs [data-side="run"]').click());
  await A.waitForSelector('#hw-run-align:not([hidden])', { timeout: 15000 }).catch(() => {}); await shot(A, 'auto_run');
  check('Run offers it, with the image that stays and the one that moves', (await A.isVisible('#hw-run-align')) && /first/.test(await A.textContent('#hw-run-stays')) && /second/.test(await A.textContent('#hw-run-moves')) && !(await A.isVisible('#hw-run-label')), await A.textContent('#hw-run-align').catch(() => ''));
  await A.click('#hw-run-go'); await done(A); await shot(A, 'auto_run_found'); await A.click('#ala-keep'); await A.waitForTimeout(2500); r = await lies(A); check('   and it gives the same alignment', r.by === 'software' && off(r.matrix) < 2, `${off(r.matrix)}`); await A.context().close();

  // ---- "Align two images" from side by side: the two open on each other, Display works on the result, and the kept fit goes along on the way back
  const beside = async () => { const p = await fresh(`${url}?app=explore&sub=MITU01`); await p.waitForFunction(() => window.__shell && window.__modes, null, { timeout: 60000 }); await pick(p, 'first_FS', 'second_FS', 'beside'); await p.waitForFunction(() => { const c = window.__shell.current, q = window.__shell.hook(); return c && c.image && c.image.shape === 'sections' && q && q.ready && q.views && q.views.on; }, null, { timeout: 90000 }); await p.waitForSelector('#two-open:visible', { timeout: 15000 }); return p; };
  const stands = (p) => p.evaluate(() => { const v = window.__shell.current.image, q = window.__shell.hook().views; return { shape: v.shape, views: q && q.on ? q.info().views.length : 0, by: (v.planes || []).map((q) => (q.align && q.align.how) || ''), heads: [...document.getElementById('ng').contentDocument.querySelectorAll('.hwv-head')].some((e) => /fitted by software, not checked/.test(e.textContent)) }; });
  const copies = (p) => frame(p).evaluate(() => window.viewer.layerManager.managedLayers.filter((l) => /^After: /.test(l.name)).map((l) => l.layer.shaderControlState.toJSON() || {}));
  { const p = await beside(); await p.click('#two-open'); const names = await p.$$eval('#two-pop select', (l) => l.map((s) => [...s.options].map((x) => x.text))), chosen = await p.$$eval('#two-pop select', (l) => l.map((s) => s.value)); await shot(p, 'two_beside');
    check('side by side: "Align two images" lists both images, each once chosen', names.length === 2 && names.every((l) => l.length === 2 && /first/.test(l[0]) && /second/.test(l[1])) && chosen[0] !== chosen[1], JSON.stringify([names, chosen]));
    await p.selectOption('#two-moves', chosen[0]); check('   the same image twice cannot be aligned, and the page says why', (await p.isDisabled('#two-auto')) && /two different/.test(await p.textContent('#two-say'))); await p.selectOption('#two-moves', chosen[1]);
    await p.click('#two-auto'); await done(p); const s0 = await says(p); check('   the two open on each other, before and after', /^Fitted by software/.test(s0[0]) && (await views(p)).length === 2, s0.join(' | '));
    const c0 = await copies(p); await p.click('#ala-look-own'); await p.waitForSelector('#ci-gamma:visible', { timeout: 5000 }).catch(() => {}); const seen = await p.isVisible('#ci-gamma'), over = await clear(p);
    await p.evaluate(() => { const e = document.getElementById('ci-gamma'); e.value = '2'; e.dispatchEvent(new Event('input', { bubbles: true })); }); await p.waitForTimeout(1500); const c1 = await copies(p); await shot(p, 'two_display');
    check('   Display is there on the result, off the bar, and changes that image alone', seen && over && JSON.stringify(c0[0]) === JSON.stringify(c1[0]) && c1[1].gamma === 2, JSON.stringify([seen, over, c0, c1]));
    await p.click('#ala-colors'); await p.waitForTimeout(1500); const c2 = await copies(p); await p.click('#ala-colors'); await p.waitForTimeout(1500); const c3 = await copies(p); check('   "Own colors" takes green and magenta away and brings them back', !c2.some((c) => /^#(00ff00|ff00ff)$/.test(c.color)) && JSON.stringify(c3) === JSON.stringify(c1), JSON.stringify([c2, c3]));
    await p.click('#ala-keep'); await p.waitForTimeout(2500); const k = await lies(p); check('   it is kept where it belongs', k.by === 'software' && off(k.matrix) < 2, `${off(k.matrix)}`);
    await p.click('#two-back'); await p.waitForFunction(() => { const c = window.__shell.current, q = window.__shell.hook(); return !!(c && c.image && c.image.shape === 'sections' && q && q.views && q.views.on); }, null, { timeout: 60000 }).catch(() => {}); await p.waitForTimeout(2500); const b = await stands(p); await shot(p, 'two_back');
    check('   and the way back leads to side by side, with the fit, as made by software', b.shape === 'sections' && b.views === 2 && b.by[1] === 'software' && b.heads, JSON.stringify(b)); await p.context().close(); }
  { const p = await beside(); await p.click('#hw-modeswitch button[data-mode="annotate"]'); await p.evaluate(() => document.querySelector('#hw-sidetabs [data-side="run"]').click()); await p.waitForSelector('#hw-run-model:visible', { timeout: 15000 }).catch(() => {}); await p.waitForFunction(() => [...document.querySelectorAll('#hw-run-model option')].some((x) => x.value === 'align:images'), null, { timeout: 15000 }).catch(() => {}); await p.selectOption('#hw-run-model', 'align:images');
    await p.waitForSelector('#hw-run-align:not([hidden])', { timeout: 15000 }).catch(() => {}); const l = await p.$$eval('#hw-run-stays, #hw-run-moves', (q) => q.map((s) => [...s.options].map((x) => x.text))); await shot(p, 'run_beside'); check('Run lists the images that are side by side, with which one moves', l.length === 2 && l.every((q) => q.length === 2 && /first/.test(q[0]) && /second/.test(q[1])), JSON.stringify(l));
    await p.click('#hw-run-go'); await done(p); const s1 = await says(p); check('   and aligns them', /^Fitted by software/.test(s1[0]), s1.join(' | ')); await p.context().close(); }

  // ---- pressed at once, while the viewer still waits for the files: the page says so, and starts by itself
  const early = async () => { let open, held = 0; const gate = new Promise((r) => { open = r; }), p = await fresh('about:blank'); await p.context().route(/dandiarchive/, async (r) => { if (r.request().frame() !== p.mainFrame()) { held++; await gate; } await r.fallback(); }); await p.goto(link); await p.waitForSelector('#layerlist button:has-text("Align automatically")', { timeout: 60000 }); return { p, open, held: () => held }; };
  { const { p, open: go, held } = await early(); await press(p); await p.waitForTimeout(700); const w = await says(p), seen = await p.isVisible('#ala-stop'); await shot(p, 'auto_early'); await p.click('#ala-stop', { timeout: 5000 }).catch(() => {}); const gone = !(await p.isVisible('#autoalign')); await press(p); await p.waitForTimeout(300); go(); await done(p); const f = await says(p);
    check('pressed while the images load: the bar is there at once and says that it waits, Stop ends that, and it starts by itself', held() > 0 && seen && /^Waiting until the images are loaded/.test(w[0]) && gone && /^Fitted by software/.test(f[0]), JSON.stringify([held(), seen, w, gone, f])); await p.context().close(); }
  { // Annotate says how its tool works in the same line, before the press or after it: the page still says that it waits
    const { p, open: go } = await early(), told = (re, no = false) => p.waitForFunction(([q, n]) => { const e = document.getElementById('told'); return new RegExp(q).test(e.hidden ? '' : e.textContent) !== n; }, [re, no], { timeout: 10000 }).then(() => true, () => false), WAIT = '^The images are still loading';
    const tool = () => p.evaluate(() => { const e = document.getElementById('told'); e.hidden = false; e.dataset.kind = 'tool'; e.textContent = 'Click a shape to select it.'; });
    await tool(); await p.click('#layerlist li:nth-child(2) button:text-is("Align…")'); const before = await told(WAIT); await tool(); const after = await told(WAIT), w = await p.textContent('#told'); await shot(p, 'auto_early_hand'); go(); const on = await p.waitForFunction(() => document.body.classList.contains('hw-align3d'), null, { timeout: 60000 }).then(() => true, () => false); const gone = await told(WAIT, true);
    check('   by hand it waits as well, says so, and starts', before && after && on && gone, `${before} ${after} ${w} | ${on} ${gone}`); await p.context().close(); }
  { const { p, open: go } = await early(); await p.click('#hw-modeswitch button[data-mode="annotate"]').catch(() => {}); await p.evaluate(() => document.querySelector('#hw-sidetabs [data-side="run"]').click()); await p.waitForSelector('#hw-run-align:not([hidden])', { timeout: 15000 }).catch(() => {}); await p.click('#hw-run-go', { timeout: 5000 }).catch((e) => check('   Run can be pressed', false, e.message)); await p.waitForTimeout(700); const w = await says(p); await shot(p, 'auto_early_run'); go(); await done(p).catch(() => {}); const f = await says(p);
    check('   and the tool in Run', /^Waiting until/.test(w[0]) && /^Fitted by software/.test(f[0]), JSON.stringify([w, f])); await p.context().close(); }

  // ---- a slide with nothing on it
  const N = await fresh(`${url}?app=annotate&sub=MITU01`); await open(N, 'first_FS', 'empty_FS'); const n0 = await lies(N); await press(N); await done(N); const no = await says(N), n1 = await lies(N); await shot(N, 'auto_no'); check('a refusal is in sight as a whole', await clear(N));
  check('a fit that is not plausible is not offered, and nothing is changed', /Nothing was changed\.$/.test(no[0]) && !(await N.isVisible('#ala-keep')) && n1.how === n0.how && JSON.stringify(n1.matrix) === JSON.stringify(n0.matrix) && (await views(N)).length < 2, no.join(' | ')); check('   and its bar can be closed', await N.click('#ala-close', { timeout: 5000 }).then(() => true, () => false) && !(await N.isVisible('#autoalign'))); await N.context().close();

  // ---- WebGPU, played by the CPU
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } }); await archive(ctx); const G = await ctx.newPage(); G.on('pageerror', (e) => check('page error', false, e.message)); await G.goto(`${url}?app=annotate&sub=MITU01`); await open(G, 'first_FS', 'second_FS');
  /** the last fit of the page, with `test` for the worker */
  const fit = async (test) => { await frame(G).evaluate((t) => { window.__hwNg.alignTest = t; }, test); await press(G); await done(G); const s = await says(G), l = await frame(G).evaluate(() => window.__hwNg.autoAlign.last); await G.click('#ala-drop').catch(() => {}); await G.waitForTimeout(800); return { ...l, said: s }; };
  const cpu = await fit({ cpu: true }), gpu = await fit({ software: true }), lost = await fit({ software: true, lose: true }), slow = await fit(undefined);
  const px = (a, b) => Math.max(...[-1, 1].flatMap((X) => [-1, 1].map((Y) => Math.hypot(((a[0] - b[0]) * X + (a[1] - b[1]) * Y + a[2] - b[2]) * W / 2, ((a[3] - b[3]) * X + (a[4] - b[4]) * Y + a[5] - b[5]) * H / 2))));
  check('WebGPU does the fit, and the page says so', gpu.on === 'gpu' && /Ran with WebGPU in [\d.]+ s\./.test(gpu.said[1]), JSON.stringify([gpu.on, gpu.why, gpu.said]));
  check('it finds the transform of the CPU version, within half a pixel at the corners', cpu.on === 'cpu' && px(cpu.found, gpu.found) < 0.5, `${px(cpu.found, gpu.found)} px`);
  check('a GPU that is lost in the middle: the CPU does it, with the same result, and the page says so', lost.on === 'cpu' && px(lost.found, cpu.found) < 1e-6 && /Ran on the CPU, without WebGPU/.test(lost.said[1]) && /destroy|lost/i.test(lost.why), JSON.stringify([lost.on, lost.why, lost.said]));
  check('a GPU that the CPU plays is not used', slow.on === 'cpu' && /no WebGPU/.test(slow.why), JSON.stringify([slow.on, slow.why])); await browser.close();
}

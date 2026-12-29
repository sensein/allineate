// The comment field of a review, clicked just after the page went on (#436). The page goes on by itself after R, and until the next picture is
// there a click on the comment is about the structure that was just answered: the cursor goes in, no letter is an answer, and nothing lands on
// the next structure. The test holds the picture back itself: the viewer draws nothing until it is let go. The example set is read from the
// archive. Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { recordedLists } from './archive_lists.mjs';   // no list of files is asked of the archive (#414)
const PORT = +(process.env.PORT || 8471), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url)), t0 = Date.now();
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 400) : '') + ` [${((Date.now() - t0) / 1000).toFixed(0)} s]`); };
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
recordedLists(browser);
const p = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage(); p.on('pageerror', (e) => check('page error', false, e.message));
const state = () => p.evaluate(() => { const s = window.__modes.structures.state, by = s.answers?.by ?? {}; return { chosen: s.chosen, ready: s.ready, by: Object.fromEntries(Object.entries(by).map(([k, a]) => [k, [a.name, a.outline, a.comment]])) }; });
const ready = (id) => p.waitForFunction((k) => { const s = window.__modes.structures.state; return s.ready && (!k || s.chosen === k); }, id, { timeout: 90000 }).then(() => true, () => false);
const on = (id) => p.waitForFunction((k) => window.__modes.structures.state.chosen === k, id, { timeout: 10000 }).then(() => true, () => false);
/** the viewer draws nothing more, so no picture of another structure comes; go(): it draws what it owes, and goes on as before */
const hold = () => p.evaluate(() => { const w = document.getElementById('ng').contentWindow, real = w.requestAnimationFrame, owed = []; w.requestAnimationFrame = (f) => owed.push(f);
  window.__go = () => { w.requestAnimationFrame = real; for (const f of owed) real.call(w, f); }; });
const go = () => p.evaluate(() => window.__go());
/** a real press at the place of the field, whether it is on or off */
const clickComment = async () => { const r = await p.locator('#hw-set-comment').boundingBox(); await p.mouse.click(r.x + r.width / 2, r.y + r.height / 2); };
const field = () => p.evaluate(() => { const c = document.getElementById('hw-set-comment'); return { text: c.value, cursor: document.activeElement === c, off: c.disabled, label: document.querySelector('label[for="hw-set-comment"]').textContent, asks: document.getElementById('hw-q-name').textContent }; });

await p.goto(`http://127.0.0.1:${PORT}/?review=example`); await p.waitForSelector('#hw-card-start', { timeout: 60000 }); await p.fill('#hw-set-name', 'Ann'); await p.click('#hw-card-start'); await ready('granule');

// ---- a click that comes too late: the page has gone on, and the next picture is not there
await hold(); const t = Date.now(); await p.keyboard.press('r'); const went = await on('polymorphic'), ms = Date.now() - t; let s = await state();
check('after R the page goes on at once, and takes no answer before there is a picture', went && ms < 1500 && !s.ready, `${ms} ms ${JSON.stringify(s)}`);
await clickComment(); await p.keyboard.type('wrong on the left, '); let f = await field(); await p.screenshot({ path: path.join(SHOTS, 'review_comment_late.png') });
check('a click on the comment is not lost: the cursor is in the field, and the letters too', f.cursor && f.text === 'wrong on the left, ', JSON.stringify(f));
check('the question and the line above the field name the structure that was just answered', /granule cell layer/.test(f.asks) && /^Comment on ".*granule cell layer"/.test(f.label), JSON.stringify([f.asks, f.label]));
await go(); await ready(null); await p.keyboard.type('or not there'); await p.waitForTimeout(300); s = await state();
check('when the picture comes the letters are still a comment on that structure', s.chosen === 'granule' && s.by.granule?.join('|') === 'right|right|wrong on the left, or not there', JSON.stringify(s));
check('and the next structure has no answer and no comment', !s.by.polymorphic && !s.by.band && !s.by.vessel, JSON.stringify(s.by));

// ---- the next picture has just come: nobody has seen it yet
await p.keyboard.press('Escape'); await p.keyboard.press('r'); await on('polymorphic');
const just = await p.evaluate(async () => { const m = window.__modes.structures; while (!m.state.ready) await new Promise((r) => setTimeout(r, 10)); document.getElementById('hw-set-comment').focus(); return m.state.chosen; });
check('a click in the moment when the picture comes is about the structure before, too', just === 'granule', just);

// ---- who has answered the next one, too, writes about that one
await p.keyboard.press('Escape'); await ready('granule'); await p.keyboard.press('r'); await ready('polymorphic'); await p.keyboard.press('r'); await clickComment(); s = await state();
check('after two quick answers a click is about the second', s.chosen === 'polymorphic' && s.by.polymorphic?.join('|') === 'right|right|', JSON.stringify(s));

// ---- who does not click answers with the keys as before, and who has seen the next one writes about that one
await p.keyboard.press('Escape'); await ready('polymorphic'); await hold(); await p.keyboard.press('r'); await on('band'); await go(); await ready('band'); await p.keyboard.press('g'); s = await state();
check('without a click the keys are answers, on the structure on the screen', s.by.polymorphic?.join('|') === 'right|right|' && s.by.band?.join('|') === '|right|', JSON.stringify(s));
await p.waitForTimeout(1300); await clickComment(); await p.keyboard.type('seen'); s = await state(); f = await field();
check('a comment after a look at the next structure is about that one', s.chosen === 'band' && s.by.band?.join('|') === '|right|seen' && /fimbria/.test(f.label), JSON.stringify([s, f.label]));

// ---- a structure that the person chose: the comment is about it, also before its picture is there
await p.keyboard.press('Escape'); await hold(); await p.click('#hw-set-list button[data-id="polymorphic"]'); await on('polymorphic'); await clickComment(); await p.keyboard.type('chosen by me'); f = await field(); await go(); await ready('polymorphic'); s = await state();
check('a structure picked in the list keeps the comment that is typed before its picture is there', f.cursor && s.chosen === 'polymorphic' && s.by.polymorphic?.join('|') === 'right|right|chosen by me' && s.by.band?.[2] === 'seen', JSON.stringify([s, f]));

await browser.close(); srv.kill(); console.log(fails ? `${fails} checks failed` : `all checks passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(fails ? 1 : 0);

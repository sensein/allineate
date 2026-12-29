// Comments on a shape (issue #462): threads with replies in the panel of Annotate, undo, what is typed stays, the project file and its notice,
// a second person's comments on the same shapes, "Add only the comments", and the scale bar in sight all the time, also on a tablet while one
// writes. Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../../packages/app/site/project.js';
import { act, threadsOf } from '../../packages/app/site/comments.js';
import { recordedLists } from './archive_lists.mjs';   // no list of files is asked of the archive (#414)
const PORT = +(process.env.PORT || 8471), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 500) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
recordedLists(browser);

async function person(name, viewport = { width: 1440, height: 900 }, touch = false) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, acceptDownloads: true }), p = await ctx.newPage();
  p.on('pageerror', (e) => check(`${name || 'no name'}: page error`, false, e.message)); p.on('dialog', (d) => d.accept());
  await ctx.addInitScript((n) => { try { if (n) sessionStorage.setItem('hw-annotator', n); } catch { /* a frame without storage */ } }, name);
  await p.goto(`http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01`);
  await p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 });
  return p;
}
const until = (p, f, a, timeout = 30000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
const T = (p, f) => p.evaluate(`(() => { const t = window.__shell.hook().trace; return ${f}; })()`);
/** two shapes on the plane on screen: an open line and a closed outline without fill (neither needs Python) */
const draw = (p) => p.evaluate(async () => {
  const h = window.__shell.hook(), c = h.core.position(), n = Object.keys(h.core.state().dimensions), ix = n.indexOf('x'), iy = n.indexOf('y');
  const to = (l) => l.map(([x, y]) => { const q = [...c]; q[ix] += x; q[iy] += y; return q; });
  await h.trace.trace(to([[-600, -300], [-100, -400], [-100, 200], [-500, 300]]), 'z', { mode: 'add' }, { kind: 'polygon', fill: false });
  await h.trace.trace(to([[200, -300], [500, 0], [300, 400]]), 'z', { mode: 'add' }, { kind: 'line' });
  return h.trace.shapes().map((s) => s.id);
});
const row = (id) => `#regions-list li[data-id="${id}"] .region-go`;
const pick = async (p, id) => { await p.click(row(id)); return until(p, (x) => document.getElementById('hw-shape').dataset.id === x && !document.getElementById('hw-one').hidden, id); };
const NEW = '#hw-comment-new textarea';
const write = async (p, text, at = NEW) => { await p.click(at); await p.keyboard.type(text); };
const said = (p) => p.$$eval('#hw-threads .hw-said', (l) => l.map((e) => [e.querySelector('b')?.textContent ?? '', e.querySelector('p')?.textContent ?? e.textContent.replace(/^(Comment deleted[^,]*), .*$/s, '$1'), e.classList.contains('re') ? 're' : ''].join('|')));
const hasSaid = (p, list) => until(p, (want) => [...document.querySelectorAll('#hw-threads .hw-said')].map((e) => [e.querySelector('b')?.textContent ?? '', e.querySelector('p')?.textContent ?? e.textContent.replace(/^(Comment deleted[^,]*), .*$/s, '$1'), e.classList.contains('re') ? 're' : ''].join('|')).join('\n') === want, list.join('\n'), 10000);
/** the scale bar is on the image, inside the window, and says a length */
const scale = (p) => p.evaluate(() => { const e = document.getElementById('hw-scale'), r = e && e.getBoundingClientRect(), m = document.querySelector('main').getBoundingClientRect(); return { ok: !!r && r.width > 10 && /\d.*m$/.test(e.textContent.trim()) && r.top >= m.top && r.bottom <= Math.min(m.bottom, innerHeight) && r.left >= 0 && r.right <= innerWidth, text: e && e.textContent, main: Math.round(m.height) }; });
const save = async (p, press = () => p.click('#hw-save-project')) => {
  const got = p.waitForEvent('download', { timeout: 120000 }).catch(() => null); await press();
  await until(p, () => !window.__project.busy || !!document.querySelector('dialog[open]'), null, 60000);
  const ask = await p.evaluate(() => document.querySelector('#names-dialog[open]')?.innerText ?? ''); if (ask) await p.click('#names-dialog-save');
  const d = await got, bytes = d && new Uint8Array(fs.readFileSync(await d.path())), file = bytes && await readProject(bytes);
  return { ask, bytes, text: file ? file.labels[0].text : '', whole: file ? JSON.stringify(file) + file.labels.map((l) => l.text).join() : '', records: file ? file.labels[0].doc.annotations.flatMap((a) => a.properties.records || []) : [] };
};
const give = async (p, id, bytes) => { await p.evaluate(() => { window.__project.last && (window.__project.last.old = true); }); await p.setInputFiles(id, { name: 'from-a-colleague.allineate.zip', mimeType: 'application/zip', buffer: Buffer.from(bytes) }); return until(p, () => window.__project.last && !window.__project.last.old && !window.__project.busy, null, 180000); };

// ---- one person: write, reply, edit, resolve, delete, undo
const a = await person('Ana'), [one, two] = await draw(a);
check('a shape opens its box, and under it the place for a comment', await pick(a, one) && await a.isVisible(NEW) && await a.isHidden('#hw-tabs'), await a.textContent('#hw-one'));
check('without comments the list has neither a count nor the button for them', !(await a.$('.region-talk')) && await a.isHidden('#regions-show button[data-show="open"]'));
await write(a, 'Fits here? <img src=x onerror=alert(1)>'); await a.keyboard.press('Enter'); await a.keyboard.type('Second line, with f, p, 1 and h.');
const FIRST = 'You|Fits here? <img src=x onerror=alert(1)>\nSecond line, with f, p, 1 and h.|';
{ const o = await T(a, '[t.options().tool, t.selection().id].join()'); check('letters and Enter in the field are text, and no tool or shape changes', o === `edit,${one}`, o); }
await a.keyboard.press('Control+Enter');
check('Ctrl+Enter sends it, and it is shown as text, never as a part of the page', await hasSaid(a, [FIRST]) && !(await a.$('#hw-threads img')), JSON.stringify(await said(a)));
check('the row counts it, and the button for shapes with open comments is there', await until(a, () => document.querySelector('.region-talk.open')?.textContent === '1' && document.querySelector('#regions-show button[data-show="open"]').textContent === '1', null, 5000));
{ const n = await T(a, 't.refreshes'); await a.click('[data-talk="reply"]'); await a.keyboard.type('Yes.'); await a.click('.hw-thread [data-talk="send"]'); check('a reply stands under it, and the image is not drawn again for it', await hasSaid(a, [FIRST, 'You|Yes.|re']) && (await T(a, 't.refreshes')) === n, JSON.stringify(await said(a))); }
await a.click('.hw-said.re [data-talk="menu"]'); await a.click('[data-talk="edit"]'); await a.keyboard.press('End'); await a.keyboard.type(' Moved.'); await a.click('.hw-thread [data-talk="send"]');
check('an edit replaces the text and says so', await hasSaid(a, [FIRST, 'You|Yes. Moved.|re']) && /edited/.test(await a.textContent('.hw-said.re')), JSON.stringify(await said(a)));
await a.click('[data-talk="resolve"]'); check('a resolved thread folds to one line, and is not counted as open', await until(a, () => !document.querySelector('.hw-said') && /^Resolved: Fits here/.test(document.querySelector('.hw-fold').textContent) && !document.querySelector('.region-talk.open') && document.querySelector('.region-talk').textContent === '2', null, 5000));
await a.click('.hw-fold'); await a.click('[data-talk="again"]'); check('it can be opened again', await until(a, () => !!document.querySelector('[data-talk="reply"]') && !!document.querySelector('.region-talk.open'), null, 5000));
await a.click('.hw-said:not(.re) [data-talk="menu"]'); check('at "Delete" the page says what others still have', /Copies that others have show the text until they take in your update\. Names are not checked/.test(await a.textContent('.hw-said:not(.re)'))); await a.click('[data-talk="delete"]'); check('a deleted comment with replies keeps its place, without its text', await hasSaid(a, ['|Comment deleted by you|', 'You|Yes. Moved.|re']), JSON.stringify(await said(a)));
await a.click('#told button:has-text("Undo")'); check('Undo on the image brings it back', await hasSaid(a, [FIRST, 'You|Yes. Moved.|re']), JSON.stringify(await said(a)));
// what is typed stays while one looks at another shape, and Escape leaves the shape selected
await write(a, 'Not sent yet'); await a.keyboard.press('Escape'); check('Escape leaves the field, not the shape', (await T(a, 't.selection()?.id')) === one && (await a.evaluate(() => document.activeElement.tagName)) !== 'TEXTAREA');
await pick(a, two); check('another shape has a place of its own', (await a.inputValue(NEW)) === ''); await pick(a, one); check('and the text that was begun is there again', (await a.inputValue(NEW)) === 'Not sent yet', await a.inputValue(NEW));
{ const s = await scale(a); check('the scale bar is in sight while one writes', s.ok, JSON.stringify(s)); } await a.click(NEW); await a.screenshot({ path: path.join(SHOTS, 'comments_laptop.png') });
await a.click('#regions-show button[data-show="open"]'); check('the button leaves only the shapes with open comments', (await a.$$eval('#regions-list li[data-id]', (l) => l.map((e) => e.dataset.id).join())) === one); await a.click('#regions-show button[data-show="all"]');

// ---- the project file: said first, and nothing is lost on the way to a second person
const first = await save(a); check('before the first file with comments the page says that they are in it', /2 comments on 1 shape: free text, as written/.test(first.ask), first.ask);
check('the file has the records, with the name', first.records.filter((r) => r.kind === 'comment.add').length === 2 && first.records.every((r) => r.by === 'Ana') && !/Not sent yet/.test(first.text), JSON.stringify(first.records));
check('and a comment that was not sent is named', /not in the file\. Send it/.test(await a.textContent('#told')), await a.textContent('#told')); check('nothing is unsaved then', (await T(a, 't.unsaved()')) === null);
await a.click('#hw-comment-new [data-talk="cancel"]').catch(async () => { await a.click(NEW); await a.click('#hw-comment-new [data-talk="cancel"]'); }); check('Cancel empties the field', (await a.inputValue(NEW)) === '');
const b = await person(''); check('a second person opens the file', await give(b, '#proj-load', first.bytes) && await b.waitForSelector(row(one), { timeout: 120000 }).then(() => true, () => false), await b.textContent('#proj-status')); await pick(b, one);
check('and reads the comments with the name of their writer', await hasSaid(b, ['Ana|' + FIRST.slice(4), 'Ana|Yes. Moved.|re']) && !(await b.$('[data-talk="menu"]')), JSON.stringify(await said(b)));
await b.click('[data-talk="reply"]'); await b.keyboard.type('I agree.'); await b.keyboard.press('Control+Enter'); await pick(b, two); await write(b, 'And this one?'); await b.click('#hw-comment-new [data-talk="send"]'); check('comments can be put on shapes of a file', await hasSaid(b, ['You|And this one?|']), JSON.stringify(await said(b)));
{ const got = b.waitForEvent('download', { timeout: 120000 }); await b.click('#hw-save-project'); await b.waitForSelector('#who[open]', { timeout: 30000 }); await b.fill('#who-name', 'Ben'); await b.click('#who button[value="save"]'); await b.waitForSelector('#names-dialog[open]', { timeout: 60000 }); await b.click('#names-dialog-save'); const d = await got; b.file = new Uint8Array(fs.readFileSync(await d.path())); }
const theirs = await readProject(b.file), all = theirs.labels[0].doc.annotations; check('the name that is asked for at the first save is on the comments, and the shapes are as they were', all.flatMap((x) => (x.properties.records || []).filter((r) => r.by === 'Ben')).length === 2 && JSON.stringify(all.map((x) => x.geometry)) === JSON.stringify((await readProject(first.bytes)).labels[0].doc.annotations.map((x) => x.geometry)), JSON.stringify(all.map((x) => x.properties.records)));

/** "Add only the comments": what the page asks before, and then `press`; '' when it asks nothing */
const add = async (p, bytes, press = 'add', name = 'from-a-colleague.allineate.zip') => {
  await p.evaluate(() => { window.__project.last && (window.__project.last.old = true); }); await p.setInputFiles('#trace-comments', { name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
  await until(p, () => !!document.querySelector('#comments-dialog[open]') || (window.__project.last && !window.__project.last.old && !window.__project.busy), null, 60000);
  const ask = await p.evaluate(() => document.querySelector('#comments-dialog[open]')?.innerText ?? ''); if (ask) await p.click(`#comments-dialog-${press}`); await until(p, () => !window.__project.busy, null, 60000); return ask;
};
// ---- "Add only the comments": the first person goes on meanwhile, and takes only what was said
await write(a, 'Meanwhile.'); await a.keyboard.press('Control+Enter'); await until(a, () => document.querySelectorAll('.hw-said').length === 3, null, 5000); const steps = await T(a, 't.shapes().length');
{ const ask = await add(a, b.file, 'cancel'); check('the page says first what comes, and from whom; "Cancel" adds nothing', /New: 2 comments\. Written by: Ben \(2\)/.test(ask) && !/Changed|Deleted/.test(ask) && await hasSaid(a, [FIRST, 'You|Yes. Moved.|re', 'You|Meanwhile.|']) && /Nothing was added/.test(await a.textContent('#told')), ask); }
await add(a, b.file); check('only the comments come in, each once, onto the same shapes', await hasSaid(a, [FIRST, 'You|Yes. Moved.|re', 'Ben|I agree.|re', 'You|Meanwhile.|']) && (await T(a, 't.shapes().length')) === steps && /New: 2 comments on 2 shapes/.test(await a.textContent('#told')), JSON.stringify([await said(a), await a.textContent('#told')]));
{ const ask = await add(a, b.file); check('a second time nothing is asked', ask === '', ask); } check('... nothing changes, and the page says so', /No new comments in this file/.test(await a.textContent('#told')), await a.textContent('#told'));
await a.click('#hw-rail #trace-undo'); check('and one Undo takes them away again', await hasSaid(a, [FIRST, 'You|Yes. Moved.|re', 'You|Meanwhile.|']), JSON.stringify(await said(a)));
{ await a.evaluate(() => document.getElementById('trace-export').click()); await a.waitForSelector('#export-dialog[open]', { timeout: 120000 }); const t = await a.innerText('#export-dialog'); check('the notice of a label file says it, too', /3 comments on 1 shape: free text, as written/.test(t), t); const got = a.waitForEvent('download'); await a.click('#export-dialog-omit'); const text = fs.readFileSync(await (await got).path(), 'utf8'); check('"Omit my current name" leaves the texts and takes the name off', /Meanwhile\./.test(text) && !/"Ana"/.test(text)); }

// a file that changes one comment, deletes one and has one of a person whose typed name is "You"; then one with too many
{ const got = a.waitForEvent('download'); await a.evaluate(() => document.getElementById('trace-export').click()); await a.waitForSelector('#export-dialog[open]', { timeout: 120000 }); await a.click('#export-dialog .sh-actions button'); const doc = JSON.parse(fs.readFileSync(await (await got).path(), 'utf8'));
  const its = doc.annotations.find((x) => x.id === one).properties, was = its.records, of = (t) => threadsOf(was).flatMap((x) => [x.head, ...x.replies]).find((c) => c.text === t).id, before = await said(a), file = (records) => { its.records = records; return JSON.stringify(doc); };
  let l = act(was, one, 'Ben', { op: 'edit', of: of('Meanwhile.'), text: 'Not at all.' }); l = act(l, one, 'Ben', { op: 'delete', of: of('Yes. Moved.') }); l = act(l, one, 'You', { op: 'add', text: 'Who?' });
  const ask = await add(a, file(l), 'add', 'changed.json'); check('changed and deleted comments are counted with their writers before the person says yes', /New: 1 comment\. Written by: You/.test(ask) && /Changed: 1 comment\. Written by: Ana/.test(ask) && /Deleted by another person: 1 comment\. Written by: Ana/.test(ask), ask);
  const now = JSON.stringify(await said(a)), told = await a.textContent('#told'); check('... and after it', /Changed: 1\. Deleted: 1\./.test(told), told);
  const old = await a.$$eval('.hw-was', (x) => x.map((e) => e.textContent).join(' / ')); check('the earlier texts stay under them', /Meanwhile\./.test(old) && /Yes\. Moved\./.test(old) && /Not at all\./.test(now), JSON.stringify([old, now]));
  check('an edit by another person says who', await a.$$eval('.hw-said .note', (x) => x.some((e) => e.textContent === 'edited by Ben')));
  check('a person who typed "You" as a name is not shown as the reader', /\u201cYou\u201d \(name\)/.test(now), now); await a.screenshot({ path: path.join(SHOTS, 'comments_changed.png') });
  await a.click('.hw-said.gone summary'); await a.click('.hw-said.gone [data-talk="forget"]'); check('an earlier text can be removed', await until(a, () => ![...document.querySelectorAll('.hw-was')].some((e) => /Yes\. Moved\./.test(e.textContent)), null, 5000), await a.textContent('#hw-threads'));
  await a.click('#hw-rail #trace-undo'); await a.click('#hw-rail #trace-undo'); check('Undo brings all back as it was', await hasSaid(a, before), JSON.stringify(await said(a)));
  let many = []; for (let i = 0; i < 200; i++) many = act(many, one, 'Ben', { op: 'add', text: `old ${i}` }, { now: Date.UTC(2020, 0, 1) + i });
  const none = await add(a, file(many), 'add', 'many.json'), box = await a.evaluate(() => document.body.innerText); check('a file with too many comments is refused in plain words, and nobody loses one', none === '' && /more than 200 comments/.test(box) && /nothing was added/.test(box) && JSON.stringify(await said(a)) === JSON.stringify(before), JSON.stringify([none, box.match(/With this file[^\n]*/)?.[0], await said(a)])); }

// two people: Ana changes and deletes a comment that Ben has. Its texts go from his copy, too, and his file never brings them back
{ await pick(b, one); const S = /Meanwhile|Later on/; await add(b, (await save(a)).bytes); const has = async (p) => S.test(await p.textContent('#hw-threads')), last = (x) => a.click(`.hw-thread:last-child [data-talk="${x}"]`);
  check('Ben has the comment', await has(b)); await last('menu'); await last('edit'); await a.keyboard.press('Control+A'); await a.keyboard.type('Later on.'); await last('send'); await add(b, (await save(a)).bytes);
  check('... and its earlier text after the edit', /Later on\./.test(await b.textContent('#hw-threads')) && /Meanwhile\./.test(await b.textContent('.hw-was'))); const bens = (await save(b)).bytes;
  await last('menu'); await last('delete'); const mine = await said(a), hers = await save(a); check('Ana deletes it: her page and her file have none of its texts', !(await has(a)) && !S.test(hers.whole) && mine.at(-1) === '|Comment deleted by you|', JSON.stringify(mine));
  await add(a, bens); check('the comments of Ben, who still has it, do not bring it back', !(await has(a)) && !S.test((await save(a)).whole), JSON.stringify(await said(a)));
  { const f = hers.records, gone = f.findLast((r) => r.kind === 'comment.delete'), it = f.find((r) => r.id === gone.of), doc = (await readProject(hers.bytes)).labels[0].doc; const props = doc.annotations.find((x) => x.id === one).properties;
    props.records = [...f.filter((r) => r !== it), { ...it, by: 'Zed' }, { ...it, kind: 'comment.was', of: it.id, text: 'Later on.' }]; const q = await add(a, JSON.stringify(doc), 'add', 'by-hand.json'); check('a file changed by hand (another name, and the old text) does not either', q === '' && !(await has(a)) && !S.test((await save(a)).whole), JSON.stringify([q, await said(a)])); }
  const ask = await add(b, hers.bytes); check('Ben is told whose comment goes', /Deleted under the writer's name, or without a name: 1 comment\. Written by: Ana\. The text goes here, too\. Names are not checked/.test(ask), ask);
  const his = await save(b); check('then the texts are gone from his page and his file, and the page says who deleted it', !(await has(b)) && !S.test(his.whole) && /"own":true/.test(his.whole.replace(/[\s\\]/g, '')) && (await said(b)).includes('|Comment deleted by Ana|'), JSON.stringify(await said(b))); await b.screenshot({ path: path.join(SHOTS, 'comments_deleted.png') });
  check('... and nothing comes back to Ana', (await add(a, his.bytes)) === '' || !(await has(a)), JSON.stringify(await said(a))); }
await a.context().close(); await b.context().close();

// ---- tablets: two tabs, and while one writes the image with its scale bar stays in sight
for (const [size, viewport] of [['a tall tablet', { width: 834, height: 1194 }], ['a wide tablet', { width: 1194, height: 834 }]]) {
  const p = await person('Ana', viewport, true), [id] = await draw(p); await pick(p, id);
  check(`${size}: a shape without comments opens with its name`, await p.isVisible('#hw-name') && await p.isHidden(NEW));
  await p.tap('#hw-tab-talk'); check(`${size}: the other tab has the comments`, await p.isVisible(NEW) && await p.isHidden('#hw-name'));
  await p.tap(NEW); await p.keyboard.type('On a tablet'); await sleep(700); await p.evaluate(() => document.body.style.setProperty('--hw-kb', '360px')); await sleep(700);   // the keyboard of a tablet covers the lower part; a test has none
  const s = await scale(p), f = await p.evaluate(() => { const t = document.querySelector('#hw-comment-new textarea').getBoundingClientRect(), b = document.querySelector('#hw-comment-new [data-talk="send"]').getBoundingClientRect(); return [t.top > 0, b.bottom <= innerHeight - 360, Math.round(b.bottom), b.height].join(); });
  await p.screenshot({ path: path.join(SHOTS, `comments_${viewport.width}.png`) }); check(`${size}: above the keyboard there are the image, its scale bar, the text and its button`, s.ok && s.main > 120 && /^true,true/.test(f), JSON.stringify([s, f]));
  await p.tap('#hw-comment-new [data-talk="send"]'); check(`${size}: it is sent, and the list is there again`, await hasSaid(p, ['You|On a tablet|']) && await until(p, () => !document.body.classList.contains('hw-writing') && document.getElementById('regionspanel').getClientRects().length > 0, null, 5000));
  const small = await p.$$eval('#hw-one button', (l) => l.filter((e) => e.getClientRects().length && (e.offsetHeight < 43 || e.offsetWidth < 43)).map((e) => `${e.textContent} ${e.offsetWidth}x${e.offsetHeight}`)); check(`${size}: every button is large enough for a finger`, !small.length, small.join());
  await p.context().close();
}

console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);

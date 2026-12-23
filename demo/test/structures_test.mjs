// The review of labeled structures (issue #288), end to end with the example set, as a person who gets a link uses it: read the first
// screen, look, answer with keys and buttons, name something else, come back after a reload, save the file. Checks where an outline is
// on screen, what the file says was on screen, that the maker's notes are not in the page before the answers, that a set from somebody
// else is only ever text, and that nothing is sent anywhere. The lists of terms are small stand-ins (the site's own need the network).
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path'; import { createHash } from 'crypto';
import { watchCsp } from './csp_watch.mjs';
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8463), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const TERMS = { '/terms/homba.json': { v: 1, id: 'homba', title: 'HOMBA', prefix: 'HOMBA', iri: 'https://purl.brain-bican.org/ontology/HOMBA_', version: 'test', license: 'CC BY 4.0', credit: 'Allen', url: '', terms: [['1', 'hippocampus', 'HIP', [], -1], ['2', 'pyramidal layer of CA3', 'CA3py', [], 0], ['3', 'pyramidal layer of CA1', 'CA1py', [], 0]] } };
const srv = http.createServer((q, r) => { const u = q.url.split('?')[0].split('#')[0]; let f = path.join(ROOT, u); if (f.endsWith('/')) f += 'index.html';
  if (TERMS[u]) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify(TERMS[u])); }
  if (u.startsWith('/terms/') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
const EXAMPLE = fs.readFileSync(path.join(ROOT, 'reviews', 'example.json')), SET = JSON.parse(EXAMPLE), SHA = createHash('sha256').update(EXAMPLE).digest('hex');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true }), page = await ctx.newPage();
const checks = [], problems = [], sent = []; page.on('pageerror', (e) => problems.push(e.message.slice(0, 200)));
page.on('request', (q) => { const u = new URL(q.url()); if (q.method() !== 'GET' || (/^http/.test(u.protocol) && !['localhost', 'dandiarchive.s3.amazonaws.com'].includes(u.hostname))) sent.push(`${q.method()} ${u.href.slice(0, 120)}`); });
const check = (name, ok, detail = '') => { checks.push(!!ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const done = async () => { check('nothing is sent, and nothing is read but this site and the archive', !sent.length, sent.join('; ')); check('no Content Security Policy violations', csp.ok(), csp.summary()); check('no page errors', !problems.length, problems.join('; '));
  await browser.close(); srv.close(); const bad = checks.filter((c) => !c).length; console.log(`structures: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(bad ? 1 : 0); };
const shot = (n) => page.screenshot({ path: path.join(OUT, `structures-${n}.png`) }).catch(() => {});
const ng = () => page.frames().find((f) => /\/ng\/index\.html/.test(f.url())), text = (s) => page.textContent(s), pressed = (s) => page.getAttribute(s, 'aria-pressed');
const by = (id) => page.evaluate((k) => window.__modes.structures.state.answers.by[k], id), chosen = () => page.evaluate(() => window.__modes.structures.state.chosen);
const ready = async (id, rest = 400) => { await page.waitForFunction((k) => { const s = window.__modes.structures.state; return s.ready && s.chosen === k && !document.querySelector('#hw-set-right').disabled; }, id, { timeout: 150000 }); await page.waitForTimeout(rest); };
/** pixels of the outline canvas around a point of the image (um) on the plane in view: how many carry the color */
const drawnAt = (yx, color, near = 4) => ng().evaluate(([p, c, r]) => {
  const q = [...window.viewer.display.panels].find((x) => x.sliceView), v = q.sliceView.projectionParameters.value, m = v.invViewMatrix, cs = window.viewer.coordinateSpace.value, sp = (k) => cs.scales[cs.names.indexOf(k)] * 1e6;
  const cv = q.element.querySelector('canvas.hw-outlines'), k = cv.width / v.logicalWidth, x = (v.logicalWidth / 2 + (p[1] / sp('x') - m[12]) / m[0]) * k, y = (v.logicalHeight / 2 + (p[0] / sp('y') - m[13]) / m[5]) * k;
  const d = cv.getContext('2d').getImageData(Math.round(x) - r, Math.round(y) - r, 2 * r + 1, 2 * r + 1).data, [R, G, B] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && Math.abs(d[i] - R) < 30 && Math.abs(d[i + 1] - G) < 30 && Math.abs(d[i + 2] - B) < 30) n++; return n;
}, [yx, color, near]);
const ring = (id) => SET.structures.find((s) => s.id === id).versions[0].shapes[0].rings[0], color = (id) => SET.structures.find((s) => s.id === id).color;

await page.goto(`http://localhost:${PORT}/?review=example`); await page.waitForSelector('#hw-card-start', { timeout: 60000 });
const lead = await page.$$eval('.hw-lead', (e) => e.map((x) => x.textContent));
check('a link opens the first screen: three sentences, who made it, what is recorded', lead.length === 3 && /AI agent \(software\)/.test(await text('#hw-set-card')) && /how long you looked/.test(await text('#hw-set-card')), lead.join(' / '));
const secret = SET.hidden.band.evidence.slice(0, 40), inPage = (s) => page.evaluate((q) => document.documentElement.outerHTML.includes(q), s);
check("the maker's notes are not in the page yet", !(await inPage(secret)) && !(await inPage('How sure the maker was')));
await shot('card'); await page.fill('#hw-set-name', 'Ann Example'); await page.click('#hw-card-start'); await ready('granule', 0);
await page.keyboard.press('y'); const first = await by('granule'); await page.waitForTimeout(400);
check('the first key counts as soon as the image is there, wherever the focus is', first?.name === 'right', JSON.stringify(first?.name));
check('it asks two plain questions', await text('#hw-q-name') === 'Is this the dentate gyrus granule cell layer?' && await text('#hw-q-outline') === 'Is the outline right?');
const on = []; for (const k of [0, 20, 40]) on.push(await drawnAt(ring('granule')[k], color('granule')));
check('the outline lies on the image where the set says', on.every((n) => n > 4), on.join()); await shot('first');
await ng().evaluate(() => window.focus()); await page.keyboard.press('Space'); await page.waitForTimeout(200); const off = await drawnAt(ring('granule')[20], color('granule')); const lay = await ng().evaluate(() => window.viewer.layout.toJSON()); await page.keyboard.press('Space'); await page.waitForTimeout(200);
check('Space hides and shows the outlines, and the view keeps its panel', off === 0 && lay === 'xy' && await drawnAt(ring('granule')[20], color('granule')) > 4, `${off} ${lay}`);
await page.keyboard.press('s'); await page.waitForTimeout(300); const nn = await pressed('#hw-set-stains button[data-stain="NN"]'); const vis = await page.evaluate(() => window.__shell.hook().core.layers().filter((l) => l.visible !== false && l.type === 'image').length);
check('S shows the next stain, alone', nn === 'true' && vis === 1, `${nn} ${vis}`);
await page.click('#hw-set-below button[aria-label="Next plane"]'); await page.waitForTimeout(300); const away = await page.isVisible('#hw-set-made'); await page.click('#hw-set-made'); await page.waitForTimeout(300);
check('beside the outlined plane the page says so, and goes back', away && !(await page.isVisible('#hw-set-made')));
await page.click('#hw-zoom-all'); await page.waitForTimeout(400); const wide = await ng().evaluate(() => { const q = [...window.viewer.display.panels].find((x) => x.sliceView).sliceView.projectionParameters.value; return q.invViewMatrix[0] * q.logicalWidth; }), nx = await page.evaluate(() => window.__shell.current.shape[2]); await shot('whole'); await page.keyboard.press('f'); await page.waitForTimeout(300);
check('the whole image is one press away', wide >= nx * 0.99, `${Math.round(wide)} of ${nx} voxels`);
await page.keyboard.press('r'); await ready('polymorphic'); const a1 = await by('granule'), ys = ring('granule').map((p) => p[0]), xs = ring('granule').map((p) => p[1]), mid = [ys, xs].map((v) => (Math.min(...v) + Math.max(...v)) / 2);
check('R answers both and goes on; the answer says what was on the screen', a1.name === 'right' && a1.outline === 'right' && a1.view.image === 'slab105' && a1.view.axis === 'z' && Math.abs(a1.view.position - 2834.7) < 3 && a1.view.center.every((v, i) => Math.abs(v - mid[i]) < 12) && a1.view.stains.join() === 'NN' && a1.shown.version === 1 && a1.shown.label.term === 'UBERON:0005381', JSON.stringify(a1.view));

await page.keyboard.press('y'); await page.keyboard.press('o'); const badge = await text('#hw-set-list button[data-id="polymorphic"] .hw-badge');
await page.click('#hw-set-comment'); await page.keyboard.type('more to the left; r u n'); await page.click('#hw-set-next'); await ready('band'); const a2 = await by('polymorphic');
check('name and outline are answered apart, and letters in the comment are no answers', a2.name === 'right' && a2.outline === 'off' && a2.comment === 'more to the left; r u n' && badge === 'outline off', JSON.stringify([a2.name, a2.outline, a2.comment, badge]));

await page.keyboard.press('w'); await page.waitForFunction(() => document.activeElement?.id === 'hw-term-q'); await page.keyboard.type('pyramidal ca3'); await page.waitForSelector('#hw-term-list button[data-term="HOMBA:2"]'); const early = await page.isVisible('#hw-set-notes'); await shot('name');
await page.keyboard.press('Enter'); await page.waitForTimeout(200); const half = await by('band');
check('another name is found in a list, with its source and version', half.correct_label.term === 'HOMBA:2' && half.correct_label.version === 'test' && half.shown.label.text === 'hippocampus fimbria' && /HOMBA test \(Allen, CC BY 4.0\)/.test(await text('#hw-term-say')), JSON.stringify(half.correct_label));
check('the notes stay away after one of two answers', !early && !(await page.isVisible('#hw-set-notes')) && !(await inPage(secret)));
await page.click('.hw-answers button[data-outline="right"]'); await page.waitForTimeout(200); const late = await page.isVisible('#hw-set-notes'); await page.click('#hw-set-notes summary'); await page.waitForTimeout(200);
check('they can be read after both', late && (await text('#hw-set-notes')).includes(secret)); await shot('notes');
await page.click('.hw-answers button[data-outline="off"]'); await page.waitForTimeout(200); const a3 = await by('band');
check('an answer changed after the notes keeps the one before', a3.outline === 'off' && a3.after_notes === true && a3.earlier.length === 1 && a3.earlier[0].outline === 'right' && !a3.earlier[0].after_notes);

await page.reload(); await page.waitForSelector('#hw-card-start', { timeout: 60000 });
check('after a reload the answers are there', /Go on \(3 of 4 answered\)/.test(await text('#hw-card-start')) && (await page.inputValue('#hw-set-name')) === 'Ann Example' && (await by('polymorphic')).comment === a2.comment, await text('#hw-card-start'));
await page.click('#hw-card-start'); await ready('vessel'); await page.keyboard.press('n'); await page.waitForTimeout(200);
check('"not there" needs no answer about the outline, and takes a name and a comment', await page.isDisabled('.hw-answers button[data-outline="off"]') && await page.isVisible('#hw-term-q') && await page.isEnabled('#hw-set-comment'));
await page.fill('#hw-term-q', 'an artifact'); await page.click('#hw-term-list li:last-child button'); await page.click('#hw-set-next'); await page.waitForSelector('#hw-card-save'); await shot('end');
const [file] = await Promise.all([page.waitForEvent('download'), page.click('#hw-card-save')]), out = JSON.parse(fs.readFileSync(await file.path()));
check('the file names the set by its hash, the person, and every answer', out.schema === 'allineate.review-answers' && out.set.sha256 === SHA && out.reviewer === 'Ann Example' && out.answers.length === 4 && !out.open.length && /^review-example-Ann-Example-/.test(file.suggestedFilename()) && out.answers.every((a) => a.at && a.view && a.shown.label.term), file.suggestedFilename());
check('free text stands as typed, and the notes of the maker are not in the file', out.answers[3].name === 'not there' && out.answers[3].outline === null && out.answers[3].correct_label.source === 'text' && out.answers[3].correct_label.text === 'an artifact' && !JSON.stringify(out).includes(secret));

// a set from somebody else: text only, with every problem named; and a small set as a link
await page.click('#hw-card-shut'); const evil = JSON.parse(EXAMPLE); evil.id = 'evil'; evil.title = '<img src=x onerror="window.__hacked=1">'; evil.structures[0].label.text = '<script>window.__hacked=2</script>'; const feed = (j) => page.setInputFiles('#hw-set-file', { name: 'set.json', mimeType: 'application/json', buffer: Buffer.from(typeof j === 'string' ? j : JSON.stringify(j)) });
await feed(evil); await page.waitForFunction(() => document.querySelector('#hw-set-card h1')?.textContent.startsWith('<img')); await page.waitForTimeout(300);
check('names from a set are text, never markup', !(await page.evaluate(() => window.__hacked || document.querySelector('#hw-set-card img, #hw-set-list script'))));
const deep = JSON.parse(EXAMPLE); deep.id = 'deep'; const q0 = deep.structures[0].versions[0].shapes[0]; deep.structures[0].versions[0].shapes = [q0, { ...q0, position: q0.position + 100 }, { ...q0, position: q0.position - 200, rings: [q0.rings[0].slice(0, 3)] }];
await feed(deep); await page.waitForFunction(() => window.__modes.structures.state.set.id === 'deep'); await page.click('#hw-card-start'); await ready('granule'); const lv = [await text('#hw-set-level')]; await page.keyboard.press('PageDown'); await page.waitForTimeout(300); lv.push(await text('#hw-set-level'), await text('#hw-set-plane'));
check('a structure on several planes: Page Down goes to its next plane', lv[0] === 'outlined plane 2 of 3' && lv[1] === 'outlined plane 3 of 3' && /^2\.9[34] mm/.test(lv[2]), lv.join(' | '));
evil.images.slab105.stains.YO[0] = 'https://example.org/x.zarr'; evil.places[0].field = [0, 0]; await feed(evil); await page.waitForSelector('#hw-set-problems li'); const why = await text('#hw-set-problems');
check('a wrong set is refused with the places of its mistakes', /images\.slab105\.stains\.YO/.test(why) && /field/.test(why), why.slice(0, 160)); await page.click('#hw-card-shut');
await feed('no json'); await page.waitForFunction(() => /not JSON/.test(document.querySelector('#hw-set-problems')?.textContent ?? '')); await page.click('#hw-card-shut');
await feed(EXAMPLE.toString()); await page.waitForFunction(() => /four structures/.test(document.querySelector('#hw-set-card h1')?.textContent ?? '')); check('the example again: its answers are still there', /Look at my answers/.test(await text('#hw-card-start')));
await ctx.grantPermissions(['clipboard-read', 'clipboard-write']); await page.click('#hw-card-start'); await page.click('.hw-set details summary'); await page.click('#hw-set-link'); await page.waitForFunction(() => /link is copied/.test(document.querySelector('#hw-set-kept').textContent)); const link = await page.evaluate(() => navigator.clipboard.readText());
const other = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage(); await other.goto(link); await other.waitForSelector('#hw-card-start', { timeout: 60000 }); const got = await other.evaluate(() => { const s = window.__modes.structures.state; return { sha: s.sha256, n: Object.keys(s.answers.by).length }; });
check('a small set travels as a link, the same to the last byte and without the answers', got.sha === SHA && got.n === 0, `${link.length} characters`);
await page.click('#hw-set-close'); check('closing the review brings back the queue', await page.isVisible('#hw-newqueue') && !(await page.isVisible('#hw-set-list')) && /Example: four structures/.test(await text('.hw-set-kept')));
await done();

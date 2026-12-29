// About (issues #161, #444): five categories in a row at the top, rendered from credits.json. The row (names, order, every entry of
// credits.json in its category, long entries closed until clicked, the row in sight while the text scrolls), the search (the
// count of each category, marks, a match in the closed part opens its entry, where else it was found), the address (?about=,
// a change of category, back and forward, a reload, the front page), the keyboard (arrows, Home and End, Tab, Esc; not with Alt,
// Ctrl or Cmd), an iPad, an iPad mini and a phone (one row that does not wrap, nothing cut, also during a search and with a wider
// font: the search gives way), the list that cannot be loaded or does not come ("Try again"), a list with markup and bad links in
// every text, the license files it links, Annotate, and the page's Content Security Policy. Quick: no model is run.
// Env: SITE=<assembled tree>, PORT, SHOT_DIR
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { CATEGORIES, counts, grouped, words } from '../../packages/app/site/about.js';
const ROOT = process.env.SITE, PORT = +(process.env.PORT || 8431), SHOTS = process.env.SHOT_DIR || '';
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const base = path.resolve(ROOT);
const srv = http.createServer((q, r) => { let f = path.resolve(base, '.' + decodeURIComponent(q.url.split('?')[0].split('#')[0])); if (q.url.split('?')[0].endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(base) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT, '127.0.0.1');
const BASE = `http://127.0.0.1:${PORT}/`;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 400) : '')); };
const credits = JSON.parse(fs.readFileSync(path.join(ROOT, 'credits.json'), 'utf8'));
const KEYS = CATEGORIES.map((k) => k.key);
/** the sections of each category, and how many entries of credits.json each one shows */
const SECTIONS = {
  about: { project: 3, people: credits.people.maintainers.length + 4 },
  data: { data: credits.data.length, ontologies: credits.ontologies.length + 1 },                 // and its note
  models: { models: credits.models.length, publications: credits.publications.length },
  software: { 'software-page': credits.software_page.length, 'software-build': credits.software_build.length, design: credits.design_references.length, licences: credits.licences.length },
  ai: { ai: 1 + credits.ai.used_for.length + 1 + credits.ai.not_used_for.length, checking: credits.ai.checking.length + 1 },   // the summary, the models, the record
};
const shot = (p, name) => (SHOTS ? p.screenshot({ path: path.join(SHOTS, name) }) : null);

/** a page of a new context; `errs`: its uncaught errors */
async function page(query, opts = {}) {
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts }), p = await c.newPage();
  p.errs = []; p.on('pageerror', (e) => p.errs.push(e.message));
  await p.goto(BASE + query);
  await p.waitForFunction(() => !!window.__about && !!document.getElementById('about-tab-about'), null, { timeout: 60000 });
  return p;
}
const ready = (p) => p.waitForFunction(() => document.getElementById('about').open && document.getElementById('about').dataset.ready === '1', null, { timeout: 30000 });
/** what About shows: open, the chosen category, the address, the row, the sections with their entries, where the focus is */
const seen = (p) => p.evaluate(() => {
  const d = document.getElementById('about'), tabs = [...document.querySelectorAll('#about-tabs [role="tab"]')];
  return {
    open: d.open, search: location.search, length: history.length, focus: document.activeElement?.id || document.activeElement?.tagName,
    cur: tabs.find((t) => t.getAttribute('aria-selected') === 'true')?.dataset.key,
    tabs: tabs.map((t) => ({ key: t.dataset.key, name: t.firstChild.textContent, n: t.querySelector('.n').hidden ? null : +t.querySelector('.n').textContent, none: t.classList.contains('none'), tabIndex: t.tabIndex })),
    secs: Object.fromEntries([...document.querySelectorAll('#about-body section[data-section]')].map((s) => [s.dataset.section, s.querySelectorAll(':scope > ul > li.about-entry').length])),
    text: document.getElementById('about-body').innerText,
  };
});
const said = (p) => p.evaluate(() => document.getElementById('about-said').textContent);
const pick = async (p, key) => { await p.click(`#about-tab-${key}`); await p.waitForFunction((k) => document.getElementById('about-tab-' + k).getAttribute('aria-selected') === 'true', key); };

// ---- 1. the row, every entry in its category, long entries, the row in sight (a desktop, in the app)
{
  const p = await page('index.html?app=explore');
  check('the About button sits in the status banner (in the modes\' top bar)', await p.evaluate(() => !!document.getElementById('bn-about').closest('#banner')));
  const before = await seen(p);
  await p.click('#bn-about'); await ready(p);
  let s = await seen(p);
  check('the row has the five categories, in order, as tabs; About is chosen and has the focus', JSON.stringify(s.tabs.map((t) => t.name)) === JSON.stringify(CATEGORIES.map((k) => k.name))
    && s.cur === 'about' && s.focus === 'about-tab-about' && s.tabs.every((t) => t.tabIndex === (t.key === 'about' ? 0 : -1) && t.n === null), JSON.stringify(s));
  check('opening adds ?about=about to the address, and a step to the history', s.search === '?app=explore&about=about' && s.length === before.length + 1, `${s.search} ${before.length} ${s.length}`);
  const links = [], texts = [];
  for (const k of KEYS) {
    if (k !== 'about') await pick(p, k);
    s = await seen(p); texts.push(s.text);
    check(`${k}: its sections, each with every entry of credits.json`, JSON.stringify(s.secs) === JSON.stringify(SECTIONS[k]), `${JSON.stringify(s.secs)} vs ${JSON.stringify(SECTIONS[k])}`);
    links.push(...await p.evaluate(() => [...document.querySelectorAll('#about-body a')].map((a) => a.getAttribute('href'))));
  }
  check('each change of category is in the address, without a new step in the history', s.search === '?app=explore&about=ai' && s.length === before.length + 1, `${s.search} ${s.length}`);
  check('what it says is in American English: license, labeling', !texts.some((t) => /licence|labelling/i.test(t)), texts.map((t) => (t.match(/.{30}(licence|labelling).{20}/i) || [''])[0]).join(' / '));
  check('no script, inline handler or frame inside the panel', await p.evaluate(() => document.querySelectorAll('#about script, #about [onclick], #about iframe').length === 0));
  check('links are http(s) or served license files only', links.length > 40 && links.every((h) => /^https?:\/\//.test(h) || /^(vendor|nd)\/[A-Za-z0-9._-]+$/.test(h)), links.filter((h) => !/^https?:/.test(h)).join(' '));
  const local = [...new Set(links.filter((h) => !/^https?:/.test(h)))];
  const status = await p.evaluate(async (hs) => Promise.all(hs.map(async (h) => [h, (await fetch(h)).status])), local);
  check('each license file the panel links is served', local.length >= credits.licences.filter((l) => l.file).length && status.every(([, st]) => st === 200), JSON.stringify(status));

  await pick(p, 'about');
  const about = await p.evaluate(() => ({ lead: document.querySelector('#about-body .about-lead')?.textContent, text: document.getElementById('about-body').innerText,
    fund: [...document.querySelectorAll('#about-body section[data-section="people"] li')].filter((x) => x.textContent.startsWith('Funding: ')).map((li) => ({ text: li.textContent, links: [...li.querySelectorAll('a')].map((a) => [a.textContent, a.href]) }))[0] }));
  check('About begins with the sentence of the front page, then the license, the source and the date of the credits', about.lead === credits.project.summary
    && about.text.includes(`allineate is open source (license ${credits.project.licence}). Source code · how to cite (CITATION.cff)`) && about.text.includes(`credits updated ${credits.updated}`), about.text.slice(0, 400));
  check('People names the funding, each award with its page in NIH RePORTER', !!about.fund && about.fund.text.includes(credits.people.funding_note)
    && JSON.stringify(about.fund.links) === JSON.stringify(credits.people.funding.map((f) => [f.award, f.url])), JSON.stringify(about.fund));

  await pick(p, 'software');
  const closed = await p.evaluate(() => { const d = [...document.querySelectorAll('#about-body details')]; return { n: d.length, open: d.filter((x) => x.open).length, line: d[0].querySelector('summary').innerText }; });
  check('long entries show name, purpose and license in one line, and are closed', closed.n === credits.software_page.length + credits.software_build.length + credits.design_references.length && closed.open === 0
    && closed.line.startsWith(`${credits.software_page[0].name} ${credits.software_page[0].version}`) && closed.line.endsWith(`license ${credits.software_page[0].licence}`), JSON.stringify(closed));
  await p.click('#about-body details summary');
  const opened = await p.evaluate(() => { const d = document.querySelector('#about-body details'); return { open: d.open, more: d.querySelector('.about-more').innerText }; });
  check('a click opens the rest: commit, files, project and license', opened.open && opened.more.includes('commit ' + credits.software_page[0].commit.slice(0, 12)) && /project · license/.test(opened.more), JSON.stringify(opened));
  await shot(p, 'about-desktop-light.png');
  if (SHOTS) await p.locator('#about').screenshot({ path: path.join(SHOTS, 'about-guide.png') });   // docs/user/img/about.png
  await p.emulateMedia({ colorScheme: 'dark' }); await shot(p, 'about-desktop-software-dark.png'); await p.emulateMedia({ colorScheme: 'light' });
  const row0 = await p.evaluate(() => document.getElementById('about-tabs').getBoundingClientRect().top);
  await p.evaluate(() => { const b = document.getElementById('about-body'); b.scrollTop = b.scrollHeight; });
  const row1 = await p.evaluate(() => { const r = document.getElementById('about-tabs').getBoundingClientRect(), b = document.getElementById('about-body');
    return { top: r.top, scrolled: b.scrollTop, inside: r.top >= 0 && r.bottom <= innerHeight, page: document.scrollingElement.scrollTop }; });
  check('the row stays in sight while the text scrolls', row1.scrolled > 500 && Math.abs(row1.top - row0) < 1 && row1.inside, JSON.stringify([row0, row1]));

  // ---- 2. the search, in all categories
  const q = 'u-net', want = counts(grouped(credits), words(q));
  await p.fill('#about-find', q);
  await pick(p, 'models');
  s = await seen(p);
  const marks = await p.evaluate(() => ({ entries: [...document.querySelectorAll('#about-body li.about-entry')].filter((li) => !li.parentElement.closest('li')).map((li) => li.querySelectorAll('mark').length),
    marked: [...document.querySelectorAll('#about-body mark')].map((m) => m.textContent.toLowerCase()) }));
  check('the search shows how many each category has', JSON.stringify(Object.fromEntries(s.tabs.map((t) => [t.key, t.n]))) === JSON.stringify(want)
    && s.tabs.every((t) => t.none === !want[t.key]) && want.models >= 3 && want.software >= 2 && !want.about && !want.data, JSON.stringify([s.tabs, want]));
  check('a category shows only its entries that match, each with the word marked', Object.values(s.secs).reduce((a, b) => a + b, 0) === want.models && marks.entries.every((n) => n > 0)
    && marks.marked.every((m) => m === q), JSON.stringify([s.secs, marks]));
  const all = Object.values(want).reduce((a, b) => a + b, 0);
  check('a screen reader hears how many match (role="status")', await said(p) === `${want.models} entries in Models and papers match, ${all} in all categories.`
    && await p.getAttribute('#about-said', 'role') === 'status', await said(p));
  await p.emulateMedia({ colorScheme: 'dark' }); await shot(p, 'about-desktop-dark.png'); await p.emulateMedia({ colorScheme: 'light' });
  await pick(p, 'about');
  const none = await p.evaluate(() => ({ text: document.querySelector('#about-body .about-elsewhere')?.innerText || '', buttons: [...document.querySelectorAll('#about-body .about-elsewhere button')].map((b) => b.textContent) }));
  const there = CATEGORIES.filter((k) => want[k.key]).map((k) => `${k.name} (${want[k.key]})`);
  check('where it has nothing, it says where the search found something', none.text.startsWith(`No entry in About matches “${q}”. Found in:`) && JSON.stringify(none.buttons) === JSON.stringify(there)
    && await said(p) === `No entry in About matches “${q}”. Found in: ${there.join(', ')}.`, JSON.stringify([none, await said(p)]));
  await p.click('#about-body .about-elsewhere button:has-text("Software")');
  s = await seen(p);
  check('a click there goes to that category', s.cur === 'software' && s.search.endsWith('about=software') && s.focus === 'about-tab-software', JSON.stringify([s.cur, s.search, s.focus]));
  await p.fill('#about-find', 'Cell Ontology'); await pick(p, 'data');
  const note = await p.evaluate(() => [...document.querySelectorAll('#about-body li.about-aside')].map((li) => li.querySelectorAll('mark').length));
  check('notes of credits.json are found too (the one on ontologies)', note.length === 1 && note[0] >= 2 && (await seen(p)).tabs.find((t) => t.key === 'data').n === 1, JSON.stringify(note));
  await p.fill('#about-find', 'Crossref'); await pick(p, 'models');
  check('words of a heading or an intro are not entries: "No entry in … matches"', (await seen(p)).text.includes('No entry in Models and papers matches “Crossref”.'), (await seen(p)).text.slice(0, 200));
  await pick(p, 'software');
  const commit = credits.software_page[0].commit.slice(0, 12);
  await p.fill('#about-find', commit);
  const deep = await p.evaluate(() => [...document.querySelectorAll('#about-body details')].map((d) => ({ open: d.open, name: d.querySelector('.about-name').textContent })));
  s = await seen(p);
  check('a match in the closed part of an entry opens it', deep.length === 1 && deep[0].open && deep[0].name.startsWith(credits.software_page[0].name) && s.tabs.find((t) => t.key === 'software').n === 1, JSON.stringify(deep));

  // ---- 3. the keyboard
  await p.fill('#about-find', '');
  await p.focus('#about-tab-software');
  const keys = [];
  for (const k of ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'Home', 'ArrowLeft', 'End']) { await p.keyboard.press(k); const x = await seen(p); keys.push(`${x.cur}/${x.focus}`); }
  check('arrows go through the categories (and round), Home and End to the first and last; the focus goes with them', keys.join(' ') === 'ai/about-tab-ai about/about-tab-about ai/about-tab-ai about/about-tab-about ai/about-tab-ai ai/about-tab-ai', keys.join(' '));
  await pick(p, 'data'); await p.focus('#about-tab-data');
  const alt = await p.evaluate(() => { const e = new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true }); document.activeElement.dispatchEvent(e); return e.defaultPrevented; });
  for (const k of ['Control+ArrowRight', 'Meta+ArrowRight', 'Alt+ArrowRight']) await p.keyboard.press(k);
  s = await seen(p);
  check('with Alt, Ctrl or Cmd the arrows are left to the browser (Alt and the left arrow is Back)', !alt && s.cur === 'data' && s.focus === 'about-tab-data' && s.search.endsWith('about=data'), JSON.stringify([alt, s.cur, s.focus]));
  await pick(p, 'ai'); await p.focus('#about-tab-ai');
  await p.keyboard.press('Tab'); const f1 = (await seen(p)).focus; await p.keyboard.press('Tab'); const f2 = (await seen(p)).focus;
  await p.keyboard.press('Tab'); const f3 = await p.evaluate(() => !!document.activeElement.closest('#about-body') && document.activeElement.tagName);
  check('Tab goes on to the search, then into the text and its links', f1 === 'about-find' && f2 === 'about-body' && f3 === 'A', JSON.stringify([f1, f2, f3]));
  await p.focus('#about-find'); await p.keyboard.type('onnx'); await p.keyboard.press('Escape');
  s = await seen(p);
  check('Esc in the search empties it first, and About stays', s.open && (await p.inputValue('#about-find')) === '' && s.tabs.every((t) => t.n === null), JSON.stringify(s.tabs));
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => !location.search.includes('about='), null, { timeout: 5000 }).catch(() => {});
  s = await seen(p);
  check('Esc then closes About; "back" takes the step out of the address and the history', !s.open && s.search === '?app=explore' && s.focus !== 'about-find', JSON.stringify([s.open, s.search]));

  // ---- 4. the address: back, forward, a reload
  await p.click('#bn-about'); await ready(p); await pick(p, 'data');
  const len = (await seen(p)).length;
  await p.goBack(); await p.waitForFunction(() => !document.getElementById('about').open, null, { timeout: 5000 }).catch(() => {});
  s = await seen(p);
  check('"back" closes About and gives the address back as it was', !s.open && s.search === '?app=explore', JSON.stringify([s.open, s.search]));
  await p.goForward(); await p.waitForFunction(() => document.getElementById('about').open, null, { timeout: 5000 }).catch(() => {});
  s = await seen(p);
  check('"forward" opens it again, in the same category', s.open && s.cur === 'data' && s.search === '?app=explore&about=data' && s.length === len, JSON.stringify([s.open, s.cur, s.search, s.length, len]));
  await p.click('#about-close'); await p.waitForFunction(() => !location.search.includes('about='), null, { timeout: 5000 }).catch(() => {});
  s = await seen(p);
  check('Close takes it out of the address too', !s.open && s.search === '?app=explore', s.search);
  await p.goForward(); await p.waitForFunction(() => document.getElementById('about').open, null, { timeout: 5000 }).catch(() => {});
  s = await seen(p);
  check('Close took its step out of the history: "forward" brings it back', s.open && s.cur === 'data' && s.length === len, JSON.stringify([s.open, s.cur, s.length, len]));
  await p.click('#about-close'); await p.waitForFunction(() => !location.search.includes('about='), null, { timeout: 5000 }).catch(() => {});
  await p.goto(BASE + 'index.html?app=explore&about=models'); await p.waitForFunction(() => !!window.__about, null, { timeout: 60000 }); await ready(p);
  s = await seen(p);
  check('an address with ?about= opens About in that category (a link, or a reload)', s.open && s.cur === 'models' && s.focus === 'about-tab-models', JSON.stringify([s.cur, s.focus]));
  await p.click('#about-close'); await p.waitForFunction(() => !location.search.includes('about='), null, { timeout: 5000 }).catch(() => {}); s = await seen(p);
  check('closing it then takes ?about= out, and leaves the rest', !s.open && s.search === '?app=explore', s.search);
  check('no page errors', p.errs.length === 0, p.errs.join(' ; '));
  await p.context().close();
}

// ---- 5. an iPad, an iPad mini and a phone: one row that does not wrap, nothing cut; where the row has no room, it scrolls and fades
const layout = (p) => p.evaluate(() => {
  const r = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
  const row = document.getElementById('about-tabs'), body = document.getElementById('about-body');
  return { view: [innerWidth, innerHeight], dlg: r(document.getElementById('about')), row: r(row), find: r(document.getElementById('about-find')), tabs: [...row.children].map(r),
    scroll: [row.scrollWidth, row.clientWidth], more: row.classList.contains('more'), mask: getComputedStyle(row).maskImage || getComputedStyle(row).webkitMaskImage,
    wide: [body.scrollWidth, body.clientWidth], coarse: matchMedia('(pointer: coarse)').matches, close: r(document.getElementById('about-close')),
    lic: [...body.querySelectorAll('.about-lic')].map(r).filter((x) => x.r > body.getBoundingClientRect().right + 1).length };
});
const inside = (a, o) => a.l >= o.l - 0.5 && a.r <= o.r + 0.5 && a.t >= o.t - 0.5 && a.b <= o.b + 0.5;
/** what the row needs (from its first tab to its last), and the room it may take: all of the row's place but the gap and the
 * search at its narrowest */
const room = (p) => p.evaluate(() => {
  const nav = document.getElementById('about-nav'), s = getComputedStyle(nav), t = document.getElementById('about-tabs').children;
  return { needs: t[t.length - 1].getBoundingClientRect().right - t[0].getBoundingClientRect().left, room: nav.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) - parseFloat(s.columnGap) - parseFloat(getComputedStyle(document.getElementById('about-find')).minWidth) };
});
/** a wider font: each letter of the row `px` wider (the runner of CI draws the row about 0.8 px a letter wider than our machine) */
const wider = (p, px) => p.evaluate((px) => { for (const b of document.querySelectorAll('#about-tabs button')) b.style.letterSpacing = px ? px + 'px' : ''; dispatchEvent(new Event('resize')); }, px);
const minFind = (L) => L.find.w >= 120 - 0.5;
for (const [what, viewport, file] of [['an iPad', { width: 820, height: 1180 }, 'ipad'], ['an iPad mini', { width: 744, height: 1133 }, 'mini'], ['a phone', { width: 390, height: 844 }, 'phone']]) {
  const p = await page('index.html?app=explore&about=data', { viewport, isMobile: true, hasTouch: true });
  await ready(p);
  let L = await layout(p);
  const oneRow = L.tabs.every((t) => Math.abs(t.t - L.tabs[0].t) < 1);
  check(`${what}: About is on the screen, all of it`, inside(L.dlg, { l: 0, t: 0, r: L.view[0], b: L.view[1] }) && inside(L.close, L.dlg) && inside(L.find, L.dlg), JSON.stringify(L));
  check(`${what}: the categories stay in one row, which does not wrap`, oneRow && L.row.h < 60, JSON.stringify(L.tabs));
  check(`${what}: the text has nothing cut on the right`, L.wide[0] <= L.wide[1] + 1 && L.lic === 0, JSON.stringify([L.wide, L.lic]));
  if (L.coarse) check(`${what}: tabs, the search and Close are at least 44 px high`, L.tabs.every((t) => t.h >= 44) && L.find.h >= 44 && L.close.h >= 44, JSON.stringify(L.tabs.map((t) => t.h)));
  if (file === 'ipad') {
    check('an iPad: all five fit beside the search, none cut or faded', L.scroll[0] <= L.scroll[1] && !L.more && L.tabs.every((t) => inside(t, L.row)) && L.find.l >= L.row.r - 0.5, JSON.stringify(L));
    await p.fill('#about-find', 'a'); L = await layout(p);                     // a count in every tab, of two digits in most
    check('an iPad: also during a search, with the counts, none cut or faded', (await seen(p)).tabs.every((t) => t.n > 0) && (await seen(p)).tabs.filter((t) => t.n >= 10).length >= 3 && L.scroll[0] <= L.scroll[1] && !L.more && L.tabs.every((t) => inside(t, L.row))
      && L.find.l >= L.row.r - 0.5 && minFind(L), JSON.stringify([L.scroll, L.tabs.map((t) => t.r), L.row.r, L.find.w]));
    const R = await room(p);
    console.log(`INFO  an iPad, during a search: the row needs ${R.needs.toFixed(1)} px and may take ${R.room.toFixed(1)} px`);
    check('an iPad: during a search the row has at least 50 px to spare (the search gives way)', R.room - R.needs >= 50, JSON.stringify(R));
    await wider(p, 1); L = await layout(p);
    check('an iPad: with a wider font (1 px more a letter) the row still fits during a search, none cut or faded', L.scroll[0] <= L.scroll[1] && !L.more && L.tabs.every((t) => inside(t, L.row)) && L.find.l >= L.row.r - 0.5 && minFind(L),
      JSON.stringify([L.scroll, L.tabs.map((t) => t.r), L.row.r, L.find.w]));
    await wider(p, 0);
    await p.fill('#about-find', '');
    L = await layout(p);
    check('an iPad: without a search the search is 220 px wide again', Math.abs(L.find.w - 220) < 1, JSON.stringify(L.find));
    await p.click('#about-body details summary');
    await shot(p, 'about-ipad-light.png');
    await pick(p, 'about'); await p.emulateMedia({ colorScheme: 'dark' }); await shot(p, 'about-ipad-dark.png');
  } else if (file === 'mini') {
    await p.fill('#about-find', 'a'); L = await layout(p);
    check('an iPad mini: during a search the row fits, or it scrolls and fades out while there is more; no tab is cut without the fade', minFind(L) && L.find.l >= L.row.r - 0.5
      && (L.tabs.every((t) => inside(t, L.row)) && !L.more || L.more && /gradient/.test(L.mask)), JSON.stringify([L.scroll, L.more, L.find.w]));
    await wider(p, 3); L = await layout(p);                                     // a font far wider: the row no longer fits
    check('an iPad mini: with a far wider font the row scrolls and fades out, the search keeps 120 px', L.scroll[0] > L.scroll[1] && L.more && /gradient/.test(L.mask) && minFind(L) && L.find.l >= L.row.r - 0.5
      && inside(L.find, L.dlg), JSON.stringify([L.scroll, L.more, L.find, L.row]));
    await p.click('#about-tab-ai'); await p.waitForTimeout(400); L = await layout(p);
    check('an iPad mini: the chosen category is scrolled into the row, which no longer fades at its end', inside(L.tabs[4], L.row) && !L.more && !/gradient/.test(L.mask), JSON.stringify([L.tabs[4], L.row, L.more]));
    await wider(p, 0);
  } else {
    check('a phone: About fills the screen, the search below the row, as wide as it', Math.abs(L.dlg.w - L.view[0]) < 1 && Math.abs(L.dlg.h - L.view[1]) < 1 && L.find.t >= L.row.b && Math.abs(L.find.w - L.row.w) < 1,
      JSON.stringify([L.dlg, L.find, L.row]));
    check('a phone: the row scrolls sideways and fades out while there is more', L.scroll[0] > L.scroll[1] && L.more && /gradient/.test(L.mask), JSON.stringify([L.scroll, L.more, L.mask]));
    await p.click('#about-tab-ai'); await p.waitForTimeout(400);
    L = await layout(p);
    check('a phone: the chosen category is scrolled into the row, which no longer fades at its end', inside(L.tabs[4], L.row) && !L.more && !/gradient/.test(L.mask) && (await seen(p)).search.endsWith('about=ai'),
      JSON.stringify([L.tabs[4], L.row, L.more]));
    check('a phone: AI use has nothing cut on the right either', L.wide[0] <= L.wide[1] + 1, JSON.stringify(L.wide));
    await pick(p, 'about'); await shot(p, 'about-phone-light.png');
    await p.fill('#about-find', 'onnx'); await pick(p, 'software'); await p.emulateMedia({ colorScheme: 'dark' }); await shot(p, 'about-phone-dark.png');
  }
  check(`${what}: no page errors`, p.errs.length === 0, p.errs.join(' ; '));
  await p.context().close();
}

// ---- 6. the list cannot be loaded: a plain sentence and "Try again"
{
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }), p = await c.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(e.message));
  let down = true;
  await c.route('**/credits.json', (r) => (down ? r.fulfill({ status: 503, body: '' }) : r.fallback()));
  await c.addInitScript(() => { const f = window.fetch; window.__asked = []; window.fetch = (u, o) => { if (/credits\.json/.test(String(u))) window.__asked.push((o && o.cache) || 'default'); return f(u, o); }; });
  await p.goto(BASE + 'index.html?app=explore&about=data');
  await p.waitForFunction(() => document.getElementById('about').dataset.failed === '1', null, { timeout: 60000 });
  const f = await p.evaluate(() => ({ text: document.getElementById('about-body').innerText, again: document.getElementById('about-again')?.textContent, tabs: document.querySelectorAll('#about-tabs [role="tab"]').length }));
  check('when the list cannot be loaded, About says so in a plain sentence, with "Try again"; the row stays', f.text.startsWith('The list of credits could not be loaded. Check the connection, then try again.')
    && f.again === 'Try again' && f.tabs === 5 && !/HTTP|503|Error/.test(f.text), JSON.stringify(f));
  check('a screen reader hears it too (role="status")', (await said(p)).startsWith('The list of credits could not be loaded.'), await said(p));
  await shot(p, 'about-phone-failed.png');
  down = false; await p.click('#about-again'); await ready(p);
  const s = await seen(p);
  check('"Try again" loads it, in the same category', s.cur === 'data' && s.secs.data === credits.data.length && s.focus === 'about-tab-data', JSON.stringify([s.cur, s.secs, s.focus]));
  const asked = await p.evaluate(() => window.__asked);
  check('"Try again" asks past the browser\'s cache, which may hold the broken answer', JSON.stringify(asked) === '["default","reload"]', JSON.stringify(asked));
  check('no page errors when the list cannot be loaded', p.errs.length === 0, p.errs.join(' ; '));
  await c.close();
}
// ---- 6b. the list does not come: after 20 s the same sentence. version.json, which only names the commit, does not hold the credits up
{
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 } }), p = await c.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(e.message));
  let hang = true; const held = [];
  await c.route('**/credits.json', (r) => (hang ? void held.push(r) : r.fallback()));
  await c.route('**/version.json', (r) => void held.push(r));                   // no answer, until the test gives one (the page's own label asks too)
  const t0 = Date.now();
  await p.goto(BASE + 'index.html?app=explore&about=about');
  await p.waitForFunction(() => !!window.__about, null, { timeout: 60000 });
  const waiting = await p.evaluate(() => document.getElementById('about-body').innerText);
  await p.waitForFunction(() => document.getElementById('about').dataset.failed === '1', null, { timeout: 40000 }).catch(() => {});
  const late = (Date.now() - t0) / 1000, f = await p.evaluate(() => document.getElementById('about-body').innerText);
  check('a list that does not come: "Loading the credits…", then after 20 s the sentence with "Try again"', waiting.includes('Loading the credits') && late >= 19 && late < 40
    && f.startsWith('The list of credits could not be loaded.'), JSON.stringify([waiting.slice(0, 40), late, f.slice(0, 60)]));
  hang = false; await p.click('#about-again'); await ready(p);
  const before = await p.evaluate(() => document.querySelector('#about-body li.about-site')?.textContent);
  check('the credits are shown while version.json has not answered, without the commit', before === `credits updated ${credits.updated}`, before);
  for (const r of held.filter((x) => x.request().url().endsWith('version.json'))) await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ commit: 'abcdef0123456789abcdef0123456789abcdef01' }) });
  await p.waitForFunction(() => /commit abcdef0/.test(document.querySelector('#about-body li.about-site')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  const after = await p.evaluate(() => ({ line: document.querySelector('#about-body li.about-site')?.textContent, href: document.querySelector('#about-body li.about-site a')?.href }));
  check('the commit is put in when version.json comes', after.line === `This site: commit abcdef0 · credits updated ${credits.updated}` && after.href === `${credits.project.url}/commit/abcdef0123456789abcdef0123456789abcdef01`, JSON.stringify(after));
  check('no page errors when the list does not come', p.errs.length === 0, p.errs.join(' ; '));
  await c.close();
}

// ---- 6c. a list with markup in every text and bad links: all of it is text, and only http(s) and the site's license files are links
{
  const BAD = ['javascript:window.__hit=1', ' javascript:window.__hit=1', 'JaVaScRiPt:window.__hit=1', 'data:text/html,<script>window.__hit=1</script>', 'vbscript:x', '//evil.example/x',
    'vendor/../index.html', 'nd/a b', 'file:///etc/passwd', 'blob:https://evil.example/x', 'about:blank', 'ftp://evil.example/x'];
  const MARKUP = '<img src=x onerror="window.__hit=1"><script>window.__hit=1</script><b>bold</b> ';
  let n = 0;
  const hostile = (v, key = '') => {
    if (Array.isArray(v)) return v.map((x) => hostile(x, key));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, hostile(x, k)]));
    if (typeof v !== 'string' || ['id', 'cites', 'software', 'ids'].includes(key)) return v;
    if (/url|file|cards/.test(key) || /^(https?:|vendor\/|nd\/)/.test(v)) return BAD[n++ % BAD.length];
    return MARKUP + v;
  };
  const c = await browser.newContext({ viewport: { width: 1440, height: 900 } }), p = await c.newPage(); p.errs = []; p.on('pageerror', (e) => p.errs.push(e.message));
  await c.route('**/credits.json', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(hostile(credits)) }));
  await p.goto(BASE + 'index.html?app=explore&about=about');
  await p.waitForFunction(() => !!window.__about, null, { timeout: 60000 }); await ready(p);
  const out = [];
  for (const k of KEYS) {
    await pick(p, k);
    await p.evaluate(() => { for (const d of document.querySelectorAll('#about-body details')) d.open = true; });
    out.push(await p.evaluate(() => { const b = document.getElementById('about-body');
      return { tags: [...new Set([...b.querySelectorAll('*')].map((e) => e.tagName))], links: [...b.querySelectorAll('a')].map((a) => a.getAttribute('href')), text: b.innerText.includes('<img src=x onerror=') }; }));
  }
  await p.fill('#about-find', 'bold'); await pick(p, 'software');
  out.push(await p.evaluate(() => ({ tags: [...new Set([...document.querySelectorAll('#about-body *')].map((e) => e.tagName))], links: [], text: true })));
  await p.waitForTimeout(300);
  const OK_TAGS = ['SECTION', 'H3', 'H4', 'P', 'UL', 'LI', 'DETAILS', 'SUMMARY', 'SPAN', 'DIV', 'A', 'MARK', 'BUTTON'];
  const tags = [...new Set(out.flatMap((o) => o.tags))], links = out.flatMap((o) => o.links);
  check('a list with markup in every text: it is shown as text, no element of it is made', out.every((o) => o.text) && tags.every((g) => OK_TAGS.includes(g)), JSON.stringify(tags));
  check('a list with bad links in every place: none of them becomes a link', links.every((h) => /^https?:\/\//.test(h) || /^(vendor|nd)\/[A-Za-z0-9._-]+$/.test(h)), links.filter((h) => !/^https?:/.test(h)).slice(0, 8).join(' | '));
  check('nothing of the list ran', await p.evaluate(() => window.__hit === undefined) && p.errs.length === 0, p.errs.join(' ; '));
  await c.close();
}

// ---- 7. the front page: the same sentence, About over it, and a link to a category keeps the front page
{
  const p = await page('');
  await p.waitForFunction(() => [...document.querySelectorAll('#front p')].some((x) => x.textContent.startsWith('Open and compare')), null, { timeout: 30000 }).catch(() => {});
  const front = await p.evaluate(() => [...document.querySelectorAll('#front p')].find((x) => x.textContent.startsWith('Open and compare'))?.textContent.replace(/\s+/g, ' ').trim());
  await p.click('text=About and credits'); await ready(p);
  let s = await seen(p);
  const lead = await p.evaluate(() => document.querySelector('#about-body .about-lead').textContent);
  check('the front page and About say the same about allineate', !!front && front === lead.replace(/\s+/g, ' ').trim(), JSON.stringify([front, lead]));
  check('About opens over the front page, with ?about=about in the address', s.open && s.search === '?about=about' && await p.evaluate(() => document.documentElement.dataset.page === 'front'), s.search);
  await p.goBack(); await p.waitForFunction(() => !document.getElementById('about').open, null, { timeout: 5000 }).catch(() => {});
  s = await seen(p);
  check('"back" closes it, and the front page stays', !s.open && s.search === '' && await p.evaluate(() => document.documentElement.dataset.page === 'front' && !!document.querySelector('#front h1')), JSON.stringify([s.open, s.search]));
  await p.goto(BASE + '?about=software'); await p.waitForFunction(() => !!window.__about, null, { timeout: 60000 }); await ready(p);
  s = await seen(p);
  check('a link to a category of About opens it over the front page, not the app', s.cur === 'software' && await p.evaluate(() => document.documentElement.dataset.page === 'front' && !window.__shell), JSON.stringify([s.cur, s.search]));
  await p.keyboard.press('Escape'); await p.waitForFunction(() => !location.search, null, { timeout: 5000 }).catch(() => {}); s = await seen(p);
  check('closing it leaves the bare address of the front page', !s.open && s.search === '' && await p.evaluate(() => document.documentElement.dataset.page === 'front'), s.search);
  check('no page errors on the front page', p.errs.length === 0, p.errs.join(' ; '));
  await p.context().close();
}

// ---- 8. from another mode
{
  const p = await page('index.html?app=annotate');
  await p.click('#hw-more'); await p.click('#bn-about'); await ready(p);
  const n = await p.evaluate(() => document.querySelectorAll('#about-body .about-entry').length);
  check('from Annotate the panel opens and renders too', n >= SECTIONS.about.people, n);
  check('no page errors from Annotate', p.errs.length === 0, p.errs.join(' ; '));
  await p.context().close();
}
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.close();
process.exit(fails ? 1 : 0);

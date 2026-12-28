// The sandbox at /allineate/staging/ and a preview at /allineate/pr-1/, under the live site at /allineate/, in one browser profile
// (issue #377; docs/dev/DEPLOY.md, "PR previews"). The live site is opened first and keeps drafts and settings. Then:
// - neither nested site shows them, and nothing either one keeps, changes, clears or deletes touches them: every kind of storage
//   of the page and of the viewer's frame is compared as the browser itself holds it, read from a page without scripts;
// - each has its own drafts again after a reload, also at an oddly encoded address, and messages between tabs stay within one site;
// - the label says which site this is, on the front page and in every mode, and covers nothing; the live site has none;
// - the sandbox's service worker is its own; a link and a project file made in the sandbox open in the sandbox.
// Env: SITE (assembled tree with ng/), PORT, SHOT_DIR
import { chromium } from 'playwright';
import fs from 'fs'; import http from 'http'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { ctl, press } from './controls.mjs';
import { resolveRequest } from '../../scripts/serve_site.mjs';

const SITE = path.resolve(process.env.SITE), PORT = +(process.env.PORT || 8437), OUT = process.env.SHOT_DIR || '.';
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.webp': 'image/webp' };
const srv = http.createServer((q, r) => {   // one build under three addresses, as GitHub Pages serves a deployment
  const at = path.posix.normalize(decodeURIComponent(q.url.split('?')[0]));
  const m = /^\/allineate(?:\/(?:staging|pr-1)(?=\/))?(\/.*)$/.exec(at), f = m && resolveRequest(SITE, m[1]);
  if (!f) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
});
await new Promise((ok) => srv.listen(PORT, '127.0.0.1', ok));
const LIVE = `http://127.0.0.1:${PORT}/allineate/`, SANDBOX = LIVE + 'staging/', PR = LIVE + 'pr-1/';
const COMMIT = JSON.parse(fs.readFileSync(path.join(SITE, 'version.json'), 'utf8')).commit;

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), ctx = await browser.newContext({ viewport: { width: 1300, height: 850 }, acceptDownloads: true }), problems = [];
ctx.on('response', (r) => { if (r.status() >= 400 && r.url().startsWith(LIVE) && !/favicon|\.map$/.test(r.url())) problems.push(`http ${r.status()}: ${r.url().slice(0, 140)}`); });
ctx.on('page', (p) => { p.on('pageerror', (e) => problems.push('pageerror: ' + e.message.slice(0, 200))); p.on('dialog', (d) => d.accept().catch(() => {})); });
let bad = 0, n = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) bad++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 700) : '')); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const app = (p) => p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready && window.__modes); }, null, { timeout: 150000 });
const frame = (p) => p.frames().find((f) => /\/ng\/index\.html/.test(f.url()));

/** the drafts of a page, in each kind of storage, under the names the app gives them */
const keep = (p, who) => p.evaluate(async (w) => {
  localStorage.setItem('hw-reviewer', w); localStorage.setItem('hw-review-note:abc:tab', `answers of ${w}`); sessionStorage.setItem('hw-review-who', w);
  const db = await new Promise((ok, no) => { const q = indexedDB.open('sandbox-test', 1); q.onupgradeneeded = () => q.result.createObjectStore('sets'); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
  await new Promise((ok, no) => { const t = db.transaction('sets', 'readwrite'); t.objectStore('sets').put(`a set of ${w}`, 'set'); t.oncomplete = ok; t.onerror = () => no(t.error); }); db.close();
}, who);
const reads = (p) => p.evaluate(async () => {
  const names = (await indexedDB.databases()).map((d) => d.name);
  const set = !names.includes('sandbox-test') ? null : await new Promise((ok) => { const q = indexedDB.open('sandbox-test', 1); q.onsuccess = () => { const g = q.result.transaction('sets').objectStore('sets').get('set'); g.onsuccess = () => { q.result.close(); ok(g.result); }; }; });
  return { code: document.getElementById('pycode').value, name: localStorage.getItem('hw-reviewer'), notes: Object.keys(localStorage).filter((k) => k.startsWith('hw-review-note:')).length,
    annotator: document.getElementById('trace-annotator').value, who: sessionStorage.getItem('hw-review-who'), set };
});
/** everything this tab's origin keeps, as the browser holds it: from a page of the site that runs no script */
const raw = async (p) => {
  await p.goto(LIVE + 'version.json');
  return p.evaluate(async () => {
    const dbs = {};
    for (const { name, version } of await indexedDB.databases()) {
      const db = await new Promise((ok) => { const q = indexedDB.open(name); q.onsuccess = () => ok(q.result); }), stores = {};
      for (const s of db.objectStoreNames) stores[s] = await new Promise((ok) => { const g = db.transaction(s).objectStore(s).getAll(); g.onsuccess = () => ok(g.result); });
      db.close(); dbs[name] = { version, stores };
    }
    return { local: { ...localStorage }, session: { ...sessionStorage }, dbs, caches: await caches.keys(), cookie: document.cookie };
  });
};
const NESTED = /^(?:staging|pr-1)\//;
const live = (all) => Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([name]) => !NESTED.test(name)).sort()) : v]));

// ---- the live site keeps drafts
const p = await ctx.newPage();
await p.goto(LIVE + '?app=explore&sub=MITU01'); await app(p);
const example = await p.inputValue('#pycode');
await ctl(p, '#pycode', '# code of the live site'); await ctl(p, '#trace-annotator', 'live annotator'); await keep(p, 'live');
await frame(p).evaluate(() => localStorage.setItem('viewer', 'live'));   // Neuroglancer keeps the sign-in of a data server there
check('the live site has no label', !(await p.$('#site-label')));
const before = await raw(p);
check('the live site keeps its drafts under the names they always had', before.local['hw-py-code'] === '# code of the live site' && before.local['hw-reviewer'] === 'live' && before.local.viewer === 'live'
  && before.session['hw-annotator'] === 'live annotator' && !!before.dbs['sandbox-test'] && !Object.keys({ ...before.local, ...before.session, ...before.dbs }).some((k) => NESTED.test(k)), JSON.stringify(before));

// ---- the sandbox and the preview, in the same tab
const EMPTY = { code: example, name: null, notes: 0, annotator: '', who: null, set: null };
const nested = [['sandbox', SANDBOX, 'staging/'], ['preview', PR, 'pr-1/']];
for (const [who, base, prefix] of nested) {
  await p.goto(base + '?app=explore&sub=MITU01'); await app(p);
  const first = await reads(p); check(`${who}: shows nothing of the live site's drafts`, same(first, EMPTY), JSON.stringify(first));
  check(`${who}: nor does the viewer's frame`, await frame(p).evaluate(() => localStorage.getItem('viewer')) === null);
  await keep(p, 'gone'); await p.evaluate(async () => { localStorage.clear(); sessionStorage.clear(); await new Promise((ok) => { indexedDB.deleteDatabase('sandbox-test').onsuccess = ok; }); });
  await ctl(p, '#pycode', `# code of the ${who}`); await ctl(p, '#trace-annotator', `${who} annotator`); await keep(p, who);
  await frame(p).evaluate((w) => localStorage.setItem('viewer', w), who);
  const all = await raw(p);
  check(`${who}: after it kept, cleared and deleted, the live site's drafts are as they were`, same(live(all), live(before)), JSON.stringify(live(all)));
  check(`${who}: what it keeps carries its name`, all.local[prefix + 'hw-py-code'] === `# code of the ${who}` && all.local[prefix + 'viewer'] === who && all.session[prefix + 'hw-annotator'] === `${who} annotator` && !!all.dbs[prefix + 'sandbox-test'], Object.keys({ ...all.local, ...all.session, ...all.dbs }).join());
}
check('the site uses no cookies and no Cache storage, which would be shared', !before.cookie && !before.caches.length, JSON.stringify([before.cookie, before.caches]));
for (const [who, base] of [['live', LIVE], ...nested]) {
  await p.goto(base + '?app=explore&sub=MITU01'); await app(p); const r = await reads(p);
  check(`${who}: has its own drafts again`, same(r, { code: `# code of the ${who === 'live' ? 'live site' : who}`, name: who, notes: 1, annotator: `${who} annotator`, who, set: `a set of ${who}` }), JSON.stringify(r));
}
// a server reads an oddly encoded address in another way than the browser: here it gives the preview's page, and the live site's page with the preview's scripts
for (const odd of ['.%2F', '..%2F']) {
  await p.goto(`${PR}${odd}?app=explore&sub=MITU01`); await app(p); const r = await reads(p), says = await p.evaluate(() => document.getElementById('site-label')?.innerText || '');
  check(`preview: at the address ${odd}, too, it has its label and its own drafts`, r.name === 'preview' && r.code === '# code of the preview' && says.startsWith('Preview of pull request 1'), JSON.stringify([says, r]));
}

// ---- messages between tabs
{ const tabs = []; for (const base of [LIVE, SANDBOX, SANDBOX, PR]) { const t = await ctx.newPage(); await t.goto(base); await t.waitForSelector('#front'); tabs.push(t); }
  await Promise.all(tabs.map((t) => t.evaluate(() => { window.heard = []; (window.ch = new BroadcastChannel('allineate-review')).onmessage = (e) => window.heard.push(e.data); })));
  await tabs[1].evaluate(() => window.ch.postMessage('from the sandbox')); await tabs[2].waitForFunction(() => window.heard.length, null, { timeout: 5000 }).catch(() => {}); await p.waitForTimeout(300);
  const heard = await Promise.all(tabs.map((t) => t.evaluate(() => window.heard.length))); check('a message goes to the tabs of the same site only', same(heard, [0, 0, 1, 0]), heard.join());
  await Promise.all(tabs.map((t) => t.close())); }

// ---- the label
const label = (t) => t.evaluate(() => { const e = document.getElementById('site-label'); if (!e) return null; const b = e.getBoundingClientRect(), a = document.getElementById('app').getBoundingClientRect(), at = document.elementFromPoint(b.left + 30, b.top + b.height / 2);
  return { text: e.innerText.replace(/\s+/g, ' ').trim(), links: [...e.querySelectorAll('a')].map((x) => x.href), seen: b.height > 15 && b.bottom <= innerHeight + 0.5 && b.width >= innerWidth - 20 && e.contains(at), free: !a.height || a.bottom <= b.top + 0.5, h: b.height }; });
const REPO = 'https://github.com/sensein/allineate/', TEXT = { sandbox: `Sandbox, commit ${COMMIT.slice(0, 7)}`, preview: 'Preview of pull request 1' }, LINKS = { sandbox: [`${REPO}commit/${COMMIT}`, LIVE], preview: [`${REPO}pull/1`, LIVE] };
for (const [who, base] of nested) {
  const t = await ctx.newPage(); await t.goto(base); await t.waitForSelector('#front'); await t.waitForFunction((w) => document.getElementById('site-label')?.innerText.includes(w), TEXT[who], { timeout: 10000 }).catch(() => {});
  let l = await label(t); await t.screenshot({ path: path.join(OUT, `label-${who}-front.png`) });
  check(`${who}: the front page says what it is, with a link to the live site`, l && l.text.startsWith(TEXT[who]) && l.seen && same(l.links, LINKS[who]), JSON.stringify(l));
  check(`${who}: it stands above the front page and covers nothing of it`, await t.evaluate(() => { const f = document.getElementById('front').getBoundingClientRect(), b = document.getElementById('site-label')?.getBoundingClientRect(); return !!b && b.bottom <= f.top + 0.5; }));
  const fits = await t.evaluate(() => [document.documentElement.scrollHeight, innerHeight]); check(`${who}: the front page fits in the window with it`, fits[0] <= fits[1], fits.join());
  await t.goto(base + '?app=explore&sub=MITU01'); await app(t);
  for (const mode of ['explore', 'annotate', 'review', 'workbench']) { await t.evaluate((m) => window.__modes.setMode(m), mode); await t.waitForTimeout(700); l = await label(t); await t.screenshot({ path: path.join(OUT, `label-${who}-${mode}.png`) });
    check(`${who}: the label is seen in ${mode} and covers nothing`, l && l.text.startsWith(TEXT[who]) && l.seen && l.free && l.h < 40, JSON.stringify(l)); }
  await t.setViewportSize({ width: 700, height: 900 }); await t.waitForTimeout(500); l = await label(t); await t.screenshot({ path: path.join(OUT, `label-${who}-narrow.png`) }); check(`${who}: also in a narrow window`, l && l.seen, JSON.stringify(l));
  check(`${who}: the viewer's frame has no label of its own`, !(await frame(t).$('#site-label'))); await t.close();
}

// ---- service worker, links and project files
const AT = { sub: 'MITU01h3', stain: 'NN', sample: '4', session: '20211209h18m42s25' };
const sources = (t) => t.evaluate(() => (document.getElementById('ng')?.contentWindow?.viewer?.state.toJSON().layers || []).map((l) => JSON.stringify(l.source || '')).filter((s) => /virtual\//.test(s)));
const slab = async (t) => {   // the slab is open in the sandbox: its address, its volumes and the worker that serves them
  const ok = await t.waitForFunction((at) => { const c = window.__shell && window.__shell.current, h = window.__shell && window.__shell.hook(); return !!(c && c.at && Object.keys(at).every((k) => c.at[k] === at[k]) && h && h.ready && h.core.layerSourceUrls().length); }, AT, { timeout: 150000 }).then(() => true, () => false);
  await t.waitForTimeout(3000); const s = await sources(t), worker = await frame(t).evaluate(() => (navigator.serviceWorker.controller || {}).scriptURL);
  return [ok && t.url().startsWith(SANDBOX) && s.length > 0 && s.every((x) => x.includes(`${SANDBOX}virtual/`)) && worker === SANDBOX + 'sw.js', JSON.stringify({ ok, at: t.url().slice(0, 80), worker, s: s.map((x) => x.slice(0, 90)) })];
};
const a = await ctx.newPage(); await a.goto(`${SANDBOX}index.html#s=` + encodeURIComponent(JSON.stringify({ v: 1, ui: { ...AT, mode: 'slab' } })));
check('sandbox: a stitched slab opens, served by the sandbox\'s own worker', ...(await slab(a))); await a.screenshot({ path: path.join(OUT, 'sandbox-slab.png') });
const scopes = await a.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((r) => r.scope).sort()); check('each site has its own worker', same(scopes, [LIVE, PR, SANDBOX]), scopes.join());
const url = await a.evaluate(() => window.__shell.shareUrl()), b = await ctx.newPage(); await b.goto(url); check('a link made in the sandbox opens in the sandbox', ...(await slab(b))); await b.close();
await ctl(a, '#trace-annotator', 'tester'); const [dl] = await Promise.all([a.waitForEvent('download', { timeout: 120000 }), press(a, '#proj-save')]), file = path.join(OUT, 'sandbox.allineate.zip'); await dl.saveAs(file);
const c = await ctx.newPage(); await c.goto(SANDBOX + '?app=explore&sub=MITU01'); await app(c); await c.setInputFiles('#proj-load', file);
await c.waitForFunction(() => window.__project.last && !window.__project.busy, null, { timeout: 200000 }).catch(() => {}); check('a project file made in the sandbox opens in the sandbox', ...(await slab(c)));
const end = live(await raw(p)), was = live(before), kept = (k) => Object.keys(was[k]).every((name) => same(end[k][name], was[k][name]));   // the live site was open again meanwhile: it may have added to them
check('at the end the live site\'s drafts are as they were', kept('local') && kept('dbs'), JSON.stringify(end));

check('no Content Security Policy violations', csp.ok(), csp.summary());
check('no page errors or failed requests', !problems.length, [...new Set(problems)].slice(0, 5).join(' ; '));
await browser.close(); srv.close();
console.log(`sandbox: ${n - bad}/${n} passed`);
if (process.env.RESULT_JSON) fs.writeFileSync(process.env.RESULT_JSON, JSON.stringify({ checks: [{ name: 'sandbox', ok: !bad }] }));
process.exit(bad ? 1 : 0);

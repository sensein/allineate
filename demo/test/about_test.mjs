// About panel (issue #161): the About button in the status banner (which the UI modes put in their top bar) opens a dialog
// rendered from credits.json, every section shows at least one entry (Ontologies its note while none is used), the
// licence files it links are served, the panel also opens from another mode (Workbench), Esc closes it, and the
// page runs under its Content Security Policy without a violation. Quick: no model is run. Env: SITE=<assembled tree>, PORT
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
const ROOT = process.env.SITE, PORT = +(process.env.PORT || 8431);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const base = path.resolve(ROOT);
const srv = http.createServer((q, r) => { let f = path.resolve(base, '.' + decodeURIComponent(q.url.split('?')[0].split('#')[0])); if (q.url.split('?')[0].endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(base) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT, '127.0.0.1');
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const csp = watchCsp(browser);                                            // the site runs under its own policy (issue #71)
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 400) : '')); };
const SECTIONS = { data: 'Data', 'software-page': 'Software in the page', models: 'Models in the app', 'software-build': 'Software for training and evaluation',
  publications: 'Publications', ontologies: 'Ontologies', design: 'Design references', ai: 'How AI was used', people: 'People and contributors', licences: 'Licences' };
const credits = JSON.parse(fs.readFileSync(path.join(ROOT, 'credits.json'), 'utf8'));

async function openAbout(query) {
  const page = await browser.newPage(); const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/index.html${query}`);
  await page.waitForFunction(() => !!window.__about && !!document.getElementById('bn-about'), null, { timeout: 60000 });
  const inBanner = await page.evaluate(() => !!document.getElementById('bn-about').closest('#banner'));
  await page.click('#bn-about');
  await page.waitForFunction(() => document.getElementById('about').dataset.ready === '1', null, { timeout: 30000 });
  return { page, errs, inBanner };
}

{
  const { page, errs, inBanner } = await openAbout('?app=explore');
  check('the About button sits in the status banner (in the modes\' top bar)', inBanner);
  const s = await page.evaluate(() => ({
    open: document.getElementById('about').open,
    secs: [...document.querySelectorAll('#about-body section[data-section]')].map((x) => ({
      key: x.dataset.section, title: x.querySelector('h3')?.textContent, entries: x.querySelectorAll('.about-entry').length,
      empty: x.querySelector('.about-empty')?.textContent || '' })),
    links: [...document.querySelectorAll('#about-body a')].map((a) => a.getAttribute('href')),
    scripts: [...document.querySelectorAll('#about-body script, #about-body [onclick], #about-body iframe')].length,
  }));
  check('the dialog opens', s.open);
  for (const [key, title] of Object.entries(SECTIONS)) {
    const x = s.secs.find((q) => q.key === key);
    if (key === 'ontologies' && !credits.ontologies.length) check(`section "${title}" says why it is empty`, x && x.title === title && x.empty === credits.ontologies_note, JSON.stringify(x));
    else check(`section "${title}" renders with at least one entry`, x && x.title === title && x.entries >= 1, JSON.stringify(x));
  }
  const nSw = s.secs.find((q) => q.key === 'software-page')?.entries, nModels = s.secs.find((q) => q.key === 'models')?.entries;
  check('every software_page and models entry of credits.json is shown', nSw === credits.software_page.length && nModels === credits.models.length, `${nSw} ${nModels}`);
  // the funding of allineate (#444), each award linked to its page in NIH RePORTER
  const fund = await page.evaluate(() => { const li = [...document.querySelectorAll('#about-body section[data-section="people"] li')].find((x) => x.textContent.startsWith('Funding: '));
    return li ? { text: li.textContent, links: [...li.querySelectorAll('a')].map((a) => [a.textContent, a.href]) } : null; });
  check('People names the funding, each award with its page in NIH RePORTER', !!fund && fund.text.includes(credits.people.funding_note)
    && JSON.stringify(fund.links) === JSON.stringify(credits.people.funding.map((f) => [f.award, f.url])), JSON.stringify(fund));
  check('no script, inline handler or frame inside the panel', s.scripts === 0, s.scripts);
  check('links are http(s) or served licence files only', s.links.length > 20 && s.links.every((h) => /^https?:\/\//.test(h) || /^(vendor|nd)\/[A-Za-z0-9._-]+$/.test(h)), s.links.filter((h) => !/^https?:/.test(h)).join(' '));
  const local = s.links.filter((h) => !/^https?:/.test(h));
  const status = await page.evaluate(async (hs) => Promise.all(hs.map(async (h) => [h, (await fetch(h)).status])), local);
  check('each licence file the panel links is served', local.length >= credits.licences.filter((l) => l.file).length && status.every(([, st]) => st === 200), JSON.stringify(status));
  await page.keyboard.press('Escape');
  check('Esc closes the dialog', await page.evaluate(() => !document.getElementById('about').open));
  await page.click('#bn-about');
  check('it opens again (rendered once)', await page.evaluate(() => document.getElementById('about').open && document.querySelectorAll('#about-body section[data-section="data"]').length === 1));
  check('no page errors', errs.length === 0, errs.join(' ; '));
  await page.close();
}
{
  const { page, errs } = await openAbout('?app=workbench');
  const n = await page.evaluate(() => document.querySelectorAll('#about-body .about-entry').length);
  check('from Workbench the panel opens and renders too', n > 20, n);
  check('no page errors from Workbench', errs.length === 0, errs.join(' ; '));
  await page.close();
}
check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.close();
process.exit(fails ? 1 : 0);

// Share says at the button that the link is copied (issue #497), in Explore, Annotate and Review, on a computer and on a tablet held both
// ways, also with letters so wide that Share has no room behind it: for a few seconds, whatever the message row says next, over no other
// button, and without moving Share or the image. When the browser refuses to copy, or the page has no clipboard, it shows the link in a
// field, selected, and can try again. Needs the network (DANDI). Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8449), HERE = path.dirname(fileURLToPath(import.meta.url)), SHOTS = process.env.SHOT_DIR || '.';
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 400) : '')); };
/** the note, the button and the bar: what the note says, whether a person can read it, how far it is from Share, and the other buttons it lies on */
const look = (p) => p.evaluate(() => {
  const n = document.getElementById('copied'), share = document.getElementById('copy'), b = share.getBoundingClientRect(), at = [b.left, b.top, b.width, document.getElementById('ng').getBoundingClientRect().top].map(Math.round).join();
  const text = n ? n.textContent : '', line = document.getElementById('bn-line').textContent; if (!text) return { text, at, line };
  const words = document.createRange(); words.selectNodeContents(n); const r = words.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2), meets = (q) => q.left < r.right - 1 && q.right > r.left + 1 && q.top < r.bottom - 1 && q.bottom > r.top + 1;
  const on = [...document.querySelectorAll('button, a, input, select')].filter((e) => e !== share && e.checkVisibility() && meets(e.getBoundingClientRect())).map((e) => e.id || e.textContent), clear = !meets(b) || (getComputedStyle(share).color === 'rgba(0, 0, 0, 0)' && r.left >= b.left && r.right <= b.right && r.top >= b.top && r.bottom <= b.bottom);
  return { text, at, line, role: n.getAttribute('role'), seen: (hit === n || hit === share) && clear && r.left >= 0 && r.right <= innerWidth && r.width > 20, on, row: r.top < b.bottom && r.bottom > b.top, away: Math.round(Math.max(b.left - r.right, r.left - b.right, 0)), words: [r.left, r.top, r.width, r.height].map(Math.round).join() };
});
/** letters so wide that Share just keeps its row: other computers have other fonts */
const widen = (p) => p.evaluate(() => {
  const st = document.getElementById('wide') || document.head.appendChild(Object.assign(document.createElement('style'), { id: 'wide' })), share = document.getElementById('copy'), set = (v) => { st.textContent = `#hw-top, #hw-top * { letter-spacing:${v}px !important; }`; return share.getBoundingClientRect(); };
  const top = set(0).top; let v = 0; while (v < 1.2 && Math.abs(set(v + 0.05).top - top) < 5) v += 0.05; return `${v.toFixed(2)} px, ${Math.round(innerWidth - set(v).right)} px behind Share`;
});
const until = async (p, f, ms) => { const end = Date.now() + ms; let l = await look(p); while (!f(l) && Date.now() < end) { await sleep(150); l = await look(p); } return l; };
const clip = (p) => p.evaluate(() => navigator.clipboard.readText());
async function open(size, touch) {
  const c = await browser.newContext({ viewport: size, ...(touch ? { hasTouch: true, isMobile: true } : {}), permissions: ['clipboard-read', 'clipboard-write'] }), p = await c.newPage(); p.on('pageerror', (e) => check('page error', false, e.message));
  p.press = (s) => (touch ? p.tap(s) : p.click(s)); await p.goto(`http://127.0.0.1:${PORT}/index.html?app=explore&sub=MITU01h3&stain=NN&sample=4`);
  await p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.current && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 }); await sleep(1500); return p;
}

const LINK = /^http.*\/index\.html#\w+=./; let p;
for (const [name, size, touch, wide] of [['computer', { width: 1500, height: 900 }], ['tablet', { width: 1024, height: 768 }, true], ['tablet, wide letters', { width: 1024, height: 768 }, true, true], ['tablet, upright', { width: 768, height: 1024 }, true]]) {
  if (p) await p.context().close(); p = await open(size, touch); await until(p, (l) => /Set from/.test(l.line), 12000);   // Auto at opening says so in the same line
  for (const mode of ['explore', 'annotate', 'review']) {
    await p.evaluate((m) => window.__modes.setMode(m), mode); await sleep(800); if (wide) console.log(`      ${mode}: letters wider by ${await widen(p)}`); await p.evaluate(() => navigator.clipboard.writeText('something else')); const was = await look(p);
    await p.press('#copy'); const now = await until(p, (l) => l.text, 8000); await p.screenshot({ path: path.join(SHOTS, `link_copied_${size.width}${wide ? '_wide' : ''}_${mode}.png`) });
    check(`${name}, ${mode}: the page says that the link is copied, at the button, over no other one`, now.text === 'Link copied' && now.role === 'status' && now.seen && !now.on.length && now.row && now.away < 130, JSON.stringify(now));
    check(`${name}, ${mode}: Share and the image stay where they are`, now.at === was.at, `${was.at} ${now.at}`);
    const url = await clip(p); check(`${name}, ${mode}: the link is on the clipboard`, LINK.test(url) && url === await p.evaluate(() => window.__shell.lastCopied), url.slice(0, 60));
    await sleep(2500); const later = await look(p); check(`${name}, ${mode}: it is still there after the next message`, later.text === 'Link copied' && /^the link carries/.test(later.line), JSON.stringify(later));
    const end = await until(p, (l) => !l.text, 8000); check(`${name}, ${mode}: and goes by itself`, !!now.text && !end.text && end.at === was.at, JSON.stringify(end));
  }
}

// ---- the browser refuses, on the upright tablet: the person gets the link, not the one copied before
await p.evaluate(() => window.__modes.setMode('annotate')); await sleep(500); await p.evaluate(() => navigator.clipboard.writeText('an old link'));
// both ways to copy are refused until the test says otherwise, and then the browser takes its time
await p.evaluate(() => { const c = navigator.clipboard; window.__refuse = true; for (const k of ['write', 'writeText']) { const was = c[k].bind(c); c[k] = (x) => (window.__refuse ? Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError')) : new Promise((ok) => setTimeout(ok, 1500)).then(() => was(x))); } });
const dialog = () => p.evaluate(() => { const d = document.getElementById('share-dialog'), f = document.getElementById('share-dialog-field'); return !d || !d.open ? null : { title: d.querySelector('h2').textContent, note: (d.querySelector('.sh-note') || {}).textContent, value: f && f.value, all: !!f && document.activeElement === f && f.selectionStart === 0 && f.selectionEnd === f.value.length, wide: d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().right <= innerWidth }; });
const asks = async () => { let d = null; for (let i = 0; i < 40 && !(d = await dialog()); i++) await sleep(150); return d; };
await p.press('#copy'); let d = await asks(); await p.screenshot({ path: path.join(SHOTS, 'link_refused.png') });
check('refused: the page says so and why, and shows the link, selected', !!d && /not copied/.test(d.title) && /Write permission denied/.test(d.note) && LINK.test(d.value) && d.all && d.wide, JSON.stringify(d).slice(0, 160)); check('... and does not say that it is copied', !(await look(p)).text && await clip(p) === 'an old link');
if (d) {
  await p.press('#share-dialog-again'); await sleep(500); d = await asks(); check('refused again: the link is still there', !!d && d.all, JSON.stringify(d).slice(0, 80));
  await p.evaluate(() => { window.__refuse = false; }); await p.press('#share-dialog-again'); await sleep(500); check('while the browser has not answered, nothing says that it is copied', !(await look(p)).text && await clip(p) === 'an old link');
  const now = await until(p, (l) => l.text, 8000), url = await clip(p); check('the next try copies it, and the page says so', now.text === 'Link copied' && !(await dialog()) && url === (d && d.value), JSON.stringify(now));
}
// ---- a page without a clipboard (an address without https)
await p.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })); await p.press('#copy'); d = await asks();
check('no clipboard at all: the page shows the link, too', !!d && LINK.test(d.value) && d.all && /https/.test(d.note) && !(await look(p)).text, JSON.stringify(d).slice(0, 160)); if (d) await p.press('#share-dialog-close');
// ---- no link can be made: the page says why
await p.evaluate(() => { window.__shell.hook().viewState = undefined; }); await p.press('#copy'); const why = await asks(), text = await p.evaluate(() => (document.getElementById('share-dialog') || { textContent: '' }).textContent);
check('no link can be made: the page says why, and not that it is copied', !!why && !why.value && /not copied.*No slab is on screen yet\./.test(text) && !(await look(p)).text, text);

check('no Content Security Policy violations', csp.ok(), csp.summary());
console.log(fails ? `${fails} failed` : 'all passed'); await browser.close(); srv.kill(); process.exit(fails ? 1 : 0);

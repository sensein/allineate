// A stain that was hidden comes when it is wanted, however busy the connections to the archive are (issue #371). The files that describe a
// hidden stain are read with low priority. Here such a read never gets a connection, as with a slow archive that has other reads to answer:
// it waits until the page gives it up. Checks, in Review and in Explore, that the picture of a stain is asked for once the stain is shown,
// and that a stain which something else needs does not wait while it stays hidden. Env: SITE=<assembled tree>, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { watchCsp } from './csp_watch.mjs';
const PORT = +(process.env.PORT || 8492), HERE = path.dirname(fileURLToPath(import.meta.url)), LIMIT = 60000, t0 = Date.now();
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const csp = watchCsp(browser), errs = []; let fails = 0, n = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '') + ` [${((Date.now() - t0) / 1000).toFixed(0)} s]`); };

/** a page whose reads with low priority wait until they are given up; `p.blocks`: the strips whose blocks were asked for */
async function open(url) {
  const p = await browser.newPage({ viewport: { width: 1200, height: 800 } }); p.blocks = new Set(); p.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
  p.on('request', (q) => { const m = /\/zarr\/([0-9a-f-]{36})\/\d+\/0\/0\//.exec(q.url()); if (m) p.blocks.add(m[1]); });
  await p.addInitScript(() => {
    const real = window.fetch, held = (window.__held = new Set());
    window.fetch = (u, o) => (o?.priority !== 'low' ? real(u, o) : new Promise((_, no) => {
      const id = /zarr\/([0-9a-f-]{36})\//.exec(String(u))?.[1]; held.add(id);
      o.signal?.addEventListener('abort', () => { held.delete(id); no(o.signal.reason); }, { once: true });
    }));
  });
  await p.goto(`http://127.0.0.1:${PORT}/${url}`); return p;
}
/** the image layers with their strips, and the strips whose files still wait */
const stains = (p) => p.evaluate(() => {
  const h = window.__shell.hook(), held = document.getElementById('ng').contentWindow.__held;
  return h.core.layers().filter((l) => l.type === 'image').map((l) => { const ids = /\/slab\/([0-9a-f+-]+)/.exec(JSON.stringify(l.source))?.[1].split('+') ?? []; return { name: l.name, shown: l.visible !== false, ids, waits: ids.some((i) => held.has(i)) }; });
});
const until = async (f, ms = LIMIT) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) if (await f()) return true; return false; };
const asked = (p, ids) => until(() => ids.some((i) => p.blocks.has(i)));
const say = (l) => JSON.stringify(l.map((s) => [s.name, s.shown, s.waits]));

{ // Review: F shows the next stain
  const p = await open('?review=example'); await p.waitForSelector('#hw-card-start', { timeout: LIMIT }); await p.fill('#hw-set-name', 'Ann'); await p.click('#hw-card-start');
  const ready = () => p.waitForFunction(() => { const s = window.__modes.structures.state; return s.ready && !document.querySelector('#hw-set-right').disabled; }, null, { timeout: 90000 }).then(() => true, () => false);
  check('Review: the first stain comes', await ready()); await until(async () => (await stains(p)).filter((s) => s.waits).length === 2, 20000);
  const l = await stains(p), [nn, other] = l.filter((s) => !s.shown);
  check('the hidden stains wait behind it', l.length === 3 && l[0].shown && !l[0].waits && nn.waits && other.waits, say(l));
  const even = await p.evaluate(([ids, ms]) => Promise.race([window.__shell.hook().even(ids).then((a) => typeof a.ok), new Promise((r) => setTimeout(() => r('no answer'), ms))]), [other.ids, LIMIT]);
  const m = await stains(p); check('one that something else needs waits no longer, though it stays hidden', even === 'boolean' && !m[2].shown && !m[2].waits && m[1].waits, `${even} ${say(m)}`);
  const before = nn.ids.some((i) => p.blocks.has(i)); await p.keyboard.press('f'); const at = Date.now(), came = await asked(p, nn.ids);
  check('F: the blocks of the next stain are asked for', !before && came, `${before} after ${((Date.now() - at) / 1000).toFixed(1)} s ${say(await stains(p))}`);
  check('... and its picture comes', came && await ready()); await p.screenshot({ path: path.join(process.env.SHOT_DIR || '.', 'hidden_stain.png') }); await p.close();
}
{ // Explore: a stain that is added hidden, and then switched on in its row
  const p = await open('?app=explore'); await p.waitForFunction(() => !!window.__shell && !!document.body.dataset.hwMode, null, { timeout: LIMIT });
  await p.evaluate(() => window.__shell.openSample({ sub: 'MITU01', sample: '105', stain: 'YO', channels: ['NN'] }).then(() => 0)); await until(async () => (await stains(p).catch(() => [])).length === 2);
  const press = () => p.locator('#ch-rows > .ch-row').nth(1).locator('.ch-mute').evaluate((b) => b.click());
  const l = await stains(p), nn = l.find((s) => !s.shown); check('Explore: a stain added to the slab is hidden, and waits', l.length === 2 && nn?.waits, say(l));
  await press(); await until(async () => !(await stains(p))[1].waits, 5000); await press(); const m = await stains(p); await press();
  check('switched on, off and on again before its files are there: its blocks are asked for', !m[1].shown && !m[1].waits && await asked(p, nn.ids), say(m));
  await p.close();
}
check('no page errors', !errs.length, errs.join('; ')); check('no Content Security Policy violations', csp.ok(), csp.summary());
await browser.close(); srv.kill(); console.log(`hidden_stain: ${n - fails}/${n} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(fails ? 1 : 0);

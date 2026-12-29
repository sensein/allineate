// The panel with the settings of the image (packages/app/site/color-ui.js), as a person uses it: the same for a slab, a stack, an MRI or an X-ray volume.
import { createHash } from 'crypto';
/** opens the panel over the image, or closes it: the button at the lower left, in every mode */
export const open = async (p, on = true) => { if (await p.getAttribute('#hw-display', 'aria-expanded') !== String(on)) await p.evaluate(() => document.getElementById('hw-display').click()); };
/** for a picture of the image alone: the panel lies over it */
export const BARE = { style: '#hw-fl { visibility:hidden !important; }' };
/** the line of a stain, or of channel `at` */
export const line = (p, at) => p.locator('#ci-rows .ci-hd').filter({ has: p.locator(typeof at === 'number' ? `:is([data-show="${at}"], [data-swatch="${at}"])` : `input[data-stain="${at}"]`) }).first();
export const more = (p) => p.evaluate(() => { document.getElementById('ci-more').open = true; });
/** its settings are the ones below: with one channel they always are */
export const choose = async (p, at) => { await line(p, at).waitFor({ state: 'attached' }); const b = line(p, at).locator('button.ci-name'); if (await b.count()) await b.evaluate((e) => e.click()); };
export const show = (p, at) => line(p, at).locator('input[type=checkbox]');
export const only = (p, at) => line(p, at).locator('[data-only]');
const input = (l, v) => l.evaluate((e, x) => { e.value = String(x); e.dispatchEvent(new Event('input', { bubbles: true })); }, v);
/** opens the colors of a channel, under its line */
export const colors = async (p, at) => { const b = line(p, at).locator('.ci-swatch'); if (await b.getAttribute('aria-expanded') !== 'true') await b.evaluate((e) => e.click()); };
export const paint = async (p, at, color) => { await colors(p, at); await input(p.locator('#ci-color'), color); };
/** `gray` or `fire` */
export const dye = async (p, at, name) => { await colors(p, at); await p.locator(`#ci-colors [data-look="${name}"]`).evaluate((e) => e.click()); };
/** the two buttons for the colors of all */
export const distinct = (p) => p.locator('#ci-distinct').evaluate((e) => e.click()), original = (p) => p.locator('#ci-original').evaluate((e) => e.click());
export const marked = (p) => p.$$eval('#ci-all .on', (l) => l.map((e) => e.textContent).join());
/** moves a slider: black, white, gamma, brightness, contrast, opacity. Black and white are parts of the way from the lowest to the highest value */
export const slide = async (p, at, key, v) => { await choose(p, at); await input(p.locator(`#ci-${key}`), v); };
/** the range of a stain counts the logarithm of 16 bits: where `log` is on the slider */
export const place = (log) => log / Math.log(65536);
export const auto = async (p, at) => { await choose(p, at); await p.locator('#ci-auto').evaluate((e) => e.click()); };
/** the controls that are there for the image, those behind "More" after a bar */
export const controls = (p) => p.evaluate(() => {
  const own = document.getElementById('ci'), behind = document.getElementById('ci-more'), there = (e) => { for (let q = e; q && q !== own; q = q.parentElement) if (q.hidden) return false; return true; };
  const name = (e) => e.dataset.show !== undefined ? 'Show' : e.dataset.swatch !== undefined ? 'Color' : e.dataset.only !== undefined ? 'Only' : e.dataset.ground ? `Background ${e.textContent}` : e.type === 'text' || e.classList.contains('ci-name') ? '' : e.getAttribute('aria-label') || e.closest('label')?.firstChild.textContent.trim() || e.closest('label')?.textContent.trim() || e.textContent.trim();
  const short = (e) => { const n = name(e); return /^Show /.test(n) ? 'Show' : n; };   // the box names its channel or stain
  const names = (all) => [...new Set(all.filter(there).map(short).filter(Boolean))], all = [...own.querySelectorAll('input, select, button')];
  return { always: names(all.filter((e) => !behind.contains(e))), more: names(all.filter((e) => behind.contains(e))) };
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** the page of the viewer, and a call of its views side by side */
export const ng = (p) => p.frames().find((f) => /\/ng\/index\.html/.test(f.url())), sets = (p, f, ...a) => p.evaluate(([f, a]) => { const s = window.__shell.hook().sets; return s[f](...a); }, [f, a]);
/** all views are there, and nothing more comes */
export async function still(p, n) {
  await p.waitForFunction((k) => { const h = window.__shell && window.__shell.hook(), i = h && h.ready && h.sets && h.sets.info(); return i && i.on && !i.loading && i.seen.length === k && h.sets.names().length === k; }, n, { timeout: 180000 });
  for (let i = 0, k = 0; i < 180 && k < 4; i++) { await wait(700); k = await ng(p).evaluate(() => window.viewer.display.isReady() && window.viewer.layerManager.managedLayers.every((l) => !l.visible || l.layer)).catch(() => false) ? k + 1 : 0; }
}
let count = 0;
/** the views whose picture is another one */
export const changed = (a, b) => Object.keys(a).filter((k) => a[k] !== b[k]).join();
/** what each view shows, by its name; `dir`: where the pictures are kept, if at all */
export async function pictures(p, dir) {
  await wait(700); await still(p, (await sets(p, 'names')).length); const o = await p.locator('#ng').boundingBox(), out = {};
  const at = await ng(p).evaluate(() => { const boxes = [...window.viewer.display.panels].filter((q) => q.sliceView).map((q) => q.element.getBoundingClientRect()); return [...document.querySelectorAll('.hwv-head')].map((h) => { const r = h.getBoundingClientRect(), b = boxes.find((q) => Math.abs(q.left - r.left) < 3 && Math.abs(q.top - r.bottom) < 3); return [b.left, b.top, b.width, b.height]; }); });
  const names = (await sets(p, 'names')).map((v) => v.name);
  for (const [i, [x, y, w, h]] of at.entries()) { const b = await p.screenshot({ ...BARE, clip: { x: o.x + x + 4, y: o.y + y + 4, width: w - 8, height: h - 8 } }); if (dir) (await import('fs')).writeFileSync(`${dir}/each_${String(++count).padStart(3, '0')}_${names[i]}.png`, b); out[names[i]] = createHash('md5').update(b).digest('hex').slice(0, 8); }
  return out;
}

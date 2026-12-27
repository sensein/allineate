// The panel with the settings of the image (demo/color-ui.js), as a person uses it: the same for a slab, a stack, an MRI or an X-ray volume.
/** opens the panel over the image, or closes it: the button at the lower left, in every mode */
export const open = async (p, on = true) => { if (await p.getAttribute('#hw-display', 'aria-expanded') !== String(on)) await p.evaluate(() => document.getElementById('hw-display').click()); };
/** for a picture of the image alone: the panel lies over it */
export const BARE = { style: '#hw-fl { visibility:hidden !important; }' };
/** the line of a stain, or of channel `at` */
export const line = (p, at) => p.locator('#ci-rows .ci-hd').filter({ has: p.locator(typeof at === 'number' ? `[data-show="${at}"]` : `input[data-stain="${at}"]`) }).first();
export const more = (p) => p.evaluate(() => { document.getElementById('ci-more').open = true; });
/** its settings are the ones below: with one channel they always are */
export const choose = async (p, at) => { await line(p, at).waitFor({ state: 'attached' }); const b = line(p, at).locator('button.ci-name'); if (await b.count()) await b.evaluate((e) => e.click()); };
export const show = (p, at) => line(p, at).locator('input[type=checkbox]');
export const only = (p, at) => line(p, at).locator('[data-only]');
const input = (l, v) => l.evaluate((e, x) => { e.value = String(x); e.dispatchEvent(new Event('input', { bubbles: true })); }, v);
export const paint = (p, at, color) => input(line(p, at).locator('input[type=color]'), color);
/** moves a slider: black, white, gamma, brightness, contrast, opacity. Black and white are parts of the way from the lowest to the highest value */
export const slide = async (p, at, key, v) => { await choose(p, at); await input(p.locator(`#ci-${key}`), v); };
/** the range of a stain counts the logarithm of 16 bits: where `log` is on the slider */
export const place = (log) => log / Math.log(65536);
export const auto = async (p, at) => { await choose(p, at); await p.locator('#ci-auto').evaluate((e) => e.click()); };
export const preset = async (p, name, at) => { if (at !== undefined) await choose(p, at); await more(p); await p.click(`#ch-presets [data-preset="${name}"]`); };
/** the controls that are there for the image, those behind "More" after a bar */
export const controls = (p) => p.evaluate(() => {
  const own = document.getElementById('ci'), behind = document.getElementById('ci-more'), there = (e) => { for (let q = e; q && q !== own; q = q.parentElement) if (q.hidden) return false; return true; };
  const name = (e) => e.dataset.show !== undefined ? 'Show' : e.dataset.color !== undefined ? 'Color' : e.dataset.only !== undefined ? 'Only' : e.dataset.preset ? `Preset ${e.textContent}` : e.dataset.ground ? `Background ${e.textContent}` : e.type === 'text' || e.classList.contains('ci-name') ? '' : e.getAttribute('aria-label') || e.closest('label')?.firstChild.textContent.trim() || e.closest('label')?.textContent.trim() || e.textContent.trim();
  const short = (e) => { const n = name(e); return /^Show /.test(n) ? 'Show' : n; };   // the box names its channel or stain
  const names = (all) => [...new Set(all.filter(there).map(short).filter(Boolean))], all = [...own.querySelectorAll('input, select, button')];
  return { always: names(all.filter((e) => !behind.contains(e))), more: names(all.filter((e) => behind.contains(e))) };
});

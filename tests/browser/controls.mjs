// The tracing tests (trace, trace_plane, shapes, shape_edit, label_sources, regions_list), smoke and preview_path exercise
// the shell through its controls, by id. Since #176 the page is the modes UI, which shows a control only in its mode, and stands for
// several of them with its own (Annotate's tool rail and class palette set #trace-on, #trace-tool, #trace-cls). So these
// tests set a control the way the modes UI does, whatever the mode shows: its value, then `input` and `change`; a button is
// clicked in the page (once it exists and is enabled). The tracing tests open the page in Annotate. The modes UI's own controls (the rail,
// the palette, the panels) are tested in ui_modes_test.
export async function ctl(page, sel, value) {
  await ready(page, sel);
  return page.evaluate(([s, v]) => {
    const e = document.querySelector(s);
    if (!e) throw new Error(`no control ${s}`);
    if (e.type === 'checkbox') e.checked = !!v; else e.value = String(v);
    e.dispatchEvent(new Event('input', { bubbles: true }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
  }, [sel, value]);
}
/** wait (as Playwright's own actions do) until an element matching `sel` (holding `text`) exists and is enabled */
// The pointer also leaves the viewer first, as it does when a person reaches for a control (a test that compares screenshots
// must not see Neuroglancer's hover highlight).
async function ready(page, sel, text = '', timeout = 30000) {
  await page.mouse.move(1, 1);
  await page.waitForFunction(([s, t]) => [...document.querySelectorAll(s)].some((x) => (!t || x.textContent.includes(t)) && !x.disabled), [sel, text], { timeout });
}
/** click the first element matching `sel` (and holding `text`, if given) */
export async function press(page, sel, text = '') {
  await ready(page, sel, text);
  return page.evaluate(([s, t]) => {
    const e = [...document.querySelectorAll(s)].find((x) => (!t || x.textContent.includes(t)) && !x.disabled);
    if (!e) throw new Error(`no button ${s} ${t}`);
    e.click();
  }, [sel, text]);
}
/** choose the option of a select that says `text` */
export async function option(page, sel, text) {
  await page.waitForFunction(([s, t]) => [...(document.querySelector(s)?.options ?? [])].some((o) => o.textContent === t), [sel, text], { timeout: 30000 });
  await ctl(page, sel, await page.$eval(sel, (e, t) => [...e.options].find((o) => o.textContent === t).value, text));
}
/** choose Freehand in Annotate, which opens with Select; nothing when it is chosen */
export const freehand = (page) => page.evaluate(() => {
  const b = window.__modes && window.__modes.mode === 'annotate' && document.querySelector('#hw-rail button[data-tool="freehand"]');
  if (b && b.getAttribute('aria-pressed') !== 'true') b.click();
});
/** what a new outline becomes: filled, or the line alone (the page opens with the line alone) */
export const filled = (page, on = true) => ctl(page, '#trace-fill', on);
/** choose a label in Annotate: the labels open under their button, and close when one is chosen */
export async function label(page, n) {
  if (await page.isHidden('#hw-label-pop')) await page.click('#hw-label');
  await page.click(`#hw-label-pop .hw-cls >> nth=${n}`);
}
/** "Open" in the top bar, and there one of the ways in: `data` (the pictures), `link` or `here` (this computer) */
export async function openData(page, way = 'link') {
  await page.click('#open-data');
  await page.click(`#od-way-${way}`);
}
/** the page in Annotate: `http://host:port/` -> `http://host:port/?app=annotate&sub=MITU01` (a URL with a query or hash is kept) */
export const inAnnotate = (url) => (/[?#]/.test(url) ? url : url + '?app=annotate&sub=MITU01');
/** an open page goes to Annotate */
export const toAnnotate = (page) => page.evaluate(() => window.__modes.setMode('annotate'));
/** Annotate is ready: its last step in a new viewer is the tool Select, after its layout of one plane. What a test sets before that is undone */
const settled = (page) => page.waitForFunction(() => { const h = window.__shell?.hook(), o = document.body.dataset.hwMode === 'annotate' && h?.ready && h.trace?.options(); return !!o && o.on && o.tool === 'edit'; }, null, { timeout: 60000 });
/** Freehand draws, in Annotate */
export async function drawing(page) {
  await settled(page); await ctl(page, '#trace-on', true); await ctl(page, '#trace-tool', 'freehand');
}
/** the four panels of Neuroglancer in Annotate */
export async function fourPanels(page) {
  await settled(page); await page.evaluate(() => document.getElementById('ng').contentWindow.viewer.layout.restoreState('4panel'));
}
/**
 * a large window: the viewer has room beside the panels, and the whole slab is seen in it
 */
export const VIEW = { width: 2544, height: 944 };
/**
 * As a person does it: zoom in with the wheel beside the middle of the image, then press Fit. `ok` when the zoom changed the view and
 * Fit brings back the middle of the image, at the size in which it opened (`opened`, from `lookOf`) or near it.
 */
export async function zoomThenFit(page, opened) {
  const b = await (await page.$('#ng')).boundingBox(); await page.mouse.move(b.x + b.width * 0.7, b.y + b.height * 0.6);
  await page.keyboard.down('Control'); for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -240); await page.waitForTimeout(100); } await page.keyboard.up('Control');
  await page.waitForTimeout(500); const near = await lookOf(page); await page.click('#hw-fit'); await page.waitForTimeout(500); const all = await lookOf(page);
  return { ok: near.scale < opened.scale / 2 && all.scale / opened.scale > 0.7 && all.scale / opened.scale < 1.5 && all.off < 0.02 && near.off > 0.02, text: JSON.stringify({ opened, near, all }) };
}
/** the zoom, and how far from its middle the image is looked at (in parts of its size) */
export const lookOf = (page) => page.evaluate(() => { const c = window.__shell.current, h = window.__shell.hook(), n = h.core.dimensionNames(), at = h.core.position(), of = { z: 0, y: 1, x: 2 };
  const lo = (d) => (c.ids.length > 1 ? 0 : Math.round((c.off[of[d]] || 0) / (c.sp[of[d]] || 1)));
  return { scale: h.core.viewer.navigationState.zoomFactor.value, off: Math.max(...['x', 'y'].map((d) => Math.abs(at[n.indexOf(d)] - lo(d) - c.shape[of[d]] / 2) / c.shape[of[d]])) }; });
/** a key pressed in the element matching `sel` (keydown then keyup, as the page's handlers read them) */
export async function key(page, sel, k) {
  return page.evaluate(([s, kk]) => {
    const e = document.querySelector(s);
    if (!e) throw new Error(`no element ${s}`);
    for (const type of ['keydown', 'keyup']) e.dispatchEvent(new KeyboardEvent(type, { key: kk, bubbles: true, cancelable: true }));
  }, [sel, k]);
}
/** the address `url` with the choices `ui`, as a link holds them: how a person still gets to a model that left the menu (a retired one, #177) */
export const linkWith = (url, ui) => `${url}#s=${encodeURIComponent(JSON.stringify({ v: 1, ui }))}`;
/** run a model by its name, as deep as the page is set to: for a test that needs a result, whatever the menu offers */
export const runNamed = (page, id) => page.evaluate((m) => { const h = window.__shell.hook(); h.setDepth(document.getElementById('depth').value); h.runModel(m); }, id);

/** "Arranged by" (#269): the line as text, "Subject, -Along the brain"; a choice in the menu of a property, or in that of + (no key); its arrow */
export const arranged = (p, id = '#hw-ex-by') => p.$$eval(`${id} .arr-one`, (l) => l.map((e) => (e.querySelector('.arr-way').getAttribute('aria-pressed') === 'true' ? '-' : '') + e.querySelector('.arr-name').textContent).join(', '));
export const arrangeBy = async (p, key, choice, id = '#hw-ex-by') => { await p.click(key ? `${id} [data-key="${key}"] .arr-name` : `${id} .arr-add`); await p.click(`${id} .arr-menu button:has-text("${choice}")`); };
export const turnAround = (p, key, id = '#hw-ex-by') => p.click(`${id} [data-key="${key}"] .arr-way`);
/** "Align two images", with the two that it offers, by hand */
export async function byHand(page) {
  await page.click('#two-open');
  await page.click('#two-hand');
  await page.waitForSelector('#cmp-align:visible', { timeout: 10000 });
}

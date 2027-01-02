// The gallery (issue #703): the checks that explore_test.mjs (the component, and Explore's list as a gallery) and
// explore_datasets_test.mjs (opening the chosen images) run on their pages.
import { build } from 'esbuild';
import path from 'path';
import { arrangeBy } from './controls.mjs';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tiles = '#hw-ex-gallery .hw-gal-tile';
const ids = (p) => p.$$eval(tiles, (l) => l.map((e) => JSON.parse(e.dataset.id)));
const pressed = (p) => p.$$eval(tiles, (l) => l.flatMap((e, i) => (e.getAttribute('aria-pressed') === 'true' ? [i] : [])));
const count = (p) => p.textContent('#hw-ex-gallery-count');
const until = (p, f, a, timeout = 60000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
const shown = (p) => p.isVisible('#hw-ex-gallery');
const press = (p, name) => p.click(`#hw-ex-gallery-${name}`);
const tile = (p, i) => p.locator(tiles).nth(i);
/** the paths of the files of the image on screen, in their order */
const opened = (p) => p.evaluate(() => window.__shell.current?.image?.files.map((f) => f.dandi.path) ?? []);
/** "Open" of several chosen, and what the page then asks about their size */
async function openChosen(p, n) {
  await p.click('#hw-ex-gal-open');
  await until(p, (k) => !!document.querySelector('dialog[open] #od-ok') || window.__shell.current?.image?.files.length === k, n);
  if (await p.isVisible('#od-ok')) {
    for (const f of await p.$$('dialog[open] input[type=text], dialog[open] input[type=number]')) if ((await f.isVisible()) && !(await f.inputValue())) await f.fill('1');
    await p.click('#od-ok');
  }
  return until(p, (k) => window.__shell.current?.image?.files.length === k && document.body.dataset.hwExplore === 'view', n);
}
const firstPage = async (p) => {
  while (!(await p.isDisabled('#hw-ex-gallery-prev'))) await press(p, 'prev');
};
/** a drag of the mouse round the given tiles, which are neighbors in one row; `during`: before it is released */
async function lasso(p, from, to, during) {
  const a = await tile(p, from).boundingBox(), b = await tile(p, to).boundingBox();
  await p.mouse.move(a.x + 8, a.y + 30);
  await p.mouse.down();
  const corners = [[b.x + b.width - 8, b.y + 30], [b.x + b.width - 8, b.y + b.height - 8], [a.x + 8, a.y + a.height - 8]];
  for (const [x, y] of corners) await p.mouse.move(x, y, { steps: 4 });
  if (during) await during();
  await p.mouse.up();
}
const tissue = ([, , sample, stain]) => (sample.toLowerCase().endsWith('_' + stain.toLowerCase()) ? sample.slice(0, -stain.length - 1) : sample);

/** `p`: a page that shows Explore's list with an image open, at 1280 x 800 */
export async function galleryOfList(p, { check, shots }) {
  const pick = async (sel, value) => {
    if (!(await p.isVisible(sel))) await p.click('#hw-ex-filter');
    await p.selectOption(sel, value);
  };
  await pick('#hw-ex-sub', 'U01hm15x');
  // every image of the list: each card's stains, in the order of the cards
  const listed = await p.$$eval('#hw-ex-list .hw-ex-card', (l) => l.flatMap((c) => [...c.querySelectorAll('.hw-ex-stain')].map((b) => `${c.dataset.sample} ${b.dataset.stain}`)));
  await p.click('#hw-ex-as-gallery');
  const over = await p.evaluate(() => !!document.querySelector('main #ng') && !!window.__shell.current);
  check('gallery: the switch shows the images of the list over the viewer, which stays loaded',
    over && (await shown(p)) && !(await p.isVisible('#hw-ex-list')) && (await p.isVisible('#hw-ex-by')) && (await p.getAttribute('#hw-ex-as-gallery', 'aria-pressed')) === 'true');
  check('gallery: one tile for each image, 24 to a page',
    (await ids(p)).length === 24 && (await p.textContent('#hw-ex-gallery-where')) === `Page 1 of ${Math.ceil(listed.length / 24)}` && (await p.textContent('#hw-ex-gallery-all')) === `All ${listed.length}`,
    `${listed.length} images`);
  const got = [];
  for (;;) {
    got.push(...(await ids(p)));
    if (await p.isDisabled('#hw-ex-gallery-next')) break;
    await press(p, 'next');
  }
  check('gallery: the order of the list, page by page', JSON.stringify(got.map((i) => `${tissue(i)} ${i[3]}`)) === JSON.stringify(listed), JSON.stringify(got.slice(0, 4)));
  check('gallery: pictures made from the archive while an image is open', await until(p, () => !!document.querySelector('#hw-ex-gallery .hw-gal-pic img[src^="data:image/"]'), null, 180000));

  // headings: the list arranged by stain has one for each, and a sample under each of its stains
  await arrangeBy(p, '', 'Stain');
  const heads = await p.$$eval('#hw-ex-list .hw-ex-group b', (l) => l.map((e) => e.textContent));
  // what stands under the first heading of the list
  const under = await p.$$eval('#hw-ex-list > li', (l) => {
    const next = l.findIndex((e, i) => i > 0 && e.classList.contains('hw-ex-group'));
    return l.slice(1, next).map((c) => `${c.dataset.sample} ${c.dataset.stain}`);
  });
  const groups = await p.$$eval('#hw-ex-gallery .hw-gal-group b', (l) => l.map((e) => e.textContent));
  const firstOnes = (await ids(p)).slice(0, under.length).map((i) => `${tissue(i)} ${i[3]}`);
  check('gallery: the headings and the order of the list when it has headings',
    heads.length > 1 && groups.length > 0 && groups.every((g, i) => g === heads[i]) && JSON.stringify(firstOnes) === JSON.stringify(under), `${heads} | ${groups}`);
  await p.locator('#hw-ex-gallery .hw-gal-group button').first().click();
  check('gallery: a heading chooses all of its group', under.length > 1 && (await count(p)) === `${under.length} images chosen`, await count(p));
  await press(p, 'none');
  await arrangeBy(p, 'contrast', 'Remove');

  await p.selectOption('#hw-ex-gallery-size', '12');
  await firstPage(p);
  await tile(p, 1).click();
  const first = (await pressed(p)).join() === '1' && (await count(p)) === '1 image chosen';
  await tile(p, 1).click();
  check('gallery: a click chooses, and a second one takes it off', first && (await pressed(p)).length === 0);
  await tile(p, 1).click();
  await press(p, 'next');
  await tile(p, 0).click({ modifiers: ['Shift'] });
  check('gallery: Shift takes the range from the last one touched, across pages', (await count(p)) === '12 images chosen' && (await pressed(p)).join() === '0', await count(p));
  await press(p, 'none');
  await press(p, 'all');
  check('gallery: All takes all that the filters leave, on every page', (await count(p)) === `${listed.length} images chosen`);
  await press(p, 'none');
  await tile(p, 0).click();
  await press(p, 'invert');
  check('gallery: Invert', (await count(p)) === `${listed.length - 1} images chosen` && !(await pressed(p)).includes(0));
  await press(p, 'none');
  await press(p, 'page');
  check('gallery: This page', (await count(p)) === '12 images chosen');
  await press(p, 'none');

  await firstPage(p);
  await tile(p, 0).click();
  await tile(p, 1).click();
  const stain = (await ids(p))[0][3];
  await pick('#hw-ex-stain', stain);
  check('gallery: a stain filter leaves that stain, and the choice stays',
    (await ids(p)).every((i) => i[3] === stain) && (await count(p)) === '2 images chosen · 1 of them not shown because of the filters', await count(p));
  await pick('#hw-ex-stain', '');
  await firstPage(p);
  check('gallery: ... and is all there again without it', (await count(p)) === '2 images chosen' && (await pressed(p)).join() === '0,1', await count(p));
  await press(p, 'none');

  await lasso(p, 0, 1);
  check('gallery: a lasso adds the tiles whose center is inside, and its drag is no click', (await pressed(p)).join() === '0,1', (await pressed(p)).join());
  await p.keyboard.down('Alt');
  await lasso(p, 0, 0);
  await p.keyboard.up('Alt');
  check('gallery: with Alt a lasso drops them', (await pressed(p)).join() === '1', (await pressed(p)).join());
  await lasso(p, 2, 3, () => p.keyboard.press('Escape'));
  check('gallery: Escape cancels a lasso, and the release chooses nothing', (await pressed(p)).join() === '1' && !(await p.$('.hw-gal-lasso')), (await pressed(p)).join());
  await tile(p, 2).click();
  check('gallery: the next click counts again', (await pressed(p)).join() === '1,2');

  await press(p, 'only');
  check('gallery: Show only chosen', (await ids(p)).length === 2);
  await press(p, 'only');
  await press(p, 'remove');
  check('gallery: Remove chosen from view', (await p.textContent('#hw-ex-gallery-all')) === `All ${listed.length - 2}` && (await count(p)) === '0 images chosen · 2 removed from view', await count(p));
  await press(p, 'back');
  check('gallery: Bring all back', (await p.textContent('#hw-ex-gallery-all')) === `All ${listed.length}`);

  const here = () => p.evaluate(() => JSON.stringify(window.__shell.current.at));
  const focused = () => p.evaluate(() => [...document.querySelectorAll('#hw-ex-gallery .hw-gal-tile')].indexOf(document.activeElement));
  await firstPage(p);
  const before = await here();
  await tile(p, 0).focus();
  await p.keyboard.press('Space');
  await p.keyboard.press('ArrowRight');
  await p.keyboard.press('Enter');
  const two = (await pressed(p)).join();
  await p.keyboard.press('ArrowDown');
  const down = await focused();
  await p.keyboard.press('ArrowUp');
  const up = await focused();
  check('gallery: Space and Enter choose, the arrows move in the matrix', two === '0,1' && down > 2 && up === 1, `${two} ${down} ${up}`);
  await p.keyboard.press('j');
  check('gallery: the keys of the viewer do nothing under it', (await shown(p)) && (await here()) === before && !(await p.isVisible('#hw-ex-said')));
  check('gallery: a tile says which image it is, and the count is read out',
    /sample .+, /.test(await tile(p, 0).getAttribute('aria-label')) && (await p.getAttribute('#hw-ex-gallery-count', 'role')) === 'status', await tile(p, 0).getAttribute('aria-label'));

  check('gallery: chosen slabs open alone, and the page says so', (await p.isVisible('.hw-gal-acts p')) && /open alone/.test(await p.textContent('.hw-gal-acts p')) && !(await p.isVisible('#hw-ex-gal-open')));
  await tile(p, 1).click();
  check('gallery: one chosen has "Open"', (await p.isVisible('#hw-ex-gal-open')) && (await p.textContent('#hw-ex-gal-open')) === 'Open' && !(await p.isVisible('.hw-gal-acts p')));
  await tile(p, 3).click();
  await p.screenshot({ path: path.join(shots, 'explore-gallery-desktop.png') });
  await tile(p, 3).click();
  const want = (await ids(p))[0];
  await p.click('#hw-ex-gal-open');
  const opened = await until(p, (w) => { const c = window.__shell.current; return !!c && c.at.sample === w[2] && c.at.stain === w[3] && document.body.dataset.hwExplore === 'view'; }, want, 120000);
  check('gallery: "Open" opens it as a press in the list does, and the viewer is back', opened && !(await shown(p)), await here());
  await p.click('#hw-ex-back');
  await p.click('#hw-ex-as-gallery');
  check('gallery: the choice is there again', (await count(p)) === '1 image chosen' && (await pressed(p)).join() === '0', await count(p));
  await tile(p, 2).dblclick();
  check('gallery: a double click opens that image alone', (await until(p, () => document.body.dataset.hwExplore === 'view')) && !(await shown(p)));
  await p.click('#hw-ex-back');
  await p.click('#hw-ex-as-gallery');
  check('... and changes no choice', (await count(p)) === '1 image chosen', await count(p));

  await p.setViewportSize({ width: 390, height: 844 });
  /** the page's width, and what sticks out of the window */
  const across = () => p.evaluate(() => [
    document.documentElement.scrollWidth,
    [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > 391).slice(0, 6).map((e) => `${e.tagName}#${e.id}.${e.getAttribute('class')}`).join(' '),
  ]);
  await p.click('#hw-ex-as-list');
  const listWide = await across();
  await p.click('#hw-ex-as-gallery');
  await tile(p, 2).click();
  const wide = await p.evaluate(() => {
    const m = document.getElementById('hw-ex-gallery-matrix');
    return [document.documentElement.scrollWidth, m.scrollWidth - m.clientWidth, m.clientHeight];
  });
  const galleryWide = await across();
  console.log(`INFO  390 px: list ${listWide.join(' ')} | gallery ${galleryWide.join(' ')}`);
  check('gallery: 390 px wide, without more sideways scrolling than the page has without it', wide[0] <= Math.max(390, listWide[0]) && wide[1] <= 0 && wide[2] > 150, wide.join());
  await p.evaluate(() => window.scrollTo(0, 0));
  await p.screenshot({ path: path.join(shots, 'explore-gallery-narrow.png') });
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.click('#hw-ex-as-list');
  check('gallery: List brings the list back', !(await shown(p)) && (await p.isVisible('#hw-ex-list')));
}

/** while no image is open, nothing is read from the archive for a picture: the tile has the name */
export async function galleryWithoutImage(p, { check, reads }) {
  const before = reads();
  await p.click('#hw-ex-as-gallery');
  const named = await until(p, () => {
    const l = [...document.querySelectorAll('#hw-ex-gallery .hw-gal-pic')];
    return l.length === 24 && l.every((e) => e.querySelector('.hw-gal-nopic')?.textContent);
  }, null, 30000);
  check('gallery without an image: a placeholder with the name, and nothing read from the archive', named && reads() === before, `${reads() - before} reads`);
}

/** the component by itself: two on one page, and nothing left behind */
export async function twoGalleries(p, { check }) {
  const out = await build({ entryPoints: [path.join(ROOT, 'packages/app/src/gallery/gallery.ts')], bundle: true, write: false, format: 'iife', globalName: 'G' });
  await p.setContent('<div id="a"></div><div id="b"></div>');
  await p.evaluate(() => {
    window.heard = new Map(); // listener -> its type
    for (const t of [window, document]) {
      const add = t.addEventListener.bind(t), remove = t.removeEventListener.bind(t);
      t.addEventListener = (type, f, o) => (window.heard.set(f, type), add(type, f, o));
      t.removeEventListener = (type, f, o) => (window.heard.delete(f), remove(type, f, o));
    }
  });
  await p.addScriptTag({ content: out.outputFiles[0].text });
  await p.addStyleTag({ content: '.hw-gal-matrix { display:flex; position:relative; } .hw-gal-tile { width:90px; height:90px; }' });
  await p.evaluate(() => {
    const items = ['1', '2', '3'].map((n) => ({ id: n, name: `<b>${n}</b>`, caption: 'c', mark: n === '1' ? 'seen' : undefined, picture: () => null, open() {} }));
    window.two = ['a', 'b'].map((id) => {
      const g = window.G.gallery({ id: `g-${id}`, select: id === 'b' ? 'one' : 'many' });
      document.getElementById(id).append(g.element);
      g.show(items);
      return g;
    });
  });
  const chosen = () => p.evaluate(() => window.two.map((g) => g.chosen().map((i) => i.id).join()).join('|'));
  await p.click('#g-a [data-id="1"]');
  await p.click('#g-a [data-id="2"]');
  await p.click('#g-b [data-id="2"]');
  await p.click('#g-b [data-id="3"]');
  check('two galleries on one page do not affect each other; one can be limited to one', (await chosen()) === '1,2|3', await chosen());
  check('texts are text, and a mark is read with the name', (await p.getAttribute('#g-a [data-id="1"]', 'aria-label')) === '<b>1</b>, c, seen' && !(await p.$('.hw-gal b b')));
  // destroyed while a lasso is drawn: its key listener goes too
  const box = await p.locator('#g-a [data-id="1"]').boundingBox();
  const heard = () => p.evaluate(() => [...window.heard.values()].join());
  // some listeners are Playwright's own: what counts is what comes and goes
  const before = await heard();
  await p.mouse.move(box.x + 5, box.y + 5);
  await p.mouse.down();
  await p.mouse.move(box.x + 60, box.y + 60, { steps: 3 });
  const during = await heard();
  await p.evaluate(() => window.two[0].destroy());
  await p.mouse.up();
  const after = await heard();
  const gone = await p.evaluate(() => !document.getElementById('g-a') && !!document.getElementById('g-b'));
  check('destroy() leaves no listener on the window or document, and no element', !before.includes('keydown') && during.endsWith('keydown') && after === before && gone, `${before} | ${during} | ${after}`);
}

/** `p`: Explore on a dataset whose images can be opened together (two sections) and one that only opens elsewhere, one of them open */
export async function galleryOpensSeveral(p, { check, files }) {
  const filter = () => p.evaluate(() => document.getElementById('hw-ex-set').value);
  const set = await filter();
  await p.click('#hw-ex-as-gallery');
  const l = await ids(p);
  const ng = l.findIndex((i) => i[3] === 'DAPI'), one = l.findIndex((i) => i[2] === '1' && i[3] === 'Nissl'), three = l.findIndex((i) => i[2] === '3');
  check('gallery: every image of the dataset; one without a picture has its name', l.length === 5 && ng >= 0 && (await p.$$eval('#hw-ex-gallery .hw-gal-nopic', (x) => x.length)) === 5, JSON.stringify(l));
  const link = p.locator('#hw-ex-gallery .hw-gal-cell').nth(ng).locator('a.hw-gal-open');
  await tile(p, ng).click();
  check('gallery: what opens elsewhere keeps its link', (await link.getAttribute('rel')) === 'noopener noreferrer' && (await p.isVisible('.hw-gal-acts > a')) && !(await p.isVisible('#hw-ex-gal-open')));
  await tile(p, one).click();
  await tile(p, three).click();
  check('gallery: several chosen: the ways to see them, without what opens alone',
    (await p.isVisible('#hw-ex-gal-open')) && (await p.textContent('#hw-ex-gal-open')) === 'One after the other, as a stack' && /1 of the chosen opens alone/.test(await p.textContent('.hw-gal-acts p')),
    await p.textContent('.hw-gal-acts'));
  const there = await openChosen(p, 2);
  const names = await opened(p);
  const want = [l[one][4], l[three][4]].map((x) => files[x]);
  check('gallery: they open together, in the order shown, the viewer is back, and the filters stay',
    there && names.join() === want.join() && !(await shown(p)) && (await filter()) === set, `${names} | ${await filter()}`);
  await p.click('#hw-ex-back');
  await p.click('#hw-ex-as-gallery');
  check('gallery: and the choice is kept', (await count(p)) === '3 images chosen', await count(p));
}

/** `p`: Explore with one image of each of two datasets in its list, and nothing chosen */
export async function galleryRefusesMixed(p, { check }) {
  const onScreen = () => p.evaluate(() => JSON.stringify(window.__shell.current?.image?.files.map((f) => f.dandi.path) ?? null));
  await p.click('#hw-ex-as-gallery');
  const l = await ids(p);
  await press(p, 'all');
  const before = await onScreen();
  const ways = (await p.isVisible('#hw-ex-gal-open')) || (await p.isVisible('#hw-ex-gal-beside'));
  const said = await p.textContent('.hw-gal-acts p');
  check('gallery: images of two datasets do not open together, and the bar says so',
    new Set(l.map((i) => i[0])).size === 2 && (await count(p)) === '3 images chosen' && !ways && said === 'Images of different datasets cannot be open together yet.' && (await onScreen()) === before,
    await p.textContent('.hw-gal-acts'));
  await press(p, 'none');
  await tile(p, l.findIndex((i) => i[3] === 'Nissl')).click();
  check('gallery: ... and one of them alone still opens', (await p.isVisible('#hw-ex-gal-open')) && !(await p.isVisible('.hw-gal-acts p')));
}

/** `p`: the photos of a dataset, which stand in another order than their slabs. `samples`, `files`: the two to choose, in the order shown */
export async function galleryOpensShownOrder(p, { check, samples, files }) {
  await p.click('#hw-ex-as-gallery');
  const l = await ids(p);
  const at = samples.map((s) => l.findIndex((i) => i[2] === s));
  for (const i of at) await tile(p, i).click();
  const there = at[0] >= 0 && at[0] < at[1] && (await openChosen(p, 2));
  const names = await opened(p);
  check('gallery: filtered photos open in the order shown, not in that of their slabs', there && names.join() === files.join(), `${l.map((i) => i[2])} | ${names}`);
}

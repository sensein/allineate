// About (issues #161, #444): the credits in five categories, in a row at the top: About, Data, Models and papers, Software and
// AI use. A search beside the row looks in all of them and says how many entries each one has (every text of credits.json is an
// entry; headings and intros of this file are not), and each category has an address (?about=data). Everything comes from credits.json, the one machine-readable source: tests/test_credits.py keeps it
// complete, and the unit test of this file that each of its parts is shown in one category. The DOM is built with createElement
// and textContent only (no HTML strings), and links are limited to http(s) addresses and the license files the site serves, so
// nothing in credits.json can inject markup or script. The button sits in the status banner, which the modes put in their top
// bar; the front page has one of its own.

/** the row, in its order */
export const CATEGORIES = [
  { key: 'about', name: 'About' }, { key: 'data', name: 'Data' }, { key: 'models', name: 'Models and papers' },
  { key: 'software', name: 'Software' }, { key: 'ai', name: 'AI use' },
];
/** the category of each part of credits.json; its `about` is the file's note on itself */
export const PLACES = {
  updated: 'about', project: 'about', people: 'about', data: 'data', ontologies: 'data', ontologies_note: 'data', models: 'models',
  publications: 'models', software_page: 'software', software_build: 'software', design_references: 'software', licences: 'software', ai: 'ai',
};
const UNSHOWN = ['about'];
/** the parts of credits.json that no category shows: a new part needs a place in PLACES and in `grouped` */
export const unplaced = (c) => Object.keys(c).filter((k) => !UNSHOWN.includes(k) && !Object.hasOwn(PLACES, k));

// ------------------------------------------------------------ what is shown, as data
// An entry: `parts` in its line, each a string, a link { href, text } or a name { name }; a long entry also has `license`, and its
// `lines` open with a click; `src` is what of credits.json it shows; `cls` 'about-aside' for a note in the list. A section: `title`
// (h3, or h4 with `minor`), `intro` (words of this file, not searched), `long` entries.
const a = (href, text) => ({ href, text });
const b = (name) => ({ name });
/** "a · b · c" from the parts that are there */
function joined(parts) {
  const out = []; for (const p of parts.filter((x) => x !== null && x !== undefined && x !== '')) { if (out.length) out.push(' · '); out.push(p); }
  return out;
}
const line = (...parts) => parts.filter((p) => p !== null && p !== undefined && p !== '');
const long = (src, name, text, license, lines) => ({ src, long: true, parts: [b(name), text ? ' ' + text : ''], license: license || '', lines: lines.filter((l) => l && l.length) });
const plain = (src, parts, extra = {}) => ({ src, parts: line(...parts), lines: [], ...extra });
/** a note of credits.json, in the list so that the search finds it, but set like the note it is */
const aside = (src, parts) => plain(src, parts, { cls: 'about-aside' });

function shortCite(pubs, id) {
  const p = pubs.get(id); if (!p) return id;
  const m = /^([^\s,]+)[^(]*\((\d{4})\)/.exec(p.citation);
  return m ? `${m[1]} et al. ${m[2]}` : id;
}
const cites = (pubs, ids) => ((ids || []).length ? 'cite: ' + ids.map((x) => shortCite(pubs, x)).join('; ') : '');

function software(s, pubs) {
  return long(s, s.name + (s.version ? ' ' + s.version : ''), s.used_for, s.licence, [
    joined([s.commit ? 'commit ' + s.commit.slice(0, 12) : '', s.pinned_in ? 'pinned in ' + s.pinned_in : '', s.bundled_in ? 'bundled in ' + s.bundled_in : '']),
    joined([s.url ? a(s.url, 'project') : '', s.licence_file ? a(s.licence_file, 'license file') : s.licence_url ? a(s.licence_url, 'license') : '',
      s.notice_file ? a(s.notice_file, 'notices') : '', s.doi ? 'doi:' + s.doi : '']),
    line(s.citation), line(cites(pubs, s.cites)),
  ]);
}

/**
 * The categories with their sections, from credits.json `c`. Within a category the headings are those of the page before (#161).
 * `site.commit`: the commit of this site (version.json), when it names one.
 */
export function grouped(c, site = {}) {
  const pubs = new Map(c.publications.map((p) => [p.id, p])), pp = c.people, ai = c.ai, repo = c.project.url;
  const sections = {
    about: [
      { key: 'project', bare: true, entries: [
        plain(c.project, [c.project.summary], { cls: 'about-lead' }),
        plain(c.project, [`${c.project.name} is open source (license ${c.project.licence}). `, a(repo, 'Source code'), ' · ', a(c.project.citation_file, 'how to cite (CITATION.cff)')]),
        plain(c.updated, [...(site.commit ? ['This site: commit ', a(`${repo}/commit/${site.commit}`, site.commit.slice(0, 7)), ' · '] : []), `credits updated ${c.updated}`], { cls: 'about-site' }),
      ] },
      { key: 'people', title: 'People and contributors', entries: [
        ...pp.maintainers.map((m) => plain(m, [b(m.name), ' (' + m.role + ')'])),
        plain(pp.contributors, [b('Contributors: '), pp.contributors.join(', ') + '. ' + pp.contributors_source + ' ', a(pp.contributors_url, 'contributors on GitHub')]),
        plain(pp.agents, [pp.agents]),
        plain(pp.dataset_contributors, [pp.dataset_contributors]),
        plain(pp.funding_note, [b('Funding: '), pp.funding_note],                 // each award with its page in NIH RePORTER
          { sub: (pp.funding || []).map((f) => plain(f, [a(f.url, f.award), ' ' + f.title])) }),
      ] },
    ],
    data: [
      { key: 'data', title: 'Data', long: true, entries: c.data.map((d) => long(d, d.name, d.used_for, d.licence, [
        joined([d.version ? 'version ' + d.version : '', a(d.url, 'link'), d.doi ? 'doi:' + d.doi : '']),
        line(d.citation), line(d.doi_note),
        line(d.contributors ? 'Contributors: ' + d.contributors.join(', ') + (d.funding ? '. Funding: ' + d.funding : '') : ''),
      ])) },
      { key: 'ontologies', title: 'Ontologies', long: true, entries: [...c.ontologies.map((o) => software(o, pubs)), aside(c.ontologies_note, [c.ontologies_note])] },
    ],
    models: [
      { key: 'models', title: 'Models in the app', intro: 'The segmentation models of the model registry, with their model cards.', long: true,
        entries: c.models.map((m) => long(m, m.name, m.used_for, '', [
        line(`${m.origin}; runs with ${m.runs_with}`), line('registry ids: ' + m.ids.join(', ')),
        joined([...m.cards.map((u) => a(u, 'card: ' + u.split('/').pop().replace(/\.md$/, ''))), cites(pubs, m.cites)]),
      ])) },
      { key: 'publications', title: 'Publications', intro: 'Where the methods and models come from (DOIs checked against Crossref).', entries: c.publications.map((p) => ({
        src: p, parts: [p.citation + ' ', a(p.url, p.doi ? 'doi:' + p.doi : p.url)], lines: [line(p.used_for)] })) },
    ],
    software: [
      { key: 'software-page', title: 'Software in the page', intro: 'Bundled, vendored or served by this site; nothing loads from a CDN.', long: true,
        entries: c.software_page.map((s) => software(s, pubs)) },
      { key: 'software-build', title: 'Software for training and evaluation', intro: 'Used to build, test, train and evaluate; not part of the page.', long: true,
        entries: c.software_build.map((s) => software(s, pubs)) },
      { key: 'design', title: 'Design references', long: true, entries: c.design_references.map((s) => software(s, pubs)) },
      { key: 'licences', title: 'Licenses', intro: 'The license texts served with the site, and the licenses of the code and data it uses.', entries: c.licences.map((l) => plain(l,
        [b(l.name + ' '), `(${l.licence}) `, a(l.file || l.url, l.file ? l.file : 'license text')])) },
    ],
    ai: [
      { key: 'ai', title: 'How AI was used', entries: [
        aside(ai.summary, [ai.summary]),
        ...ai.used_for.map((u) => plain(u, [b(u.area + ': '), u.text])),
        plain(ai.models_in_app, [b('Models in the app: '), ai.models_in_app]),
        ...ai.not_used_for.map((t) => plain(t, [b('Not used: '), t])),
      ] },
      { key: 'checking', title: 'How the work was checked', minor: true, entries: [...ai.checking.map((k) => plain(k, [b(k.how + ': '), k.text])),
        aside(ai.record, [ai.record + ' ', a(ai.history_url, 'Repository history')])] },
    ],
  };
  return CATEGORIES.map((k) => ({ ...k, sections: sections[k.key] }));
}

// ------------------------------------------------------------ search
/** the words of a search, in lower case; an entry matches when it has all of them */
export const words = (q) => String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
const pieceText = (p) => (typeof p === 'string' ? p : p.text ?? p.name ?? '');
/** what a person can read of an entry, open or closed */
export function entryText(e) {
  const lines = [e.parts, ...e.lines].map((l) => l.map(pieceText).join(''));
  return [lines[0], e.license ? 'license ' + e.license : '', ...lines.slice(1), ...(e.sub || []).map(entryText)].filter(Boolean).join(' ');
}
export const matches = (e, w) => { const t = entryText(e).toLowerCase(); return w.every((x) => t.includes(x)); };
/** how many entries of each category have all the words */
export const counts = (cats, w) => Object.fromEntries(cats.map((k) => [k.key, k.sections.reduce((n, s) => n + s.entries.filter((e) => matches(e, w)).length, 0)]));

// ------------------------------------------------------------ the address
/** the category an address names (?about=data; another value: the first), or null */
export function aboutIn(search) {
  const k = new URLSearchParams(search).get('about');
  return k === null ? null : CATEGORIES.some((c) => c.key === k) ? k : CATEGORIES[0].key;
}
const keyOf = (part) => { try { return decodeURIComponent(part.split('=')[0].replace(/\+/g, ' ')); } catch { return part; } };
/** `href` with ?about=<key>, or without it (null); the other parts of the address stay as they are */
export function withAbout(href, key) {
  const u = new URL(href), keep = u.search.replace(/^\?/, '').split('&').filter((p) => p && keyOf(p) !== 'about');
  if (key) keep.push('about=' + encodeURIComponent(key));
  u.search = keep.length ? '?' + keep.join('&') : '';
  return u.href;
}
/** the commit version.json names, but not in a pull request's preview: GitHub builds that from a merge nobody knows (site-label.ts) */
export const siteCommit = (v, path) => (v && typeof v.commit === 'string' && /^[0-9a-f]{40}$/.test(v.commit) && !/\/pr-\d+\//.test(path) ? v.commit : '');

// ------------------------------------------------------------ the page
/** an element with properties (className, textContent, href, ...) and children (nodes or strings) */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (v !== undefined && v !== null) n[k] = v;
  for (const c of kids) if (c !== null && c !== undefined && c !== '') n.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return n;
}
/** a link to an http(s) address or to a license file the site serves (vendor/, nd/); anything else becomes plain text */
const SITE_FILE = /^(vendor|nd)\/[A-Za-z0-9._-]+$/;
function link(href, text) {
  let ok = SITE_FILE.test(href || '');
  if (!ok) { try { const u = new URL(href); ok = u.protocol === 'https:' || u.protocol === 'http:'; } catch { ok = false; } }
  if (!ok) return document.createTextNode(text);
  return el('a', { href, textContent: text, target: '_blank', rel: 'noopener noreferrer' });
}
const piece = (p) => (typeof p === 'string' ? p : 'href' in p ? link(p.href, p.text) : el('span', { className: 'about-name', textContent: p.name }));
const meta = (l) => el('div', { className: 'about-meta' }, ...l.map(piece));

/** each match of the words in a <mark>, in the text nodes of `node` only */
function mark(node, w) {
  const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), texts = [];
  while (walk.nextNode()) texts.push(walk.currentNode);
  for (const t of texts) {
    const s = t.data, low = s.toLowerCase(), cuts = [];
    for (const x of w) for (let i = low.indexOf(x); i >= 0; i = low.indexOf(x, i + x.length)) cuts.push([i, i + x.length]);
    if (!cuts.length) continue;
    cuts.sort((p, q) => p[0] - q[0]); const frag = document.createDocumentFragment(); let at = 0;
    for (const [i, j] of cuts) { if (i < at) continue; frag.append(s.slice(at, i), el('mark', { textContent: s.slice(i, j) })); at = j; }
    frag.append(s.slice(at)); t.replaceWith(frag);
  }
}

function entryEl(e, w) {
  if (!e.long) {
    const li = el('li', { className: 'about-entry' + (e.cls ? ' ' + e.cls : '') }, ...e.parts.map(piece), ...e.lines.map(meta),
      e.sub && e.sub.length ? el('ul', { className: 'about-list' }, ...e.sub.map((x) => entryEl(x, []))) : null);
    if (w.length) mark(li, w);
    return li;
  }
  const more = el('div', { className: 'about-more' }, ...e.lines.map(meta));
  const sum = el('summary', {}, el('span', { className: 'about-sum' }, ...e.parts.map(piece)), e.license ? el('span', { className: 'about-lic', textContent: 'license ' + e.license }) : null);
  const d = el('details', {}, sum, more);
  if (w.length) { mark(d, w); d.open = !!more.querySelector('mark'); }   // a match in the closed part opens the entry
  return el('li', { className: 'about-entry' }, d);
}

function sectionEl(s, entries, w) {
  const sec = el('section', { className: 'about-sec' }, s.title ? el(s.minor ? 'h4' : 'h3', { textContent: s.title }) : null);
  sec.dataset.section = s.key;
  if (s.intro) sec.append(el('p', { className: 'about-note', textContent: s.intro }));
  if (entries.length) sec.append(el('ul', { className: 'about-list' + (s.long ? ' long' : '') + (s.bare ? ' bare' : '') }, ...entries.map((e) => entryEl(e, w))));
  return sec;
}

/** how long credits.json may take, then the page says that it could not be loaded */
const WAIT = 20000;
/** the JSON at `url`, or an error; `ms`: at most that long, the body included */
function json(url, init = {}, ms = 0) {
  const stop = new AbortController(), timer = ms ? setTimeout(() => stop.abort(), ms) : 0;
  return fetch(url, { ...init, signal: stop.signal }).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).finally(() => clearTimeout(timer));
}
const NOT_LOADED = 'The list of credits could not be loaded. Check the connection, then try again.';

function install(dlg) {
  const $ = (id) => document.getElementById(id), tabs = $('about-tabs'), find = $('about-find'), box = $('about-body'), said = $('about-said');
  let cur = CATEGORIES[0].key, credits = null, commit = '', cats = null, failed = false, loading = null, version = null;
  const tab = (k) => $('about-tab-' + k);
  tabs.replaceChildren(...CATEGORIES.map((k) => {
    const t = el('button', { type: 'button', id: 'about-tab-' + k.key, textContent: k.name }, el('span', { className: 'n', hidden: true }));
    t.setAttribute('role', 'tab'); t.setAttribute('aria-controls', 'about-body'); t.dataset.key = k.key;
    t.addEventListener('click', () => pick(k.key));
    return t;
  }));

  function show() {
    const w = words(find.value), n = cats && w.length ? counts(cats, w) : null;
    for (const k of CATEGORIES) {
      const t = tab(k.key), on = k.key === cur, c = t.querySelector('.n');
      t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1;
      c.hidden = n === null; c.textContent = n === null ? '' : String(n[k.key]); t.classList.toggle('none', n !== null && !n[k.key]);
    }
    box.setAttribute('aria-labelledby', 'about-tab-' + cur);
    if (dlg.open) tab(cur).scrollIntoView({ block: 'nearest', inline: 'nearest' });
    edge(); box.scrollTop = 0;
    if (failed) {
      say(NOT_LOADED);
      box.replaceChildren(el('div', { className: 'about-failed' }, el('p', { textContent: NOT_LOADED }),
        el('button', { type: 'button', id: 'about-again', textContent: 'Try again', onclick: () => { failed = false; show(); void load(true).then(() => tab(cur).focus()); } })));
      return;
    }
    if (!cats) { say(''); box.replaceChildren(el('p', { className: 'about-note', textContent: 'Loading the credits…' })); return; }
    const cat = cats.find((k) => k.key === cur), secs = [];
    for (const s of cat.sections) {
      const shown = w.length ? s.entries.filter((e) => matches(e, w)) : s.entries;
      if (!w.length || shown.length) secs.push(sectionEl(s, shown, w));
    }
    box.replaceChildren(...secs);
    if (!w.length) { say(''); return; }
    const there = cats.filter((k) => n[k.key]), all = there.reduce((m, k) => m + n[k.key], 0), q = find.value.trim();
    if (secs.length) { say(`${entries(n[cur])} in ${cat.name} ${n[cur] === 1 ? 'matches' : 'match'}, ${all} in all categories.`); return; }
    const none = `No entry in ${cat.name} matches “${q}”.` + (there.length ? ' Found in:' : '');
    say(none + (there.length ? ' ' + there.map((k) => `${k.name} (${n[k.key]})`).join(', ') + '.' : ''));
    box.append(el('div', { className: 'about-elsewhere' }, el('span', { className: 'about-note', textContent: none }),
      ...there.map((k) => el('button', { type: 'button', textContent: `${k.name} (${n[k.key]})`, onclick: () => { pick(k.key); tab(k.key).focus(); } }))));
  }
  const entries = (k) => `${k} ${k === 1 ? 'entry' : 'entries'}`;
  /** for a screen reader: what the search found, or that the list could not be loaded (role="status") */
  function say(text) { if (said.textContent !== text) said.textContent = text; }
  /** where the row is wider than its place (a phone), it scrolls sideways, and fades out on the right while there is more */
  function edge() { tabs.classList.toggle('more', tabs.scrollLeft + tabs.clientWidth < tabs.scrollWidth - 2); }
  tabs.addEventListener('scroll', edge); addEventListener('resize', edge);

  // credits.json alone decides what is shown; version.json only names the commit, which is put in when it comes. "Try again"
  // (`again`) asks past the browser's cache, which may hold the broken answer
  function load(again = false) {
    version ??= json('version.json').then((v) => { commit = siteCommit(v, location.pathname); if (commit && credits) { cats = grouped(credits, { commit }); site(); } })
      .catch(() => { version = null; });
    return (loading ??= json('credits.json', again ? { cache: 'reload' } : {}, WAIT)
      .then((c) => { cats = grouped(c, { commit }); credits = c; dlg.dataset.ready = '1'; delete dlg.dataset.failed; show(); })
      .catch(() => { loading = null; failed = true; dlg.dataset.failed = '1'; show(); }));
  }
  /** the line with the commit of the site, in its place, without drawing the rest again (which would scroll to the top) */
  function site() {
    const old = box.querySelector('li.about-site'), e = cats[0].sections[0].entries.find((x) => x.cls === 'about-site');
    if (old && e) old.replaceWith(entryEl(e, words(find.value)));
  }

  // the address names the category (?about=data): opening adds a step to the history, so that "back" closes About; another category
  // takes the place of the one in the address; closing takes it out again
  const ours = () => !!(history.state && history.state.hwAbout);
  const marked = () => ({ ...(history.state && typeof history.state === 'object' ? history.state : {}), hwAbout: true });
  function address(push) {
    const to = withAbout(location.href, cur);
    if (to === location.href) return;
    if (push) history.pushState(marked(), '', to); else history.replaceState(ours() ? marked() : history.state, '', to);
  }
  function pick(key) { cur = key; address(false); show(); }
  function open(key = cur, fromAddress = false) {
    cur = CATEGORIES.some((k) => k.key === key) ? key : CATEGORIES[0].key;
    const was = dlg.open;
    if (!was) dlg.showModal();
    if (!fromAddress) address(!was);
    const again = failed; failed = false;
    show(); tab(cur).focus();
    return load(again);
  }
  dlg.addEventListener('close', () => {
    if (aboutIn(location.search) === null) return;                              // "back" took it out already
    if (ours()) history.back(); else history.replaceState(history.state, '', withAbout(location.href, null));
  });
  addEventListener('popstate', () => {
    const k = aboutIn(location.search);
    if (k === null) { if (dlg.open) dlg.close(); } else void open(k, true);
  });

  // by keyboard: arrows go through the categories, Tab on to the search and the text; Esc empties the search, then closes
  tabs.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;                              // Alt with an arrow is the browser's Back and Forward
    const i = CATEGORIES.findIndex((k) => k.key === cur), n = CATEGORIES.length;
    const to = { ArrowRight: (i + 1) % n, ArrowLeft: (i + n - 1) % n, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault(); pick(CATEGORIES[to].key); tab(cur).focus();
  });
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.activeElement === find && find.value) { e.preventDefault(); find.value = ''; show(); }
  });
  find.addEventListener('input', show);
  $('bn-about').addEventListener('click', () => { void open(); });
  $('about-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });   // a click on the backdrop
  window.__about = { open: (key) => open(key) };
  show();
  const k = aboutIn(location.search);
  if (k !== null) void open(k, true);                                          // a link to About, or a reload while it was open
}

const dlg = typeof document !== 'undefined' ? document.getElementById('about') : null;
if (dlg) install(dlg);

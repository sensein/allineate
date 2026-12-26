// About panel (issue #161): data, software, models, publications, ontologies, how AI was used, people and licences, rendered
// from credits.json (the one machine-readable source; tests/test_credits.py keeps it complete). The button sits in the status
// banner, which the UI modes (the page's layout) put in their top bar, so the panel opens from every mode. The DOM is built with
// createElement and textContent only (no HTML strings), and links are limited to http(s) addresses and the licence files the
// site serves, so nothing in credits.json can inject markup or script.

const $ = (id) => document.getElementById(id);

/** an element with properties (className, textContent, href, ...) and children (nodes or strings) */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) if (v !== undefined && v !== null) n[k] = v;
  for (const c of kids) if (c !== null && c !== undefined && c !== '') n.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return n;
}

/** a link to an http(s) address or to a licence file the site serves (vendor/, nd/); anything else becomes plain text */
const SITE_FILE = /^(vendor|nd)\/[A-Za-z0-9._-]+$/;
function link(href, text) {
  let ok = SITE_FILE.test(href || '');
  if (!ok) { try { const u = new URL(href); ok = u.protocol === 'https:' || u.protocol === 'http:'; } catch (e) { ok = false; } }
  if (!ok) return document.createTextNode(text);
  return el('a', { href, textContent: text, target: '_blank', rel: 'noopener noreferrer' });
}

/** "a · b · c" from the non-empty parts (nodes or strings) */
function joined(parts) {
  const out = []; for (const p of parts.filter((x) => x !== null && x !== undefined && x !== '')) { if (out.length) out.push(' · '); out.push(p); }
  return out;
}

function section(key, title, intro, entries, emptyNote) {
  const list = el('ul', { className: 'about-list' }, ...entries);
  const sec = el('section', { className: 'about-sec' }, el('h3', { textContent: title }));
  sec.dataset.section = key;
  if (intro) sec.append(el('p', { className: 'about-note', textContent: intro }));
  if (entries.length) sec.append(list); else if (emptyNote) sec.append(el('p', { className: 'about-note about-empty', textContent: emptyNote }));
  return sec;
}
const entry = (...kids) => el('li', { className: 'about-entry' }, ...kids);

function shortCite(pubs, id) {
  const p = pubs.get(id); if (!p) return id;
  const m = /^([^\s,]+)[^(]*\((\d{4})\)/.exec(p.citation);
  return m ? `${m[1]} et al. ${m[2]}` : id;
}

function softwareEntry(s, pubs) {
  const head = el('span', { className: 'about-name', textContent: s.name + (s.version ? ' ' + s.version : '') });
  const meta = joined([
    s.licence ? 'licence ' + s.licence : '',
    s.commit ? 'commit ' + s.commit.slice(0, 12) : '',
    s.bundled_in ? 'bundled in ' + s.bundled_in : '',
    s.url ? link(s.url, 'project') : '',
    s.licence_file ? link(s.licence_file, 'licence file') : s.licence_url ? link(s.licence_url, 'licence') : '',
    s.notice_file ? link(s.notice_file, 'notices') : '',
    s.doi ? 'doi:' + s.doi : '',
  ]);
  const cites = (s.cites || []).length ? 'cite: ' + s.cites.map((c) => shortCite(pubs, c)).join('; ') : '';
  return entry(head, el('span', { className: 'about-used', textContent: ' ' + s.used_for }), el('div', { className: 'about-meta' }, ...meta),
    s.citation ? el('div', { className: 'about-meta', textContent: s.citation }) : null, cites ? el('div', { className: 'about-meta', textContent: cites }) : null);
}

export function render(c) {
  const pubs = new Map(c.publications.map((p) => [p.id, p]));
  const body = el('div');
  body.append(el('p', { className: 'about-note' },
    `${c.project.name} is open source (${c.project.licence}). `, link(c.project.url, 'Source'), ' · ', link(c.project.citation_file, 'how to cite (CITATION.cff)'),
    ` · credits updated ${c.updated}.`));

  body.append(section('data', 'Data', null, c.data.map((d) => entry(
    el('span', { className: 'about-name', textContent: d.name }), el('span', { className: 'about-used', textContent: ' ' + d.used_for }),
    el('div', { className: 'about-meta' }, ...joined([d.version ? 'version ' + d.version : '', 'licence ' + d.licence, link(d.url, 'link'), d.doi ? 'doi:' + d.doi : ''])),
    d.citation ? el('div', { className: 'about-meta', textContent: d.citation }) : null,
    d.doi_note ? el('div', { className: 'about-meta', textContent: d.doi_note }) : null,
    d.contributors ? el('div', { className: 'about-meta', textContent: 'Contributors: ' + d.contributors.join(', ') + (d.funding ? '. Funding: ' + d.funding : '') }) : null,
  ))));

  body.append(section('software-page', 'Software in the page', 'Bundled, vendored or served by this site; nothing loads from a CDN.',
    c.software_page.map((s) => softwareEntry(s, pubs))));

  body.append(section('models', 'Models in the app', 'The segmentation models of the model registry, with their model cards.', c.models.map((m) => entry(
    el('span', { className: 'about-name', textContent: m.name }), el('span', { className: 'about-used', textContent: ' ' + m.used_for }),
    el('div', { className: 'about-meta', textContent: `${m.origin}; runs with ${m.runs_with}` }),
    el('div', { className: 'about-meta', textContent: 'registry ids: ' + m.ids.join(', ') }),
    el('div', { className: 'about-meta' }, ...joined([...m.cards.map((u) => link(u, 'card: ' + u.split('/').pop().replace(/\.md$/, ''))),
      (m.cites || []).length ? 'cite: ' + m.cites.map((x) => shortCite(pubs, x)).join('; ') : ''])),
  ))));

  body.append(section('software-build', 'Software for training and evaluation', 'Used to build, test, train and evaluate; not part of the page.',
    c.software_build.map((s) => softwareEntry(s, pubs))));

  body.append(section('publications', 'Publications', 'Where the methods and models come from (DOIs checked against Crossref).', c.publications.map((p) => entry(
    el('span', { textContent: p.citation + ' ' }), link(p.url, p.doi ? 'doi:' + p.doi : p.url),
    el('div', { className: 'about-meta', textContent: p.used_for }),
  ))));

  body.append(section('ontologies', 'Ontologies', null, c.ontologies.map((o) => softwareEntry(o, pubs)), c.ontologies_note));

  body.append(section('design', 'Design references', null, c.design_references.map((d) => softwareEntry(d, pubs))));

  const ai = c.ai;
  const aiSec = section('ai', 'How AI was used', ai.summary, [
    ...ai.used_for.map((u) => entry(el('span', { className: 'about-name', textContent: u.area + ': ' }), u.text)),
    entry(el('span', { className: 'about-name', textContent: 'Models in the app: ' }), ai.models_in_app),
    ...ai.not_used_for.map((t) => entry(el('span', { className: 'about-name', textContent: 'Not used: ' }), t)),
  ]);
  aiSec.append(el('h4', { textContent: 'How the work was checked' }),
    el('ul', { className: 'about-list' }, ...ai.checking.map((k) => entry(el('span', { className: 'about-name', textContent: k.how + ': ' }), k.text))),
    el('p', { className: 'about-note' }, ai.record + ' ', link(ai.history_url, 'Repository history')));
  body.append(aiSec);

  const pp = c.people;
  body.append(section('people', 'People and contributors', null, [
    ...pp.maintainers.map((m) => entry(el('span', { className: 'about-name', textContent: m.name }), ' (' + m.role + ')')),
    entry(el('span', { className: 'about-name', textContent: 'Contributors: ' }), pp.contributors.join(', ') + '. ' + pp.contributors_source + ' ',
      link(pp.contributors_url, 'contributors on GitHub')),
    entry(pp.agents),
    entry(pp.dataset_contributors),
    entry(el('span', { className: 'about-name', textContent: 'Funding: ' }), pp.funding_note,   // the awards, each with its page in NIH RePORTER
      (pp.funding || []).length ? el('ul', { className: 'about-list' }, ...pp.funding.map((f) => entry(link(f.url, f.award), ' ' + f.title))) : null),
  ]));

  body.append(section('licences', 'Licences', 'The licence texts served with the site, and the licences of the code and data it uses.', c.licences.map((l) => entry(
    el('span', { className: 'about-name', textContent: l.name + ' ' }), `(${l.licence}) `, link(l.file || l.url, l.file ? l.file : 'licence text'),
  ))));
  return body;
}

let loaded = null;
async function openAbout() {
  const dlg = $('about'), box = $('about-body');
  if (!loaded) {
    loaded = fetch('credits.json').then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then((c) => { box.replaceChildren(render(c)); dlg.dataset.ready = '1'; })
      .catch((e) => { loaded = null; box.replaceChildren(el('p', { className: 'about-note', textContent: 'Could not load the credits: ' + e.message })); });
  }
  if (!dlg.open) dlg.showModal();
  await loaded;
}

$('bn-about').addEventListener('click', () => { openAbout(); });
$('about-close').addEventListener('click', () => $('about').close());
$('about').addEventListener('click', (e) => { if (e.target === $('about')) $('about').close(); });   // a click on the backdrop
window.__about = { open: openAbout };

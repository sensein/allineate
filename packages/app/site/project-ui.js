// The project file in the page (issue #22): save this session as one file and load it back, with the button or by dropping
// the file on the page. In the modes UI (packages/app/src/modes/ui.ts) these controls sit under the top bar's "Project" button,
// and Save beside it presses "Save project". The format and every check of a file are
// packages/annotate/src/project.ts (built to project.js);
// this module is the page glue. Loading never runs code: Python segmentation layers and the Python editor's code wait in the
// review panel (packages/app/site/review.js, issue #67: shown in full with line numbers and SHA-256, decided per load and per code), and
// editor code enters the editor only when the person puts it there from the panel.
// Project files are never loaded from a URL. User guide: docs/user/PROJECT-FILE.md.
// A project can hold several label documents, one for each image. The page has the one of the first image on screen (the one named "trace", else
// the first), and those of images that stand beside it (#461). Saving keeps every document of the loaded project under its own name and
// replaces only those with what the tracing module holds now (byte for byte the same while it is unchanged). Leaving any of them out needs the person's OK (issue #128).
import { askChoice, newsLines } from './share.js';
import { checkLabelFileSize, describeProject, PROJECT_LIMITS, PROJECT_SUFFIX, readAnnotateSettings, readProject, resolveView, shapeCodes, shownText, sniffProject, writeProject } from './project.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// While the page starts (shell.js), a project file waits: the start's own view would replace one that came earlier (#387).
let starting = null;
/** a file that comes before `until` settles waits for it; saving does not */
export function waitForStart(until) { starting = until; until.then(() => { if (starting === until) starting = null; }); }

/** The mode a loaded project opens in: Review if it was saved there, else Annotate (a loaded view is for working on).
 * Python layers that wait for a yes do so in the bar at the top, in every mode. Code put in the editor from the review panel opens the drawer of Run (shell.js). */
export function modeAfterLoad(savedUi) {
  const app = savedUi && typeof savedUi.app === 'string' ? savedUi.app : '';
  return app === 'review' ? app : 'annotate';
}

/**
 * Wire the "Project file" controls. `restore({ ui, ng }, source)` opens a saved view in a new Neuroglancer frame (shell.js); `hook()` is
 * that frame's window.__hwNg, `onScreen()` the slab on screen (restore resolves to the one it opened); `assets` the DANDI zarr rows (assets.json) the sources are described with;
 * `askAway(also)` asks about what the last file has and this page does not since a reload, and about `also`, false: do not save;
 * `shapesHere()` waits until the shapes are in a viewer that was loaded again alone, and throws when they do not come (#568);
 * `sayNames(texts)` says that names typed for the shapes of these label documents go into the file, false: do not save;
 * `failed(text, close)` shows what went wrong on the image, '': no longer; `close()`: the person has read it;
 * `offerEditorCode(code, source)` puts code for the Python editor in the review panel; `modes()` the modes UI (window.__modes: `setMode`), or null without it.
 * `marking()`: pairs are marked to align two images, and "Done" is not pressed yet; `tell(text)` says something on the image for a few seconds.
 * `uiState()` is the `ui` a project file stores, and `applyAnnotate(ui.annotate)` puts back Annotate's settings from one (issue #253): a
 * project file's only, never a link's.
 */
export function installProject({ $, images = null, codes = null, sources = () => [], hook, uiState, applyAnnotate = () => {}, restore, onScreen = () => null, unsaved = () => [], savePoint = () => () => {}, shapesDone = async () => {}, shapesHere = async () => {}, askName = async () => true, askAway = async () => true, sayNames = async () => true, failed = () => {}, banner, assets, offerEditorCode, modes = () => null, marking = () => false, tell = () => {}, imageName = () => null }) {
  const site = () => new URL('.', location.href).href;
  // project: the label documents of the last project loaded ({ file, hook, doc, rev, active, docs: [{ name, text }] }); hook,
  // doc and rev identify the tracing store the shown document `active` went into, so a save can tell whether it changed. After a save the
  // documents are those of the new file (saved: true; left: the names of those that were cleared here and are not in it), so a save on another image keeps them as they were last saved (#556).
  // A save on an image that the project did not have adds its shapes to the project (#587); ask: the person left the other documents out of that file, so Save asks again there.
  // beside: the documents that this view has of images beside the first one: { asset, name, text }, text as it was read or last saved (null: it was cleared here).
  // id: one object for each project loaded, with the names that its documents have had
  // unopened: the view of a project file whose labels could not be opened ({ view, file }): Save asks before it writes it without them (#526)
  const state = { busy: false, last: null, project: null, unopened: null };
  const shows = new WeakMap();                                                   // the project whose labels a view shows, by its hook: they go with the shapes when their image opens again (#539)
  const nowOpen = (p) => { state.project = p; shows.set(p.hook, p); };
  const shownNames = (p) => [p.active, ...(p.beside || []).map((b) => b.name)];
  const others = (p) => p.docs.filter((d) => !shownNames(p).includes(d.name));   // those that no view shows
  const inFile = (p) => p.docs.filter((d) => !(p.left || []).includes(d.name));
  /** the image of a label document, and in words how many shapes it has and where: for documents of other images */
  const assetOf = (d) => { const v = (d.doc || JSON.parse(d.text)).volume; return (v && v.asset) || null; };
  const elsewhere = (d) => { const n = ((d.doc || {}).annotations || []).length; return `${n} shape${n === 1 ? '' : 's'} on ${shownText(imageName(assetOf(d)) || 'an image that this page does not know', 80)}`; };
  /** the documents `docs` with those of the view as they are now */
  const withNow = (docs, now) => [...docs.map((d) => now.find((n) => n.name === d.name) || d), ...now.filter((n) => !docs.some((d) => d.name === n.name))];
  const besideIn = (now) => now.filter((d) => d.asset).map(({ asset, name, text }) => ({ asset, name, text })), plainDocs = (l) => l.map(({ name, text }) => ({ name, text }));
  /** a name for the shapes of an image that project `p` did not have: none that a document of it has had, also when that one was left out since */
  const freeName = (p, first = 'trace') => [first, ...[...p.id].map((_, i) => `${first}-${i + 2}`)].find((n) => !p.id.has(n));
  /** The label documents of view `h` as they are now, with their names in project `p`. The first image has one also without shapes, so that the file says
   *  what the others stand beside, but not in a project that has documents already. */
  const docsOf = async (h, main, p = null, o = {}) => (await inViewer(h, h.trace.exportAll(o))).filter((d) => d.asset || !p || h.trace.info().own || !p.docs.length).map(({ asset, role, text }) => {
    const b = asset && p && (p.beside || []).find((x) => x.asset === asset); return { asset, role, text, name: !asset ? main : b ? b.name : p ? freeName(p, `trace-${role}`) : `trace-${role}` };
  });
  /** `part`: the file does not have all that changed in the view, so the next save looks again. Call it before a file is made of the labels of view `h`. What it gives back takes, once the file is out, the documents that the project has from now on;
   *  `mine`: those of this view, when the project did not have them; `now`: those of this view, when it did. Without it a save on another image would leave that one out (#587) */
  const filePoint = (h) => {
    const p = shows.get(h), k = state.project, { doc, rev } = k ? { doc: h.trace.info().doc, rev: h.trace.rev } : {};
    return ({ docs, mine = [], active = null, now = null, ask = false, part = false }) => {
      if (p) {
        const has = new Set(docs.map((d) => d.name)), gone = p.docs.filter((d) => shownNames(p).includes(d.name) && !has.has(d.name)); for (const n of has) p.id.add(n);
        Object.assign(p, { docs: [...plainDocs(docs), ...gone], left: gone.map((d) => d.name), doc, rev: part ? null : rev, saved: true, ask, ...(now ? { beside: [...besideIn(now), ...(p.beside || []).filter((b) => !now.some((d) => d.asset === b.asset)).map((b) => ({ ...b, text: null }))] } : {}) }); return;   // one that was cleared keeps its name, as `active` does; what the file still has of it comes in again (attach)
      }
      const other = state.project; if (!mine.length || !k || !other || other.id !== k.id) return;
      for (const d of mine) k.id.add(d.name);
      if (hook() === h) nowOpen({ ...k, docs: plainDocs([...docs, ...mine]), left: [], hook: h, doc, rev, active, beside: besideIn(mine), saved: true, ask });
      else other.docs = [...other.docs, ...plainDocs(mine)];                       // another image was opened meanwhile
    };
  };
  const say = (msg, ok = true) => {
    $('proj-status').textContent = msg; $('proj-status').style.color = ok ? '' : '#d33';
    banner.log('project: ' + msg, ok ? 'info' : 'error'); state.last = { ok, msg };
  };
  // what went wrong is also said on the image: this panel is closed most of the time, and Save stands in the top bar. It stays until a save or load works
  const NOT_SAVED = 'The file was not saved', NOT_OPENED = 'The file was not opened', NOT_SHOWN = 'Its labels were not opened', NOT_ADDED = 'The comments were not added', wrong = new Map();
  const fail = (what, why) => { say(why, false); wrong.set(what, `${what}: ${shownText(why, 300)}${/[.!?]$/.test(why) ? '' : '.'}`); };
  /** What the viewer's page `h` promises (labels, a file read). Once that page is loaded again, or another image is open, it never answers: then this
   *  throws, so that the job ends and Save is free again (#615). gone: that was the reason */
  const inViewer = async (h, promise) => {
    let look; const gone = new Promise((_, no) => { look = setInterval(() => { if (hook() !== h) no(Object.assign(new Error('the viewer was loaded again meanwhile. Try again'), { gone: true })); }, 250); });
    try { return await Promise.race([promise, gone]); } finally { clearInterval(look); }
  };
  const guarded = (f, what, waits = f !== save) => async (...a) => {
    if (state.busy) { say('busy with the previous file; try again in a moment', false); return; }
    state.busy = true; $('proj-save').disabled = $('proj-load').disabled = true; failed('');
    try {
      const until = waits && starting;
      if (until) {                                                                 // the file waits for the page; then it goes on alone
        say('the file waits until the page has started'); const bt = banner.start('open', 'A file waits until the page has started');
        try { await until; } finally { banner.finish(bt, true); }
      }
      await f(...a);
    } catch (e) { fail(what, e.message || String(e)); } finally { state.busy = false; $('proj-save').disabled = $('proj-load').disabled = false; failed([...wrong.values()].join(' '), () => wrong.clear()); }
  };

  /**
   * The label documents to save, and a note on each. Without a loaded project: the tracing module's labels as "trace", and "trace-photo", say,
   * for an image beside the first one. With one: every document of the project under its own name, the shown ones as they are now (as loaded while unchanged). The
   * person is asked before a document of the project is left out (cleared in this view, or a new view opened since).
   * `then`: what the project has once the file is out (filePoint); without it, the documents in the file.
   */
  async function labelsToSave(h) {
    await attaching; const t = h.trace, ti = t && t.info(), has = !!(ti && ti.grid && ti.edits), kept = state.project;
    const current = (main, p) => docsOf(h, main, p, { names: $('proj-names').checked });   // painted labels and outlines (docs/labels/SCHEMA.md)
    if (!kept) { const labels = has ? await current('trace') : []; return { labels, said: labels.map((l) => `"${l.name}"`) }; }
    const file = shownText(kept.file), act = kept.active, rest = others(kept), was = kept.saved ? 'as last saved' : 'as loaded';
    const asLoaded = rest.map((d) => `"${d.name}" (${was}, not shown)`), own = h === kept.hook;
    if (own && !kept.ask) {                                                        // ask: its last file was without the others, by choice
      if (has && ti.doc === kept.doc && t.rev === kept.rev) { const labels = inFile(kept); return { labels, said: [...labels.filter((d) => !rest.includes(d)).map((d) => `"${d.name}" (${was})`), ...asLoaded] }; }
      const now = has ? await current(act, kept) : [], empty = new Set(ti && ti.own ? [] : [act]);   // the document of the first image is there without shapes, too
      const there = kept.docs.filter((d) => d.name === act || !(kept.left || []).includes(d.name) || now.some((n) => n.name === d.name));   // not what the person left out before of an image beside the first one
      const gone = there.filter((d) => shownNames(kept).includes(d.name) && (empty.has(d.name) ? holds(d) || !now.length : !now.some((n) => n.name === d.name))).map((d) => d.name);
      const changed = now.filter((d) => !gone.includes(d.name)), saying = changed.map((d) => `"${d.name}" (with your changes)`);
      if (!gone.length) return { labels: withNow(there, now), said: [...saying, ...asLoaded], then: { docs: withNow(there, now), now } };
      // the shown labels were cleared (or undone)
      const all = gone.map((n) => `"${n}"`).join(', '), one = gone.length === 1;
      const drop = window.confirm(`The labels ${all} loaded from ${file} were cleared in this view. Save without them?\n\nOK leaves ${all} out`
        + `${rest.length ? ` (the other ${rest.length} document(s) are kept)` : ''}. Cancel keeps ${one ? 'it' : 'them'} ${was}.`);
      const labels = drop ? withNow(there, now).filter((d) => now.includes(d) || !gone.includes(d.name)) : withNow(there, changed);
      return { labels, said: [...saying, ...gone.map((n) => (drop ? `"${n}" left out (you chose to)` : `"${n}" (${was}; cleared in this view)`)), ...asLoaded], then: { docs: labels, now } };
    }
    const docs = own ? rest : inFile(kept), active = own ? act : freeName(kept), mine = has ? await current(active, own ? kept : { id: kept.id, docs }) : [], then = own ? { docs: [...docs, ...mine], now: mine } : { docs, mine, active };
    const first = alone(mine), only = { labels: first, said: first.map((l) => `"${l.name}"`) };
    if (!docs.length) return { ...only, then };                                    // they were left out
    const all = docs.map((d) => `"${d.name}"`).join(', ');
    const keep = window.confirm(`A new view was opened after ${file} was loaded, so its label documents (${all}) are not shown. Keep them in the saved `
      + `file, ${was}?\n\nOK keeps them${has ? ' and adds the labels of this view' : ''}. Cancel leaves them out (a partial save).`);
    if (!keep) return { ...only, said: [...only.said, `${docs.length} document(s) of ${file} left out (you chose to)`], then: { ...then, ask: true } };
    const said = [...docs.map((d) => `"${d.name}" (${was}, not shown)`), ...mine.map((d) => `"${d.name}" (this view)`)];
    return { labels: [...docs, ...mine], said, then };
  }
  /** a document has something in it: not only the image that it is of */
  const holds = (d) => { const l = d.doc || JSON.parse(d.text); return (l.annotations || []).length > 0 || Object.keys(l.label_sets || {}).length > 0; };
  /** the documents of a view in a file of their own: under the names that they have without a project */
  const alone = (mine) => mine.map((d) => ({ name: d.asset ? d.name.replace(/-\d+$/, '') : 'trace', text: d.text }));

  /** the page asks what to open (#267): no viewer is on its way */
  const NO_IMAGE = 'no image is open. Open the image that these labels belong to, then this file again';
  const empty = () => document.body.dataset.hwStart === '1';

  async function save() {
    const viewer = () => { const v = hook(); if (!v || !v.ready || !v.viewState) throw new Error(empty() ? 'no image is open' : 'the viewer is not ready yet'); return v; }; viewer();
    const lost = state.unopened && state.unopened.view === onScreen() ? `The labels of ${shownText(state.unopened.file, 80)} could not be opened, so this view does not have them` : '';
    if (!(await askAway(lost, state.project ? inFile(state.project).map(assetOf) : []))) { say('not saved'); return null; }                // at once: the labels need Python, which takes seconds to start
    state.unopened = null; const h = viewer();                                    // now: it may have been loaded again while that waited (#568)
    await shapesDone(h, say, 'file');                                            // a shape that is still being filled belongs into the file
    if ($('proj-names').checked && !(await askName(h.trace))) { say('not saved'); return null; }
    const done = savePoint(h), written = filePoint(h), { labels, said, then = { docs: labels } } = await labelsToSave(h), m = modes();
    const rv = m && m.reviewToSave ? m.reviewToSave() : { review: null, saved() {} };   // Review's queue, with its slab (issue #253)
    if (!(await sayNames(labels.map((l) => l.text)))) { say('not saved'); return null; }
    const names = $('proj-names').checked, who = $('trace-annotator').value.trim();
    const { bytes, report } = await writeProject({
      ng: h.viewState(), ui: uiState(), labels: plainDocs(labels), review: rv.review, editorCode: $('proj-editor').checked ? $('pycode').value : null, codeOf: (sha) => (codes ? codes.get(sha) : null),
      createdBy: names && who ? who : null, includeCode: $('proj-code').checked, includeNames: names,
      assets, dandiset: '000108', extraSources: sources(), app: { name: 'allineate', url: site() },
    });
    const name = `allineate-project-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}${PROJECT_SUFFIX}`, a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    done(); written(then); if (report.contains.some((c) => c.startsWith('the review queue'))) rv.saved(); wrong.clear();
    const docs = said.length ? ` Label documents: ${said.join(', ')}.` : '', pairs = marking() ? 'The marked pairs are not in the file until you press Done.' : '';
    const begun = (modes() && modes().unsentComments) || 0, unsent = begun ? `${begun === 1 ? 'A comment that you began is' : `${begun} comments that you began are`} not in the file. Send ${begun === 1 ? 'it' : 'them'} and save again.` : '';
    if (pairs || unsent) tell([pairs, unsent].filter(Boolean).join(' '));                                                        // Save in the top bar: the panel with the text below is closed
    say(`saved ${name} (${(bytes.length / 1024).toFixed(0)} KB). ${pairs && pairs + ' '}It contains: ${report.contains.join('; ')}.${docs}${unsent && ' ' + unsent}${h.trace && h.trace.info().drawing ? ' The shape that you are drawing is not in it: finish it and save again.' : ''}`);
    return { name, bytes, report };
  }

  /** the new frame's hook, once it is ready and Neuroglancer has the image layer */
  async function nextHook(before, opened, timeoutMs = 180000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      // the file's labels belong to its own slab: never put them on another one that was chosen meanwhile
      if (!opened || onScreen() !== opened) throw new Error('another slab was chosen, or the project\'s slab could not be opened: its labels were not loaded');
      const h = hook();
      try { if (h && h !== before && h.ready && h.trace && (h.viewState().layers || []).some((l) => l.type === 'image')) return h; } catch (e) { /* starting */ }
      await sleep(300);
    }
    throw new Error('the viewer did not start with the project\'s view');
  }

  /** the viewer's hook, to take labels. A file picked or dropped on the front page comes while the viewer starts: then it waits for the viewer and its image (#357) */
  async function readyHook(timeoutMs = 120000) {
    const up = (h) => h && h.ready && h.trace, now = hook();
    if (up(now)) return now;
    for (const t0 = Date.now(); Date.now() - t0 < timeoutMs; await sleep(300)) {
      if (empty()) throw new Error(NO_IMAGE);
      try { const h = hook(); if (up(h) && (h.viewState().layers || []).some((l) => l.type === 'image')) return h; } catch (e) { /* starting */ }
    }
    throw new Error('the viewer is not ready yet');
  }
  /** "Load labels", or a label file dropped: trace-ui checks its size before it reads it (#77); what is wrong is said as for a project file (#357) */
  /** the shapes of a label file on an image that stands beside the first one come onto that one (#461); null: the file is of another image */
  async function besideFile(h, file) {
    const { beside } = h.trace.info(); if (!beside.length) return null;
    let text, on; try { checkLabelFileSize(file.size, file.name); text = await file.text(); on = assetOf({ text }); } catch (e) { return null; }   // what is wrong with it is said as for every file (loadFile)
    return on && beside.some((b) => b.asset === on) ? { blocks: 0, outlines: await h.trace.loadBeside(on, text) } : null;
  }
  async function loadLabels(file) {
    let r = null;
    for (let i = 0; !r; i++) {
      await shapesHere(); const h = await readyHook(), at = onScreen();
      try { r = await inViewer(h, besideFile(h, file).then((d) => d || h.trace.loadFile(file))); } catch (e) { if (!e.gone || i || onScreen() !== at) throw e; }   // once more, when the viewer's page alone was loaded again
    }
    state.unopened = null;                                                         // labels are here now: Save no longer asks about those of a project (#526)
    say(`loaded labels from ${file.name}: ${r.blocks} label blocks, ${r.outlines} outlines${r.merged || ''}`); wrong.delete(NOT_OPENED);
  }
  /** "Add only the comments": those of a project or label file go onto the shapes that are on screen, and nothing else of the file comes in (#462) */
  async function addComments(file) {
    if (file.size > PROJECT_LIMITS.fileBytes) throw new Error(`${file.name} has ${(file.size / 2 ** 20).toFixed(0)} MB (limit ${PROJECT_LIMITS.fileBytes / 2 ** 20} MB)`);
    await shapesHere();
    const h = await readyHook(), bytes = new Uint8Array(await file.arrayBuffer());
    let docs;
    if (sniffProject(bytes) === 'labels-json') { checkLabelFileSize(file.size, file.name); docs = [JSON.parse(new TextDecoder().decode(bytes))]; } else docs = (await readProject(bytes)).labels.map((l) => l.doc);
    const r = await inViewer(h, h.trace.addComments(docs, async (news) => (await askChoice({ doc: document, id: 'comments-dialog', title: 'Add the comments of this file?', intro: `${shownText(file.name)} would change the comments here:`, lines: newsLines(news),
      buttons: [{ id: 'add', label: 'Add', primary: true }, { id: 'cancel', label: 'Cancel' }], note: 'Undo takes it back in one step.' })).button === 'add'));
    wrong.delete(NOT_ADDED); if (!r) return say(`the comments of ${file.name} were not added`);
    say(`comments of ${file.name}: ${r.comments} new on ${r.shapes} shape(s), ${r.edited} changed, ${r.deleted} deleted, ${r.elsewhere} on shapes that are not here${r.leftOut ? `, ${r.leftOut} left out` : ''}`);
  }
  /** a file dropped in Review, where a .json is read as a review set: a label or project file is loaded as elsewhere (#357); false: not one */
  async function takes(file) {
    const kind = file.size <= PROJECT_LIMITS.jsonBytes ? sniffProject(new Uint8Array(await file.arrayBuffer())) : 'unknown';
    if (kind !== 'labels-json' && kind !== 'project-json') return false;
    void guarded(load, NOT_OPENED)(file); return true;
  }

  /** the labels of a project file in place of those on screen, which stay when these cannot be opened (#526) */
  async function loadLabelText(h, text, what) {
    const r = await inViewer(h, h.trace.loadJson(text, true));
    return `${what}: ${r.blocks} label blocks, ${r.outlines} outlines${r.merged || ''}`;
  }

  async function load(file) {
    if (file.size > PROJECT_LIMITS.fileBytes) throw new Error(`${file.name} has ${(file.size / 2 ** 20).toFixed(0)} MB (limit ${PROJECT_LIMITS.fileBytes / 2 ** 20} MB)`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (sniffProject(bytes) === 'labels-json') return loadLabels(file);           // a label file dropped here: same as "Load labels"
    const p = await readProject(bytes);                                            // validated; nothing in it has run
    const view = p.manifest.view.neuroglancer, hasView = (view.layers || []).length > 0;
    const lost = unsaved(hasView ? p.manifest.view.ui || {} : null, !!p.manifest.review);   // the one question before a load (issue #252)
    const ask = `Load the project file ${file.name}?\n\n${describeProject(p).map((l) => '- ' + l).join('\n')}\n\n`
      + (hasView ? 'It replaces the current view and its shapes.' : 'It has no view: its labels replace the shapes of the current view.')
      + (lost.length ? `\n\nNot saved in the current view, and lost:\n${lost.map((l) => '- ' + l).join('\n')}` : '');
    if (!window.confirm(ask)) { say(`did not load ${file.name}`); return; }
    // the modes UI: the mode the project was saved in, before its view comes (a new viewer gets that mode's layout: Annotate
    // shows one plane). Without a view, once its labels are there
    const m = modes(), toMode = () => { if (m && typeof m.setMode === 'function' && m.mode !== modeAfterLoad(p.manifest.view.ui)) m.setMode(modeAfterLoad(p.manifest.view.ui)); };
    if (hasView) { toMode(); state.project = state.unopened = null; }              // the documents of an earlier project go with its view
    wrong.clear();
    let h = hook(), notes = [];
    if (hasView) {
      const { ng, pythonLayers } = resolveView(p, site(), Date.now().toString(36));
      const before = h;
      applyAnnotate(p.manifest.view.ui.annotate);                                  // Annotate's settings, checked by readProject (issue #253)
      const opened = await restore({ ui: { ...(p.manifest.view.ui || {}), auto: false }, ng }, `The project file ${file.name}`);   // checked like a link (state-guard.js); never re-run models on view changes from a file
      const g = window.__stateGuard && window.__stateGuard.last;
      if (g && g.refused.length) notes.push(`left out ${g.refused.length} refused part(s) of the view (see the log)`);
      if (g && g.waiting.length) notes.push(`${g.waiting.length} layer(s) with data from other sites or custom shaders wait for your approval (banner above)`);
      h = await nextHook(before, opened);
      if (pythonLayers.length) notes.push(`Python layer(s) ${pythonLayers.join(', ')} wait for your review (banner above)`);
    } else if (!h || !h.trace) throw new Error(empty() ? NO_IMAGE : 'the viewer is not ready yet');
    if (p.labels.length) {
      // the documents can be of several images (#565): the one of the image that is open is shown, the others when their image opens (openFor)
      const first = p.labels.find((l) => l.name === 'trace') || p.labels[0]; let doc = first;
      for (const l of [first, ...p.labels]) if (await inViewer(h, h.trace.isOf(assetOf(l)))) { doc = l; break; }
      try { notes.push(await loadLabelText(h, doc.text, `labels "${doc.name}"`)); state.unopened = null; } catch (e) {
        const why = String(e.message || e).replace(/[.!?\s]+$/, '');
        if (!hasView) throw new Error(`${why}. The shapes on screen are as they were`);
        // the view came with a new viewer, so the shapes of the earlier one went with it (the question said so)
        state.unopened = { view: onScreen(), file: file.name };
        fail(NOT_SHOWN, `${why}. On screen is the view of ${shownText(file.name, 80)} without its labels; the shapes that were on screen went with the earlier view`);
        return;
      }
      // the shapes the list of annotations hid when the file was saved (issue #253; ids in this document, checked by readProject):
      // all in one pass, with one rebuild of the layers; the note counts those that are there
      const hide = readAnnotateSettings(p.manifest.view.ui.annotate).settings.hidden || [];
      if (hide.length) h.trace.setHiddenAll(hide, true);
      const hid = hide.length ? h.trace.regions().filter((r) => r.hidden).length : 0;
      if (hid) notes.push(`${hid} shape(s) hidden in the list of annotations, as saved`);
      const docs = p.labels.map(({ name, text }) => ({ name, text }));
      nowOpen({ file: file.name, hook: h, doc: h.trace.info().doc, rev: h.trace.rev, active: doc.name, beside: [], docs, id: new Set(docs.map((d) => d.name)) }); await openBeside(h);
      const away = []; for (const l of p.labels) if (l !== doc && !(await inViewer(h, h.trace.isOf(assetOf(l), true)))) away.push(l);
      // shapes on a picture that stood beside this image come with that picture (openBeside): it is not opened alone
      const here = assetOf(doc), drawnBeside = (l) => (l.doc.annotations || []).some((x) => ((((x || {}).properties || {}).params || {}).beside || {}).asset === here), shown = new Set(h.trace.info().beside.map((b) => b.asset));
      const pictures = away.filter((l) => shown.has(assetOf(l)) || drawnBeside(l)), late = pictures.filter((l) => !shown.has(assetOf(l))).reduce((k, l) => k + l.doc.annotations.length, 0), far = away.filter((l) => !pictures.includes(l));
      const more = [...(far.length ? [`The file also has ${far.map(elsewhere).join(', and ')}. Open that image to see them. Saving keeps them.`] : []),
        ...(late ? [`The file also has ${late} shape${late === 1 ? '' : 's'} on a picture beside this image, which ${late === 1 ? 'comes' : 'come'} with that picture. Saving keeps ${late === 1 ? 'it' : 'them'}.`] : [])].join(' ');
      if (more) { notes.push(more); tell(more, 15000); }
      const rest = p.labels.filter((l) => l !== doc && !away.includes(l)).map((l) => `"${l.name}"`);
      if (rest.length) notes.push(`${rest.length} more label document(s) (${rest.join(', ')}) are not shown (this page shows one); saving keeps them`);
    }
    // Review's queue (issue #253): only on its own strips; it replaces the queue without asking again (the question above did)
    if (p.manifest.review && m && m.restoreReview) notes.push(m.restoreReview(p.manifest.review).message);
    if (!hasView) toMode();
    const ed = p.manifest.editor_code, code = ed ? p.code.get(ed.entry) : null;
    if (code) { offerEditorCode(code, `the project file ${file.name}`); notes.push('code for the Python editor waits for your review (banner above)'); }
    // the code that drafted its shapes (#450): kept for the next save, and shown as from the file. Nothing starts it
    const { codes: drafted, others } = shapeCodes(p); if (others) notes.push(`other Python code in it (${others}) was left out: no shape of the file names it`);
    for (const [sha, text] of drafted) { if (codes) codes.put(sha, text); offerEditorCode(text, `the project file ${file.name}`); }
    if (drafted.length) notes.push(`the Python code that drafted shapes (${drafted.length}) can be read (banner above)`);
    say(`loaded ${file.name}${notes.length ? ': ' + notes.join('; ') : ''}`);
  }

  $('proj-save').onclick = guarded(save, NOT_SAVED);
  $('proj-load').onchange = guarded(async () => { const f = $('proj-load').files[0]; $('proj-load').value = ''; if (f) await load(f); }, NOT_OPENED);
  // a file dropped anywhere on the page loads it, on the image too (#402); a drop on a file input (Load labels, a review queue)
  // stays that input's
  const hasFiles = (e) => [...((e.dataTransfer && e.dataTransfer.types) || [])].includes('Files');
  const ours = (e) => hasFiles(e) && !(e.target && e.target.tagName === 'INPUT' && e.target.type === 'file');
  // while a file is over the page, the page says "Drop to open" and the image lets the drag through (index.html). The end of a drag
  // is not always told: after a second without news it is over, or the mouse could not reach the image again
  let quiet = 0;
  const over = (on) => { clearTimeout(quiet); document.body.classList.toggle('proj-drop', on); if (on) quiet = setTimeout(over, 1000, false); };
  document.addEventListener('dragover', (e) => { if (!ours(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; over(true); });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) over(false); });
  document.addEventListener('drop', (e) => {
    over(false); if (!ours(e)) return; e.preventDefault();
    // images, or a folder: to the panel that opens them (#654). What a drop holds can be read only now, before anything waits
    const items = [...(e.dataTransfer.items || [])].filter((i) => i.kind === 'file'), files = [...e.dataTransfer.files], dir = items.some((i) => i.webkitGetAsEntry && (i.webkitGetAsEntry() || {}).isDirectory);
    if (images && (dir || files.some((x) => !/\.(json|zip)$/i.test(x.name)))) { images(files, dir ? (items.length === 1 && items[0].getAsFileSystemHandle ? items[0].getAsFileSystemHandle() : null) : undefined); return; }
    const f = files[0]; if (f) guarded(load, NOT_OPENED)(f);
  });
  // the image is a page of its own, in a new frame for each view: a file that comes in over it is handed to this page as if it were
  // over the page, so it goes the same way, with the same checks. Neuroglancer keeps its own drags (layers)
  const hand = (e) => {
    if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation();
    $('ng').dispatchEvent(new DragEvent(e.type, { bubbles: true, cancelable: true, dataTransfer: e.dataTransfer }));
  };
  const reach = () => { for (const t of ['dragover', 'drop']) $('ng').contentWindow.addEventListener(t, hand, true); };
  reach(); document.addEventListener('load', (e) => { if (e.target === $('ng')) reach(); }, true);
  /** the project whose labels this view shows, for `follow`: another view shows its shapes now. same: they are as they were loaded */
  const shownIn = (h) => { const p = shows.get(h); return p ? { ...p, sets: others(p).length, same: h.trace.info().doc === p.doc && h.trace.rev === p.rev } : null; };
  const follow = (h, p) => {
    // another image of the same file was saved meanwhile: its document is the newer one there. The own one stays also when it was left out of the file
    const k = state.project && state.project.id === p.id ? state.project : null, now = k ? inFile(k) : p.docs, own = p.docs.find((d) => d.name === p.active);
    nowOpen({ ...p, docs: !own || now.some((d) => d.name === p.active) ? now : [...now, own], left: (p.left || []).filter((n) => !k || n === p.active || !now.some((d) => d.name === n)), saved: (k || p).saved, hook: h, doc: p.same ? h.trace.info().doc : null, rev: h.trace.rev });
    void openBeside(h);                                                            // the shapes on an image beside this one may be newer in the file
  };
  /** an image opens without shapes: the project file that is open can have some of it (#565). null: it has none */
  function openFor(h, asset) {
    const p = state.project, d = p && p.hook !== h && inFile(p).find((x) => assetOf(x) === asset); return d ? openDoc(h, p, d) : null;
  }
  async function openDoc(h, p, d) {
    tell('Opening the shapes of this image.', 60000);                              // the labels need Python, which takes seconds to start
    try { await h.trace.loadJson(d.text); } catch (e) { tell(`The shapes that ${shownText(p.file, 80)} has on this image could not be opened: ${shownText(e.message || e, 200)}`, 15000); throw e; }   // not in place of what was drawn meanwhile
    if (state.project !== p) return false;
    tell(''); nowOpen({ ...p, docs: inFile(p), left: [], beside: [], hook: h, doc: h.trace.unsaved() ? null : h.trace.info().doc, rev: h.trace.rev, active: d.name, ask: false }); await openBeside(h); return true;
  }
  // The shapes that the open project file has on images that stand beside the one of view `h` (#461): they come in once such an image is there (standBeside of
  // trace-ui.js), and again when a save on another image made them newer. One that cannot be shown stays in the file as it is
  let attaching = Promise.resolve();
  const openBeside = (h) => (attaching = attaching.then(() => attach(h)).catch((e) => { if (!e.gone) say(`the shapes on an image beside this one were not opened: ${e.message || e}`, false); }));
  async function attach(h) {
    for (const { asset } of h.trace.info().beside) {
      const p = state.project; if (!p || hook() !== h) return;
      const had = p.hook === h && (p.beside || []).find((b) => b.asset === asset), d = inFile(p).find((x) => assetOf(x) === asset); if (!d || (had && had.text === d.text)) continue;
      const same = p.hook === h && h.trace.info().doc === p.doc && h.trace.rev === p.rev; await inViewer(h, h.trace.loadBeside(asset, d.text)); if (state.project !== p) return;
      const beside = [...(p.hook === h ? p.beside || [] : []).filter((b) => b.asset !== asset), { asset, name: d.name, text: d.text }];
      // a view whose own image the project does not have belongs to it from now on
      nowOpen(p.hook === h ? { ...p, beside, ...(same ? { rev: h.trace.rev } : {}) } : { ...p, docs: inFile(p), left: [], hook: h, beside, active: freeName(p), doc: h.trace.unsaved() ? null : h.trace.info().doc, rev: h.trace.rev, ask: false });
    }
  }
  /** The label files of this view, with the name of the person and without it: `named` and `omitted` are of the first image, `more` has one for each image
   *  beside it that has shapes. `written`: they are out, and from now on a save on another image has the labels as they are in them, always with the name:
   *  that was left out of these files only (#556) */
  async function labelFile(h, anonymous = false) {
    const f = filePoint(h), p = shows.get(h), k = p || state.project, main = p ? p.active : k ? freeName(k) : 'trace', first = (l) => l.find((d) => !d.asset);
    const now = await docsOf(h, main, k), named = (first(now) || { text: await inViewer(h, h.trace.exportJson()) }).text;
    if (p && !first(now) && inFile(p).some((d) => d.name === main)) now.unshift({ asset: null, name: main, text: named });   // its shapes were cleared, and the file says so
    const bare = anonymous ? await inViewer(h, h.trace.exportAll({ anonymous: true })) : now, more = now.filter((d) => d.asset).map((d) => ({ ...d, omitted: bare.find((q) => q.asset === d.asset).text }));
    return { named, omitted: anonymous ? first(bare).text : named, more, written: () => {
      if (p) f({ docs: withNow(inFile(p), now), now, ask: p.ask, part: (p.beside || []).some((b) => b.text && !now.some((d) => d.asset === b.asset)) });   // one that was cleared is asked about in the next save
      else if (k) f({ docs: inFile(k).filter((d) => !now.some((n) => n.name === d.name)), mine: now, active: main, ask: true });   // the next Save there asks about the others
    } };
  }
  window.__project = { shownIn, follow, openFor, openBeside, idOf: () => (state.project ? state.project.id : null), labelFile, save: guarded(save, NOT_SAVED), load: guarded(load, NOT_OPENED), loadLabels: guarded(loadLabels, NOT_OPENED), addComments: guarded(addComments, NOT_ADDED), takes, otherSets: (h) => (!state.project ? 0 : h === state.project.hook ? others(state.project).length : inFile(state.project).length), get busy() { return state.busy; }, get last() { return state.last; } };   // also for tests
  return window.__project;
}

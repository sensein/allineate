// The project file in the page (issue #22): save this session as one file and load it back, with the button or by dropping
// the file on the page. In the modes UI (packages/app/src/modes/ui.ts) these controls sit under the top bar's "Project" button,
// and Annotate's "Save to project" presses "Save project". The format and every check of a file are
// packages/annotate/src/project.ts (built to project.js);
// this module is the page glue. Loading never runs code: Python segmentation layers wait for the viewer's approval prompt
// (shell.js asks, per load and per code), and the Python panel's code is only put in the panel when the person agrees.
// Project files are never loaded from a URL. User guide: docs/user/PROJECT-FILE.md.
// A project can hold several label documents; the page shows one (the one named "trace", else the first). Saving keeps
// every document of the loaded project under its own name and replaces only the shown one with what the tracing module
// holds now (byte for byte the same while it is unchanged). Leaving any of them out needs the person's OK (issue #128).
import { describeProject, PROJECT_LIMITS, PROJECT_SUFFIX, readAnnotateSettings, readProject, resolveView, shownText, sniffProject, unknownSources, writeProject } from './project.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clip = (s, n = 1200) => (s.length > n ? s.slice(0, n) + '\n...' : s);

/** The mode a loaded project opens in: the Python panel's (Workbench) when its code was placed there, else the mode it was
 * saved in, except Explore (a loaded view is for working on: Annotate). Pending Python layers still switch to Workbench. */
export function modeAfterLoad(savedUi, codePlaced) {
  if (codePlaced) return 'workbench';
  const app = savedUi && typeof savedUi.app === 'string' ? savedUi.app : '';
  return ['annotate', 'compare', 'review', 'workbench'].includes(app) ? app : 'annotate';
}

/**
 * Wire the "Project file" controls. `restore({ ui, ng })` opens a saved view in a new Neuroglancer frame (shell.js); `hook()` is
 * that frame's window.__hwNg, `onScreen()` the slab on screen (restore resolves to the one it opened); `assets` the DANDI zarr rows (assets.json) the sources are described with; `modes()` the modes UI
 * (window.__modes: `setMode`), or null without it.
 */
export function installProject({ $, hook, uiState, restore, onScreen = () => null, banner, assets, modes = () => null }) {
  const zarrIds = new Set(assets.map((a) => a.zarr));
  const site = () => new URL('.', location.href).href;
  // project: the label documents of the last project loaded ({ file, hook, doc, rev, active, docs: [{ name, text }] }); hook,
  // doc and rev identify the tracing store the shown document `active` went into, so a save can tell whether it changed
  const state = { busy: false, last: null, project: null };
  const say = (msg, ok = true) => {
    $('proj-status').textContent = msg; $('proj-status').style.color = ok ? '' : '#d33';
    banner.log('project: ' + msg, ok ? 'info' : 'error'); state.last = { ok, msg };
  };
  const guarded = (f) => async (...a) => {
    if (state.busy) { say('busy with the previous file; try again in a moment', false); return; }
    state.busy = true; $('proj-save').disabled = $('proj-load').disabled = true;
    try { await f(...a); } catch (e) { say(e.message || String(e), false); } finally { state.busy = false; $('proj-save').disabled = $('proj-load').disabled = false; }
  };

  /**
   * The label documents to save, and a note on each. Without a loaded project: the tracing module's labels as "trace". With
   * one: every document of the project under its own name, the shown one as it is now (as loaded while unchanged). The
   * person is asked before a document of the project is left out (cleared in this view, or a new view opened since).
   */
  async function labelsToSave(h) {
    const t = h.trace, ti = t && t.info(), has = !!(ti && ti.grid && ti.edits), kept = state.project;
    const current = async (name = 'trace') => ({ name, text: await t.exportJson() });   // painted labels and outlines (docs/labels/SCHEMA.md)
    if (!kept) return has ? { labels: [await current()], said: ['"trace"'] } : { labels: [], said: [] };
    const file = shownText(kept.file), act = kept.active, others = kept.docs.filter((d) => d.name !== act);
    const asLoaded = others.map((d) => `"${d.name}" (as loaded, not shown)`), dropped = `${kept.docs.length} document(s) of ${file} left out (you chose to)`;
    if (h === kept.hook && ti && ti.doc === kept.doc && t.rev === kept.rev) return { labels: kept.docs, said: [`"${act}" (as loaded)`, ...asLoaded] };
    if (h === kept.hook && has) {
      const now = await current(act);
      return { labels: kept.docs.map((d) => (d.name === act ? now : d)), said: [`"${act}" (with your changes)`, ...asLoaded] };
    }
    if (h === kept.hook) {                                                         // the shown labels were cleared (or undone)
      const drop = window.confirm(`The labels "${act}" loaded from ${file} were cleared in this view. Save without them?\n\nOK leaves "${act}" out`
        + `${others.length ? ` (the other ${others.length} document(s) are kept)` : ''}. Cancel keeps it as loaded.`);
      return drop ? { labels: others, said: [`"${act}" left out (you chose to)`, ...asLoaded] }
        : { labels: kept.docs, said: [`"${act}" (as loaded; cleared in this view)`, ...asLoaded] };
    }
    const all = kept.docs.map((d) => `"${d.name}"`).join(', ');
    const keep = window.confirm(`A new view was opened after ${file} was loaded, so its label documents (${all}) are not shown. Keep them in the saved `
      + `file, unchanged?\n\nOK keeps them${has ? ' and adds the labels of this view' : ''}. Cancel leaves them out (a partial save).`);
    if (!keep) return has ? { labels: [await current()], said: ['"trace"', dropped] } : { labels: [], said: [dropped] };
    const taken = new Set(kept.docs.map((d) => d.name)), free = ['trace', ...kept.docs.map((_, i) => `trace-${i + 2}`)].find((n) => !taken.has(n));
    const now = has ? [await current(free)] : [];
    const said = [...kept.docs.map((d) => `"${d.name}" (as loaded, not shown)`), ...now.map((d) => `"${d.name}" (this view)`)];
    return { labels: [...kept.docs, ...now], said };
  }

  async function save() {
    const h = hook(); if (!h || !h.ready || !h.viewState) throw new Error('the viewer is not ready yet');
    const { labels, said } = await labelsToSave(h);
    const names = $('proj-names').checked, who = $('trace-annotator').value.trim();
    const { bytes, report } = await writeProject({
      ng: h.viewState(), ui: uiState(true), labels, editorCode: $('proj-editor').checked ? $('pycode').value : null,
      createdBy: names && who ? who : null, includeCode: $('proj-code').checked, includeNames: names,
      assets, dandiset: '000108', app: { name: 'allineate', url: site() },
    });
    const name = `allineate-project-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}${PROJECT_SUFFIX}`, a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    const docs = said.length ? ` Label documents: ${said.join(', ')}.` : '';
    say(`saved ${name} (${(bytes.length / 1024).toFixed(0)} KB). It contains: ${report.contains.join('; ')}.${docs}`);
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

  async function loadLabelText(h, text, what) {
    const r = await h.trace.loadJson(text);
    return `${what}: ${r.blocks} label blocks, ${r.outlines} outlines`;
  }

  async function load(file) {
    if (file.size > PROJECT_LIMITS.fileBytes) throw new Error(`${file.name} has ${(file.size / 2 ** 20).toFixed(0)} MB (limit ${PROJECT_LIMITS.fileBytes / 2 ** 20} MB)`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (sniffProject(bytes) === 'labels-json') {                                   // a label file dropped here: same as "Load labels"
      const h = hook(); if (!h || !h.trace) throw new Error('the viewer is not ready yet');
      say(await loadLabelText(h, new TextDecoder().decode(bytes), `loaded labels from ${file.name}`)); return;
    }
    const p = await readProject(bytes);                                            // validated; nothing in it has run
    const view = p.manifest.view.neuroglancer, hasView = (view.layers || []).length > 0;
    const ask = `Load the project file ${file.name}?\n\n${describeProject(p).map((l) => '- ' + l).join('\n')}\n\n`
      + (hasView ? 'It replaces the current view and its traced labels.' : 'It has no view: its labels replace the traced labels of the current view.');
    if (!window.confirm(ask)) { say(`did not load ${file.name}`); return; }
    // the modes UI: the mode the project was saved in, before its view comes (a new viewer gets that mode's layout: Annotate
    // shows one plane, Explore and Workbench keep the file's); Workbench as well when the panel code is placed below
    const m = modes(), show = (to) => { if (m && typeof m.setMode === 'function' && m.mode !== to) m.setMode(to); };
    show(modeAfterLoad(p.manifest.view.ui, false));
    state.project = null;                                                          // the documents of an earlier project go with its view
    let h = hook(), notes = [];
    if (hasView) {
      const { ng, pythonLayers } = resolveView(p, site(), Date.now().toString(36));
      const odd = (ng.layers || []).filter((l) => unknownSources({ layers: [l] }, zarrIds).length);
      if (odd.length && !window.confirm(`The project's view has sources this page does not know:\n\n${unknownSources({ layers: odd }, zarrIds).join('\n')}\n\nLoad them too? Cancel leaves these layers out.`)) {
        ng.layers = ng.layers.filter((l) => !odd.includes(l)); notes.push(`left out ${odd.length} layer(s) with unknown sources`);
      }
      const before = h;
      const opened = await restore({ ui: { ...(p.manifest.view.ui || {}), auto: false }, ng });   // never re-run models on view changes from a file
      h = await nextHook(before, opened);
      if (pythonLayers.length) notes.push(`Python layer(s) ${pythonLayers.join(', ')} wait for your approval`);
    } else if (!h || !h.trace) throw new Error('the viewer is not ready yet');
    if (p.labels.length) {
      const doc = p.labels.find((l) => l.name === 'trace') || p.labels[0];
      h.trace.clear();
      notes.push(await loadLabelText(h, doc.text, `labels "${doc.name}"`));
      // the shapes the regions list hid when the file was saved (issue #253; ids in this document, checked by readProject)
      const hide = (readAnnotateSettings(p.manifest.view.ui.annotate).settings.hidden || []).filter((id) => { try { h.trace.setHidden(id, true); return true; } catch (e) { return false; } });
      if (hide.length) notes.push(`${hide.length} shape(s) hidden in the regions list, as saved`);
      const docs = p.labels.map(({ name, text }) => ({ name, text }));
      state.project = { file: file.name, hook: h, doc: h.trace.info().doc, rev: h.trace.rev, active: doc.name, docs };
      const rest = p.labels.filter((l) => l !== doc).map((l) => `"${l.name}"`);
      if (rest.length) notes.push(`${rest.length} more label document(s) (${rest.join(', ')}) are not shown (this page shows one); saving keeps them`);
    }
    const ed = p.manifest.editor_code, code = ed ? p.code.get(ed.entry) : null;
    let placed = false;
    if (code && window.confirm(`The project has code for the Python panel (${code.length} characters). Put it in the panel?\n\nIt is not run: read it there and run it yourself only if you trust it.\n\n${clip(code)}`)) {
      $('pycode').value = code; $('pypanel').open = true; $('pyout').textContent = 'Code from the project file. It has not been run.'; notes.push('Python panel code placed in the panel (Workbench), not run');
      placed = true;
    }
    show(modeAfterLoad(p.manifest.view.ui, placed));
    say(`loaded ${file.name}${notes.length ? ': ' + notes.join('; ') : ''}`);
  }

  $('proj-save').onclick = guarded(save);
  $('proj-load').onchange = guarded(async () => { const f = $('proj-load').files[0]; $('proj-load').value = ''; if (f) await load(f); });
  // a file dropped anywhere on the page outside the viewer (the Neuroglancer frame is its own document) loads it; a drop on a
  // file input (Load labels, a review queue) stays that input's
  const hasFiles = (e) => [...((e.dataTransfer && e.dataTransfer.types) || [])].includes('Files');
  const ours = (e) => hasFiles(e) && !(e.target && e.target.tagName === 'INPUT' && e.target.type === 'file');
  const body = document.body;
  document.addEventListener('dragover', (e) => { if (!ours(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; body.classList.add('proj-drop'); });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) body.classList.remove('proj-drop'); });
  document.addEventListener('drop', (e) => {
    body.classList.remove('proj-drop'); if (!ours(e)) return; e.preventDefault();
    const f = e.dataTransfer.files[0]; if (f) guarded(load)(f);
  });
  window.__project = { save: guarded(save), load: guarded(load), get busy() { return state.busy; }, get last() { return state.last; } };   // for tests
}

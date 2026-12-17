// "Project file" in the sidebar (issue #22): save this session as one file and load it back, with the button or by dropping
// the file on the sidebar. The format and every check of a file are packages/annotate/src/project.ts (built to project.js);
// this module is the page glue. Loading never runs code: Python segmentation layers wait for the viewer's approval prompt
// (shell.js asks, per load and per code), and the Python panel's code is only put in the panel when the person agrees.
// Project files are never loaded from a URL. User guide: docs/user/PROJECT-FILE.md.
import { describeProject, PROJECT_LIMITS, PROJECT_SUFFIX, readProject, resolveView, sniffProject, unknownSources, writeProject } from './project.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clip = (s, n = 1200) => (s.length > n ? s.slice(0, n) + '\n...' : s);

/**
 * Wire the "Project file" controls. `restore({ ui, ng })` opens a saved view in a new Neuroglancer frame (shell.js); `hook()` is
 * that frame's window.__hwNg; `assets` the DANDI zarr rows (assets.json) the sources are described with.
 */
export function installProject({ $, hook, uiState, restore, banner, assets }) {
  const zarrIds = new Set(assets.map((a) => a.zarr));
  const site = () => new URL('.', location.href).href;
  const state = { busy: false, last: null };
  const say = (msg, ok = true) => {
    $('proj-status').textContent = msg; $('proj-status').style.color = ok ? '' : '#d33';
    banner.log('project: ' + msg, ok ? 'info' : 'error'); state.last = { ok, msg };
  };
  const guarded = (f) => async (...a) => {
    if (state.busy) { say('busy with the previous file; try again in a moment', false); return; }
    state.busy = true; $('proj-save').disabled = $('proj-load').disabled = true;
    try { await f(...a); } catch (e) { say(e.message || String(e), false); } finally { state.busy = false; $('proj-save').disabled = $('proj-load').disabled = false; }
  };

  async function save() {
    const h = hook(); if (!h || !h.ready || !h.viewState) throw new Error('the viewer is not ready yet');
    const t = h.trace, ti = t && t.info(), labels = [];
    if (ti && ti.grid && ti.edits) labels.push({ name: 'trace', text: await t.exportJson() });   // the painted labels and outlines (docs/labels/SCHEMA.md)
    const names = $('proj-names').checked, who = $('trace-annotator').value.trim();
    const { bytes, report } = await writeProject({
      ng: h.viewState(), ui: uiState(), labels, editorCode: $('proj-editor').checked ? $('pycode').value : null,
      createdBy: names && who ? who : null, includeCode: $('proj-code').checked, includeNames: names,
      assets, dandiset: '000108', app: { name: 'allineate', url: site() },
    });
    const name = `allineate-project-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}${PROJECT_SUFFIX}`, a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    say(`saved ${name} (${(bytes.length / 1024).toFixed(0)} KB). It contains: ${report.contains.join('; ')}.`);
    return { name, bytes, report };
  }

  /** the new frame's hook, once it is ready and Neuroglancer has the image layer */
  async function nextHook(before, timeoutMs = 180000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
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
    let h = hook(), notes = [];
    if (hasView) {
      const { ng, pythonLayers } = resolveView(p, site(), Date.now().toString(36));
      const odd = (ng.layers || []).filter((l) => unknownSources({ layers: [l] }, zarrIds).length);
      if (odd.length && !window.confirm(`The project's view has sources this page does not know:\n\n${unknownSources({ layers: odd }, zarrIds).join('\n')}\n\nLoad them too? Cancel leaves these layers out.`)) {
        ng.layers = ng.layers.filter((l) => !odd.includes(l)); notes.push(`left out ${odd.length} layer(s) with unknown sources`);
      }
      const before = h;
      await restore({ ui: { ...(p.manifest.view.ui || {}), auto: false }, ng });   // never re-run models on view changes from a file
      h = await nextHook(before);
      if (pythonLayers.length) notes.push(`Python layer(s) ${pythonLayers.join(', ')} wait for your approval`);
    } else if (!h || !h.trace) throw new Error('the viewer is not ready yet');
    if (p.labels.length) {
      const doc = p.labels.find((l) => l.name === 'trace') || p.labels[0];
      h.trace.clear();
      notes.push(await loadLabelText(h, doc.text, `labels "${doc.name}"`));
      if (p.labels.length > 1) notes.push(`${p.labels.length - 1} more label document(s) in the file are not shown (this page shows one)`);
    }
    const ed = p.manifest.editor_code, code = ed ? p.code.get(ed.entry) : null;
    if (code && window.confirm(`The project has code for the Python panel (${code.length} characters). Put it in the panel?\n\nIt is not run: read it there and run it yourself only if you trust it.\n\n${clip(code)}`)) {
      $('pycode').value = code; $('pypanel').open = true; $('pyout').textContent = 'Code from the project file. It has not been run.'; notes.push('Python panel code placed in the panel, not run');
    }
    say(`loaded ${file.name}${notes.length ? ': ' + notes.join('; ') : ''}`);
  }

  $('proj-save').onclick = guarded(save);
  $('proj-load').onchange = guarded(async () => { const f = $('proj-load').files[0]; $('proj-load').value = ''; if (f) await load(f); });
  const aside = document.querySelector('aside'), hasFiles = (e) => [...((e.dataTransfer && e.dataTransfer.types) || [])].includes('Files');
  aside.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; aside.classList.add('drop'); });
  aside.addEventListener('dragleave', (e) => { if (!aside.contains(e.relatedTarget)) aside.classList.remove('drop'); });
  aside.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return; e.preventDefault(); aside.classList.remove('drop');
    const f = e.dataTransfer.files[0]; if (f) guarded(load)(f);
  });
  window.__project = { save: guarded(save), load: guarded(load), get busy() { return state.busy; }, get last() { return state.last; } };   // for tests
}

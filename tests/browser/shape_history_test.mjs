// The history of a shape (issue #451), end to end: a draft (Ana's outlines and a model's line), edited by a second person (Ben moves an
// outline twice, renames the model's line and deletes an outline), saved, opened again by a third person, merged, and exported.
// The history is the same at each step, in the file and in the panel: one plain line, then each edit, oldest first. The page writes no
// edited_by any more, and nothing that says how much a shape counts.
// The merge is allineate.merge, which the page does not have and the browser jobs of CI have no Python for: tests/test_shape_history.py
// merges the draft and Ben's file as this test saved them once (tests/fixtures/history/, SHOT_DIR has this run's), and this test reads
// that merge (the page opens a merged file only with #515). Last, a file with two copies of one shape (#469). Env: SITE, SHOT_DIR, PORT
import { chromium } from 'playwright';
import fs from 'fs'; import path from 'path'; import { spawn } from 'child_process'; import { fileURLToPath } from 'url';
import { readProject } from '../../packages/app/site/project.js';
const PORT = +(process.env.PORT || 8473), SHOTS = process.env.SHOT_DIR || '.', HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, '../../tests/fixtures/history');
const srv = spawn(process.execPath, [path.join(HERE, '../../scripts/serve_site.mjs'), process.env.SITE, String(PORT)]);
await new Promise((res) => srv.stdout.once('data', res));
let fails = 0; const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail !== '' ? ' | ' + String(detail).slice(0, 600) : '')); };
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const MODEL = { source: 'pseudo', tool: 'cellpose', tool_version: '3.0.10', date: '2026-12-14' };

async function person(name) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true }), p = await ctx.newPage();
  p.on('pageerror', (e) => check(`${name}: page error`, false, e.message)); p.on('dialog', (d) => d.accept());
  await ctx.addInitScript((n) => { try { sessionStorage.setItem('hw-annotator', n); } catch { /* a frame without storage */ } }, name);
  await p.goto(`http://127.0.0.1:${PORT}/index.html?app=annotate&sub=MITU01`);
  await p.waitForFunction(() => { const h = window.__shell && window.__modes && window.__shell.hook(); return h && h.ready && h.trace; }, null, { timeout: 120000 });
  // the shell gives the frame the name a moment after the frame is ready: a shape drawn before that is "anonymous"'s
  await p.waitForFunction((n) => window.__shell.hook().trace.options().annotator === n, name, { timeout: 30000 });
  return p;
}
const until = (p, f, a, timeout = 30000) => p.waitForFunction(f, a, { timeout }).then(() => true, () => false);
const row = (id) => `#regions-list li[data-id="${id}"] .region-go`;
const pick = async (p, id) => { await p.click(row(id)); return until(p, (x) => document.getElementById('hw-shape').dataset.id === x && !document.getElementById('hw-one').hidden, id); };
/** what the panel says of a shape's history: the line, then each step; null for a shape drawn here */
const history = async (p, id) => { await pick(p, id); return p.evaluate(() => { const h = document.getElementById('hw-history');
  return h && [h.querySelector('p').textContent, ...[...h.querySelectorAll('li')].map((l) => l.textContent)]; }); };
const histories = async (p, ids, as = (id) => id) => { const out = {}; for (const id of ids) out[id] = await history(p, as(id)); return out; };
const edit = (p, id, op) => p.evaluate(([i, o]) => window.__shell.hook().trace.edit(i, o).then(() => 'ok', (e) => e.message), [id, op]);
const load = async (p, text, first) => { await p.setInputFiles('#trace-load', { name: 'labels.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  return p.waitForSelector(row(first), { timeout: 120000 }).then(() => true, () => false); };
const save = async (p) => {
  const got = p.waitForEvent('download', { timeout: 120000 }).catch(() => null); await p.click('#hw-save-project');
  await until(p, () => !window.__project.busy || !!document.querySelector('dialog[open]'), null, 60000);
  if (await p.evaluate(() => !!document.querySelector('#names-dialog[open]'))) await p.click('#names-dialog-save');
  const d = await got, bytes = d && new Uint8Array(fs.readFileSync(await d.path())), file = bytes && await readProject(bytes);
  return { bytes, text: file ? file.labels[0].text : '', doc: file ? file.labels[0].doc : null };
};
/** the records of a document: of each shape, by its id, and the document's own (of shapes that are gone) */
const recordsOf = (doc) => ({ shapes: Object.fromEntries(doc.annotations.map((a) => [a.id, (a.properties && a.properties.records) || []])), gone: doc.records || [] });
const only = (l, kind) => l.filter((r) => r.kind === kind);

// ---- the draft: Ana draws three outlines and a line; the line becomes a model's (its record, no author), as a model's tool writes it
const ana = await person('Ana');
const ids = await ana.evaluate(async () => {
  const h = window.__shell.hook(), c = h.core.position(), n = Object.keys(h.core.state().dimensions), ix = n.indexOf('x'), iy = n.indexOf('y');
  const to = (l) => l.map(([x, y]) => { const q = [...c]; q[ix] += x; q[iy] += y; return q; });
  await h.trace.trace(to([[-600, -300], [-100, -400], [-100, 200], [-500, 300]]), 'z', { mode: 'add' }, { kind: 'polygon', fill: false });
  await h.trace.trace(to([[200, -300], [500, 0], [300, 400]]), 'z', { mode: 'add' }, { kind: 'line' });
  await h.trace.trace(to([[-300, 400], [0, 400], [0, 600], [-300, 600]]), 'z', { mode: 'add' }, { kind: 'polygon', fill: false });
  return h.trace.shapes().map((s) => s.id);
});
const [OUT, LINE, GONE] = ids;
check('Ana draws three shapes', ids.length === 3, JSON.stringify(ids));
check('a shape drawn here has no history in the panel: the box names its author', (await history(ana, OUT)) === null);
const d0 = JSON.parse(await ana.evaluate(() => window.__shell.hook().trace.exportJson()));
const pid = Math.max(...d0.provenance.map((p) => p.id)) + 1;
d0.provenance.push({ id: pid, ...MODEL });
for (const a of d0.annotations) if (a.id === LINE) { a.prov = pid; delete a.author; }
delete d0.version; delete d0.history;                                                // the model's file has no version yet
const draft = JSON.stringify(d0);
fs.writeFileSync(path.join(SHOTS, 'history-draft.json'), draft);
check('the draft is a 1.5.0 file without history', d0.schema_version === '1.5.0' && Object.values(recordsOf(d0).shapes).every((l) => !l.length) && !d0.records, d0.schema_version);

// ---- a second person edits it: an outline twice, the model's line renamed, an outline deleted
const ben = await person('Ben');
check('Ben opens the draft', await load(ben, draft, OUT));
const h0 = await histories(ben, [OUT, LINE]);
check('before an edit the panel says who or what drafted each shape', h0[OUT][0] === 'Drafted by Ana.' && h0[OUT].length === 1 && h0[LINE][0] === 'Drafted by a model (cellpose 3.0.10).', JSON.stringify(h0));
const unsaved = () => ben.evaluate(() => (window.__shell.hook().trace.unsaved() || { count: 0 }).count);
const lab0 = await ben.evaluate((id) => window.__shell.hook().trace.shapes().find((s) => s.id === id).label, OUT);
const none = [await edit(ben, OUT, { op: 'translate', d: [0, 0] }), await edit(ben, OUT, { op: 'label', label: lab0 })];
check('an edit that changes nothing (a move by 0, the same label) is no edit: no record, nothing to save', none.every((x) => x === 'ok') && (await unsaved()) === 0
  && !(await ben.evaluate((id) => window.__shell.hook().trace.records(id), OUT)).length, JSON.stringify([none, await unsaved(), lab0]));
const done = [await edit(ben, OUT, { op: 'translate', d: [1, 1] }), await edit(ben, OUT, { op: 'translate', d: [1, 0] }), await edit(ben, LINE, { op: 'name', name: 'edge' }), await edit(ben, GONE, { op: 'remove' })];
check('Ben moves an outline twice, renames the line, deletes an outline', done.every((x) => x === 'ok'), JSON.stringify(done));
const h1 = await histories(ben, [OUT, LINE]);
const step = (h, what) => h.length === 2 && new RegExp(`^\\w{3} \\d+, \\d\\d:\\d\\d · Ben ${what}$`).test(h[1]);
check('the panel: one line, then the edit; two moves of one person are one edit', h1[OUT][0] === 'Drafted by Ana, edited by Ben.' && step(h1[OUT], 'changed the outline or fill'), JSON.stringify(h1[OUT]));
check('the model\'s line: drafted by the model, renamed by Ben', h1[LINE][0] === 'Drafted by a model (cellpose 3.0.10), edited by Ben.' && step(h1[LINE], 'changed the name'), JSON.stringify(h1[LINE]));
await ben.screenshot({ path: path.join(SHOTS, 'shape_history.png') });

// ---- saved: the records are in the file, in the form of #475, with what each edit replaced written out
const f1 = await save(ben), r1 = f1.doc && recordsOf(f1.doc);
fs.writeFileSync(path.join(SHOTS, 'history-edited.json'), f1.text);
check('Ben saves a project file of label schema 1.5.0', !!f1.doc && f1.doc.schema_version === '1.5.0', f1.doc && f1.doc.schema_version);
if (r1) {
  const [o] = only(r1.shapes[OUT], 'shape.outline'), [n] = only(r1.shapes[LINE], 'shape.name'), [g] = only(r1.gone, 'shape.delete');
  check('the moved outline: one record, by Ben, with Ana\'s record that it replaced', r1.shapes[OUT].length === 1 && o.by === 'Ben' && o.shape === OUT && o.from.source === 'human' && o.from.annotator === 'Ana', JSON.stringify(r1.shapes[OUT]));
  check('the renamed line: one record, by Ben, and the model\'s record stays the shape\'s', r1.shapes[LINE].length === 1 && n.by === 'Ben' && !n.from && f1.doc.annotations.find((a) => a.id === LINE).prov === pid, JSON.stringify(r1.shapes[LINE]));
  check('the deleted outline is gone, and its record stays in the document\'s own list: who drew it, when, and from what', !f1.doc.annotations.some((a) => a.id === GONE) && r1.gone.length === 1 && g.of === GONE && g.by === 'Ben' && g.author === 'Ana' && g.from.annotator === 'Ana', JSON.stringify(r1.gone));
  check('no edited_by, and nothing that says how much a shape counts', !/"edited_by"|"edited"|"weight"|"truth"/.test(f1.text));
  // Ana adds the comments of Ben's file to her shapes: Ben wrote none, and how he edited his copy does not come with them
  const took = await ana.evaluate((d) => window.__shell.hook().trace.addComments([d], async () => true).then((r) => r && r.comments, (e) => e.message), f1.doc);
  const anaSaid = await ana.evaluate((l) => l.map((id) => window.__shell.hook().trace.records(id)), [OUT, LINE]);
  check('Ana adds the comments of Ben\'s file: none, and his edits do not come with them', took === 0 && anaSaid.every((l) => !l.length), JSON.stringify([took, anaSaid]));
}
// at the cap of the records of deleted shapes (here 0), the file is not saved, and the page says why in one line, without Python's traceback
{ const fr = ben.frames().find((f) => /\/ng\/index\.html/.test(f.url())), py = (c) => fr.evaluate((x) => window.__hwNg.runPython(x), c);
  const set = await py('from allineate import labels as L\nL._was = L.LIMITS["records"]\nL.LIMITS["records"] = 0');
  const why = await ben.evaluate(() => window.__shell.hook().trace.exportJson().then(() => 'saved', (e) => e.message));
  const back = await py('from allineate import labels as L\nL.LIMITS["records"] = L._was');
  check('more records of deleted shapes than a file can hold: the page says why in one line', set.ok && back.ok
    && why === 'This file would keep the records of 1 deleted shapes, more than a label file can hold (0), so it was not saved.', JSON.stringify([set, back, why])); }

// ---- opened again by a third person: the same history; an export without edits keeps every record
const cy = await person('Cy');
await cy.setInputFiles('#proj-load', { name: 'from-ben.allineate.zip', mimeType: 'application/zip', buffer: Buffer.from(f1.bytes || []) });
check('Cy opens Ben\'s file', await cy.waitForSelector(row(OUT), { timeout: 120000 }).then(() => true, () => false), await cy.textContent('#proj-status').catch(() => ''));
const h2 = await histories(cy, [OUT, LINE]);
check('opened again, the panel says the same', JSON.stringify(h2) === JSON.stringify(h1), JSON.stringify(h2));
const e2 = JSON.parse(await cy.evaluate(async () => { const t = window.__shell.hook().trace; await t.edit(t.shapes()[0].id, { op: 'color', color: '#12ab34' }); return t.exportJson(); }));
const r2 = recordsOf(e2);
check('Cy exports it: every record of Ben stays, and her color is one more record', JSON.stringify(r2.gone) === JSON.stringify(r1 && r1.gone)
  && Object.entries(r1 ? r1.shapes : {}).every(([id, l]) => JSON.stringify(r2.shapes[id].slice(0, l.length)) === JSON.stringify(l))
  && Object.values(r2.shapes).flat().filter((r) => r.by === 'Cy').map((r) => r.kind).join() === 'shape.color', JSON.stringify(r2));

// ---- merged: allineate.merge in tests/test_shape_history.py, of the draft and Ben's file as this test saved them once. The page does not open
// a merged file yet (#515 adds that), so the merged file is read here as the page reads a history (comments.js), and checked against the
// panel, which shows Ben's file as saved then; then that file is exported again
const fixed = ['draft.json', 'edited.json', 'merged.json'].map((f) => path.join(FIX, f));
if (!fixed.every((f) => fs.existsSync(f))) check('the merge of the files this test saved once is in tests/fixtures/history', false, 'copy history-draft.json and history-edited.json there, then UPDATE_HISTORY_FIXTURES=1 pytest tests/test_shape_history.py');
else {
  const { historyLine, historySteps, isHistory, madeOf } = await import('../../packages/app/site/comments.js');
  const [edited, merged] = [fs.readFileSync(fixed[1], 'utf8'), fs.readFileSync(fixed[2], 'utf8')], E = JSON.parse(edited), M = JSON.parse(merged);
  /** the line and the steps (who, what, when) of a shape of a document, as the panel makes them */
  const read = (doc, id) => { const a = doc.annotations.find((x) => x.id === id), l = (a.properties.records || []).filter(isHistory);
    return { line: historyLine(l, madeOf(doc.provenance.find((p) => p.id === a.prov)), null, undefined, a.author), steps: historySteps(l).map((x) => [x.by, x.what, x.at]) }; };
  const kept = E.annotations.filter((a) => (a.properties.records || []).length).map((a) => a.id);
  const dee = await person('Dee');
  check('Dee opens the file Ben saved then', await load(dee, edited, kept[0]));
  const shown = await histories(dee, kept), inFile = Object.fromEntries(kept.map((id) => [id, read(E, id)]));
  check('the panel says what the file says', kept.length === 2 && kept.every((id) => shown[id][0] === inFile[id].line && shown[id].length === inFile[id].steps.length + 1
    && inFile[id].steps.every(([by, what], k) => shown[id][k + 1].endsWith(` · ${by} ${what}`))), JSON.stringify([shown, inFile]));
  const inMerge = Object.fromEntries(kept.map((id) => [id, read(M, `a1/${id}`)]));
  check('merged, each shape has the same history: the same line, the same steps', JSON.stringify(inMerge) === JSON.stringify(inFile) && inFile[kept[0]].steps.length === 1, JSON.stringify(inMerge));
  const back = M.annotations.find((a) => a.id === `b2/${E.records[0].of}`);   // the outline Ben deleted is still in the draft
  check('the outline Ben deleted is still in the draft: the merge keeps it with his record of the deletion, and a person decides', !M.records
    && E.records.length === 1 && E.records[0].kind === 'shape.delete' && !!back && JSON.stringify(back.properties.records) === JSON.stringify(E.records)
    && read(M, back.id).steps.map(([by, what]) => `${by} ${what}`).join() === 'Ben deleted it in another file'
    && !/edited/.test(read(M, back.id).line), JSON.stringify(back && read(M, back.id)));
  const out = recordsOf(JSON.parse(await dee.evaluate(() => window.__shell.hook().trace.exportJson()))), want = recordsOf(E);
  check('exported again, the file keeps every record: of each shape, and of the deleted one', JSON.stringify(out) === JSON.stringify(want) && want.gone.length === 1, JSON.stringify(out).slice(0, 300));
  // merged again (tests/test_shape_history.py, merged-again.json): Dana opened the merged file, moved the draft's copy of the shape Ben
  // moved, deleted it and kept Ben's; the next merge, with the draft again, gives her deletion to the draft's own copy alone (her move
  // was of the copy she deleted, so it stays in the file's list)
  const X = E.annotations.find((a) => a.author && a.created).id, againFile = path.join(FIX, 'merged-again.json');
  const M2 = fs.existsSync(againFile) ? JSON.parse(fs.readFileSync(againFile, 'utf8')) : { annotations: [] }, twin = M2.annotations.filter((a) => a.properties.shape === X);
  const hers = twin.find((a) => a.id === `b2/${X}`), kept2 = twin.find((a) => a !== hers), [k2, d2] = [kept2, hers].map((a) => a && read(M2, a.id));
  check('merged again: the copy Dana kept says nothing of her, and the copy of the other file says that she deleted it', twin.length === 2 && !!k2 && !!d2
    && !/deleted|Dana/.test(k2.line) && k2.steps.length === 1 && k2.steps.every(([by, what]) => by === 'Ben' && !/deleted/.test(what))
    && d2.steps.map(([by, what]) => `${by} ${what}`).join() === 'Dana deleted it in another file' && !/edited/.test(d2.line), JSON.stringify([k2, d2]));
  // Dana also renamed the draft's copy of the model's line in the merged file; the draft came in place of those labels, so the line
  // here is the draft's own, and its history does not say that Dana renamed it (her name is only in the merged file)
  const lineId = `b2/${E.annotations.find((a) => !a.author).id}`, line2 = M2.annotations.some((a) => a.id === lineId) && read(M2, lineId);
  check('merged again: a copy that came from the draft itself does not say that Dana changed it', !!line2 && !/Dana/.test(line2.line)
    && line2.steps.every(([by]) => by !== 'Dana'), JSON.stringify(line2));
}

// ---- copies of one shape (#469): a file in which the shape of Ana that Ben moved is there twice, as a merge writes it (`<person>/<id>`,
// with the id it had in properties.shape), and the copy of b2 has a comment of its own. Both open with one thread; each keeps its own history
if (fs.existsSync(fixed[1])) {
  const E = JSON.parse(fs.readFileSync(fixed[1], 'utf8')), X = E.annotations.find((a) => a.author && a.created), A = `a1/${X.id}`, B = `b2/${X.id}`;
  const mine = { id: 'note_b2_000001', shape: X.id, by: 'Ben', at: '2026-12-27T05:00:00.000Z', kind: 'comment.add', text: 'My copy.' };
  const twice = { ...E, annotations: [...E.annotations.filter((a) => a !== X), { ...X, id: A, properties: { ...X.properties, shape: X.id } },
    { ...X, id: B, properties: { ...X.properties, shape: X.id, records: [...(X.properties.records || []), mine] } }] };
  const eve = await person('Eve');
  check('Eve opens a file with two copies of one shape', await load(eve, JSON.stringify(twice), A));
  const said = () => eve.evaluate((l) => l.map((id) => window.__shell.hook().trace.records(id)), [A, B]);
  const talk = (l) => JSON.stringify(l.filter((r) => !r.kind.startsWith('shape.'))), edits = (l) => l.filter((r) => r.kind.startsWith('shape.') && r.by === 'Eve');
  let [ra, rb] = await said();
  check('both copies have the same comments once the file is open: the comment of one copy is in both', talk(ra) === talk(rb) && ra.some((r) => r.text === 'My copy.')
    && ra.some((r) => r.kind === 'shape.outline' && r.by === 'Ben'), JSON.stringify([ra, rb]));
  const box = async (id) => { await pick(eve, id); return eve.evaluate(() => { const h = document.getElementById('hw-history'); return h ? [...h.querySelectorAll('p')].map((q) => q.textContent) : null; }); };
  const also = (who, other = '') => `Also in the labels of ${who}, with the same comments${other}.`, [ba, bb] = [await box(A), await box(B)], h0 = await history(eve, A);
  check('the box of each copy says whose labels have it too, with the same comments', !!ba && !!bb && ba[0] === bb[0] && ba[1] === also('b2') && bb[1] === also('a1'), JSON.stringify([ba, bb]));
  const m1 = await edit(eve, B, { op: 'translate', d: [3, 2] }), [ha, hb] = [await history(eve, A), await history(eve, B)];
  check('an edit of one copy is in its history alone: the other copy does not say that it was changed', m1 === 'ok' && JSON.stringify(ha) === JSON.stringify(h0)
    && hb.at(-1).endsWith('Eve changed the outline or fill') && !ha.some((x) => x.includes('Eve')), JSON.stringify([m1, ha, hb]));
  check('and the box says that the other copy has another outline', (await box(A))[1] === also('b2', ' and another outline'), JSON.stringify(await box(A)));
  const c = await edit(eve, A, { op: 'comment', act: { op: 'add', text: 'One thread.' } });
  [ra, rb] = await said();
  check('a comment on one copy is in both at once, and the history of each stays its own', c === 'ok' && talk(ra) === talk(rb) && ra.some((r) => r.text === 'One thread.' && r.by === 'Eve')
    && !edits(ra).length && edits(rb).length === 1, JSON.stringify([c, ra, rb]));
  const m2 = await edit(eve, A, { op: 'translate', d: [1, 1] });
  [ra, rb] = await said();
  check('an edit of the other copy after the comment is recorded too, in a record of its own, with what it replaced', m2 === 'ok' && edits(ra).length === 1
    && edits(rb).length === 1 && edits(ra)[0].id !== edits(rb)[0].id && edits(ra)[0].kind === 'shape.outline' && !!edits(ra)[0].from && edits(ra)[0].from.annotator === 'Ben', JSON.stringify([m2, ra, rb]));
  const out = JSON.parse(await eve.evaluate(() => window.__shell.hook().trace.exportJson())), [oa, ob] = [A, B].map((id) => out.annotations.find((a) => a.id === id));
  check('saved, both copies have the same comments and the id they had, and each its own history and outline', !!oa && !!ob
    && talk(oa.properties.records) === talk(ob.properties.records) && oa.properties.shape === X.id && ob.properties.shape === X.id
    && ob.properties.records.some((r) => r.text === 'One thread.') && edits(oa.properties.records).length === 1 && edits(ob.properties.records).length === 1
    && edits(oa.properties.records)[0].id !== edits(ob.properties.records)[0].id && JSON.stringify(oa.geometry) !== JSON.stringify(ob.geometry),
  JSON.stringify([oa && oa.properties, ob && ob.properties]).slice(0, 600));
  // copies that together have more comments than a shape can have stay apart, each with its own: the page counts the comments of both
  const many = (side) => Array.from({ length: 150 }, (_, i) => ({ id: `apart_${side}_${String(i).padStart(6, '0')}`, shape: X.id, by: 'Ben', at: '2026-12-27T06:00:00.000Z', kind: 'comment.add', text: `Note ${side} ${i}.` }));
  const copyOf = (id, side) => ({ ...X, id, properties: { ...X.properties, shape: X.id, records: [...(X.properties.records || []), ...many(side)] } });
  const fay = await person('Fay'), apart = { ...E, annotations: [...E.annotations.filter((a) => a !== X), copyOf(A, 'a'), copyOf(B, 'b')] };
  const opened = await load(fay, JSON.stringify(apart), A), st = await fay.evaluate(() => window.__shell.hook().trace.status);
  check('two copies with 150 comments each stay apart, and the page counts 300 comments on the shape', opened && /\b300 comments on 1 shape\b/.test(st), st);
}

await browser.close(); srv.kill();
console.log(fails ? `shape_history: ${fails} failed` : 'shape_history: all passed');
process.exit(fails ? 1 : 0);

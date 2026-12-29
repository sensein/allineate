// Vector shapes bound to a plane (issue #145), end to end through the shell's "Trace regions" controls in the 4-panel layout:
// one shape of each kind (open line, click-placed polygon, freehand region) on an x-y and an x-z plane, a freehand region on a
// y-z plane and a polygon with fill off; a line placed by clicks, Enter / Backspace / double-click. Checks that a closed shape with
// fill writes voxels only on its own plane at the label level and an open line or an unfilled shape none; undo / redo per shape;
// that each outline shows on its own plane only, on all three panel orientations (hidden on the panels that do not look along its
// axis, and on the next planes of the one that does), also after the global dimension order changes. Files and links of these shapes: shapes_files_test.mjs.
// Env: SITE=<assembled tree> (served locally); SHOT_DIR; PORT
import { check, ctl, done, drawAfterReorder, fetchBox, frame, grid, made, n, page, press, refresh, reorder, same, shapeBox, shapes0, st as drawn, until, visibility } from './shapes_page.mjs';

// ---------------------------------------------------------------- fill only on the shape's own plane; lines and unfilled shapes none
check('every shape is bound to one plane at the label level, with a stable id, a list label, author and time', shapes0.length === 8 && shapes0.every((s) => s.level === grid.level && /^s[0-9a-z]{10}$/.test(s.id)
  && s.label.source === 'list' && s.label.list === 'regions' && s.label.class === 5 && s.label.text === 'cortex' && s.author && !Number.isNaN(Date.parse(s.created))), JSON.stringify(shapes0[0]));
const fillRows = [];
for (const s of shapes0) {
  const plane = await fetchBox(frame, shapeBox(s, grid, 0, 1)), around = await fetchBox(frame, shapeBox(s, grid, -3, 4)), e = made.find((m) => m.sid === s.id);
  fillRows.push({ s, plane: plane && (plane[5] || 0), around: around && (around[5] || 0), want: e.voxels });
}
// shapes on the same plane share voxels (the counts of a box are those of every shape in it): compare per plane, not per shape
const filled = fillRows.filter((r) => r.s.fill), open = fillRows.filter((r) => !r.s.fill);
check('a closed shape with fill writes voxels only on its own plane at the label level', filled.length === 5 && filled.every((r) => r.plane >= r.want && r.around === r.plane),
  filled.map((r) => `${r.s.kind}@${r.s.axis}${r.s.index}: plane ${r.plane}, +-3 planes ${r.around}, own ${r.want}`).join('; '));
const total = Object.values(drawn.counts).reduce((a, b) => a + b, 0), own = made.reduce((a, m) => a + m.voxels, 0);
check('open lines and unfilled shapes write none (the painted total is the filled shapes\' own voxels)', open.length === 3 && open.every((r) => made.find((m) => m.sid === r.s.id).voxels === 0) && total === own,
  `total ${total}, filled shapes ${own}`);

// ---------------------------------------------------------------- undo / redo per shape
const lastId = shapes0[shapes0.length - 1].id, annIds = () => frame.evaluate(() => (window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines').annotations || []).map((a) => a.id));
await press(page, '#trace-undo'); await until(page, (k) => window.__shell.hook().trace.info().edits === k, n - 1, 10000);
await until(frame, (id) => !(window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines') || { annotations: [] }).annotations.some((a) => a.id === 'trace-' + id), lastId, 10000);
let st = await refresh(), ids = await annIds();
check('undo removes the last shape, its outline and its fill', st.shapes.length === 7 && !st.shapes.some((s) => s.id === lastId) && !ids.includes('trace-' + lastId) && (st.counts[5] || 0) === total - made[made.length - 1].voxels,
  `${st.shapes.length} shapes, counts ${JSON.stringify(st.counts)}`);
await press(page, '#trace-undo'); await until(page, (k) => window.__shell.hook().trace.info().edits === k, n - 2, 10000);
await press(page, '#trace-redo'); await press(page, '#trace-redo'); await until(page, (k) => window.__shell.hook().trace.info().edits === k, n, 10000);
await until(frame, (id) => (window.viewer.state.toJSON().layers.find((q) => q.name === 'trace outlines') || { annotations: [] }).annotations.some((a) => a.id === 'trace-' + id), lastId, 10000);
st = await refresh(); ids = await annIds();
check('redo brings both back, identical', same(st.shapes, shapes0) && ids.includes('trace-' + lastId) && (st.counts[5] || 0) === total, `${st.shapes.length} shapes`);

// ---------------------------------------------------------------- each outline on its own plane only, on all three orientations
await ctl(page, '#trace-on', false); await until(page, () => !window.__shell.hook().trace.options().on, null, 5000);
await visibility(page, frame, shapes0, grid, 'as drawn');
await reorder();
await visibility(page, frame, shapes0, grid, 'after reordering the dimensions');
const shapes = await drawAfterReorder();
await visibility(page, frame, shapes.filter((s, i, a) => i === a.length - 1 || a.findIndex((q) => q.axis === s.axis) === i), grid, 'drawn after reordering (and the first of each axis)');

await done();

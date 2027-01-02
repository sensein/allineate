// Neuroglancer shell: sidebar (sample / model selection) + an embedded Neuroglancer (our build, /ng/) whose hook runs the
// weight-programmed models on exactly the visible field of view with WebGPU and writes the results back as annotation layers.
import { Zarr, Slab, Line, lacking, resized, replaced as anew, madeOn, statedPlace, CHUNK_CACHE, freeChunks } from './zarr.js';
import { UNPACK } from './unpack.js';
import { ngState, ngStateVirtual } from './ng-state.js';
import { banner } from './banner.js';
import { loadRegistry, menuEntries } from './registry.js';
import { crossOriginFramed } from './csp.js';
import { paletteLists, suggestLabels, parseOlsSearch, olsSearchUrl, olsOntologyUrl, olsVersion, pushRecent, sourceBadge, itemLabel, cleanLabels } from './labels.js';
import { TRACE_TASKS, CLASS_NAMES } from './trace-ui.js';
import { installChannels } from './channels-ui.js';
import { installColor } from './color-ui.js';
import { installFill } from './fill-ui.js';
import { installRegions } from './regions.js';
import { installWarnings } from './warnings.js';
import { EvenFields, evenState } from './illumination.js';
import { cutAxis, hashValue, openFrame, Joins, layByHand, memoryLimits, onThisSite, packedHash, parseSlabId, problemsText, readableView, readLinkedView, volumeIdOf, withSlabValues, withWholeSlabs } from './core.js';
import { SP_TOL, offsetTransform, sameSpacing, statedGap, gapText, zarrIdsOf } from './channels.js';
import { specOf, shorten, withoutSources, imageLevels, withVoxel, fileNgState, fileVolumeAddress, ownImage, zarrSourceUrl, filesIn, zarrsIn } from './image.js';
import { installProject, waitForStart } from './project-ui.js';
import { labelDocBytes, readAnnotateSettings, wontOpen, writeZip } from './project.js';
import { RunCodes } from './python-run.js';
import { installReviewPanel, foreignAncestors, sha256Hex } from './review.js';
import { askChoice, copyInClick, SavedShapes, talkWithSets, withoutTalk, describeKeptNames, describeLabelExport, commentsLine, describeLink, hasPython, linkContents, linkLayers, namesLine, typedNames, Drafts, draftTime, forgetDeleted, keepStart, keepLost, keptHash, withMode, drawnAsSaved, notesAsSaved, otherAddress } from './share.js';
import { createStateGuard } from './state-guard.js';
import { siteFiles } from './dandi-files.js';
import { fitTo, imageBeside, imagesOf, neighborBeside, neighborOf, inColors, installSetBar, installStackChip, mriFor, photoFor, pieceOf, readLooks, readViewSet, slabBeside, isNear, isResultLayer, onImages, resultOver, resultsAgain, sameTissue } from './view-sets.js';

const $ = (id) => document.getElementById(id);
// the strips of the slabs (packages/app/src/dandi-files.ts): empty until a slab or a link of one needs them
const files = siteFiles(new URL('./', location.href).href), assets = files.strips;
{ const at = window.__hwStart || location, q_ = new URLSearchParams(at.search);   // an address that names a slab: read early, beside the rest of the start
  if (['stain', 'sub', 'sample', 'channels'].some((k) => q_.get(k)) || /(^|[#&])id=/.test(at.hash)) files.load().catch(() => {}); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
banner.init(); banner.setStream(() => null);
// framed by a page of another origin (issue #71): that page can overlay and click this one, so warn, and run no code from a link
const FRAMED = crossOriginFramed(window);
UNPACK.onstop = (e) => banner.log(`${e.message}: the page unpacks images itself until it is loaded again, and answers more slowly`);
if (FRAMED) { document.documentElement.dataset.framed = 'cross-origin'; banner.log('This page is shown inside a page of another site, which can cover and click it: code from links will not run here. Open the link in its own tab.', 'error'); }
// the stitched slab is served to Neuroglancer as a virtual volume by sw.js; register it before any iframe is created
let swOk = false;
try { if ('serviceWorker' in navigator) { await navigator.serviceWorker.register('sw.js'); await navigator.serviceWorker.ready; swOk = true; } } catch (e) { banner.log('service worker unavailable: whole slabs fall back to Neuroglancer\'s native multi-source layer (overlaps show as bright bands)', 'error'); }

// ---- sample selection
const PRIMARY = ['YO', 'NN', 'LEC'];
let subjects = [], saidNote = '';
/** the list of strips, once, and with it what the pickers offer; said when it is not the archive's latest */
async function needStrips() {
  await files.load();
  if (files.note && files.note !== saidNote) { saidNote = files.note; banner.log(files.note, 'error'); }
  if (subjects.length) return;
  const stains = [...new Set(assets.map((a) => a.stain))].sort((a, b) => (PRIMARY.indexOf(b) + 1) - (PRIMARY.indexOf(a) + 1) || a.localeCompare(b));
  stains.forEach((s) => $('stain').add(new Option(s + ({ YO: ' (nuclei)', NN: ' (neurons)', LEC: ' (vessels)' }[s] || ''), s)));
  subjects = [...new Set(assets.map((a) => a.sub))].sort((a, b) => (a === 'MITU01' ? -1 : b === 'MITU01' ? 1 : a.localeCompare(b)));   // the BICCN dashboard's subject first
  subjects.forEach((s_) => $('sub').add(new Option(s_, s_)));
}
/** the same at the start of the page; a list that cannot be read is said over the view, with a way to try again */
async function wantStrips() {
  const n = opens;
  try { await needStrips(); return true; } catch (e) {
    banner.log(e.message, 'error'); if (n !== opens) return false; clearView(''); $('openfail').textContent = `No slab can be shown. ${e.message}. `; $('openfail').hidden = false;
    const b = Object.assign(document.createElement('button'), { type: 'button', id: 'strips-again', textContent: 'Try again' }); b.onclick = () => location.reload(); $('openfail').append(b);
    return false;
  }
}
const inSub = (a) => a.stain === $('stain').value && a.sub === $('sub').value;                      // slab numbers repeat across subjects: always select by (subject, stain, sample)
// A link or project file of one strip whose file was replaced on DANDI since opens the earlier file, which it was made on: it stands for the strip of the same name
let oldStrip = null, linkStrip = null;                                          // linkStrip: the strip that a link or project file names, until it is opened
const sameStrip = (a, b) => ['sub', 'session', 'sample', 'stain', 'chunk'].every((k) => a[k] === b[k]);
const asLinked = (a) => (oldStrip && $('mode').value === 'strip' && sameStrip(a, oldStrip) ? oldStrip : a);
const sel = () => assets.filter((a) => inSub(a) && a.sample === $('sample').value && (!$('session').value || a.session === $('session').value)).sort((a, b) => a.chunk - b.chunk).map(asLinked);
function fillSubjects() { const have = new Set(assets.filter((a) => a.stain === $('stain').value).map((a) => a.sub)), cur = $('sub').value; [...$('sub').options].forEach((o) => { o.disabled = !have.has(o.value); }); if (!have.has(cur)) $('sub').value = subjects.find((x) => have.has(x)); }
function fillSamples() { fillSubjects(); const ss = [...new Set(assets.filter(inSub).map((a) => a.sample))].sort((a, b) => +a - +b); $('sample').replaceChildren(); ss.forEach((v) => $('sample').add(new Option('sample ' + v, v))); fillSessions(); }
function fillSessions() {
  const rows = assets.filter((a) => inSub(a) && a.sample === $('sample').value), ss = [...new Set(rows.map((a) => a.session))].sort();
  $('session').replaceChildren(); ss.forEach((v) => $('session').add(new Option(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)} (${rows.filter((a) => a.session === v).length} strips)`, v))); fillStrips();
}
function fillStrips() { $('strip').replaceChildren(); sel().forEach((a) => $('strip').add(new Option('strip ' + a.chunk, a.zarr))); }

// ---- models: generated from the registry (packages/app/site/models/registry.json). Stable models are listed (none yet, so the menu is just None); experimental ones only with the
// "show experimental models" toggle (and a warning); retired ones never (issue #6, docs/models/STATUS.md).
let registry = null;
try { registry = await loadRegistry(new URL('models/', location.href).href); } catch (e) { banner.log('model registry unavailable: ' + e.message, 'error'); }
const guard = await createStateGuard({ files, registry, banner, hook: () => hook() });   // shared state is checked before it loads (issue #69, state-guard.js)
const NONE = { key: '', label: 'None (image only)', stains: null, note: '' };
let MODELS = [NONE];
function buildModels() { MODELS = [...(registry ? menuEntries(registry, { experimental: true }) : []), NONE]; }
function fillModelStain() {                                                     // of several stains of this acquisition, the one that models and Python read: the first channel
  const l = current && !current.image ? channels.panel.stains() : [], s = $('modelstain'), key = l.join(); s.hidden = $('modelstainlab').hidden = l.length < 2;
  if (s.dataset.is !== key) { s.dataset.is = key; s.replaceChildren(...l.map((st) => new Option(st, st))); } if (l.length && document.activeElement !== s) s.value = current.at.stain;
}
$('modelstain').onchange = () => { const st = $('modelstain').value; $('modelstain').blur(); fillModelStain(); setPrimary(st); };
function fillModels() {
  const prev = $('model').value;                                                   // keep the user's model if the refilled menu still offers it
  buildModels(); const st = $('stain').value, own = !!(current && current.image), ok = (m) => (own ? !m.key : !m.stains || m.stains.includes(st)); $('model').replaceChildren();
  MODELS.forEach((m) => { const o = new Option(m.label + (ok(m) ? '' : own ? ' (not for this image)' : ' (not for this stain)'), m.key); o.disabled = !ok(m); $('model').add(o); });
  $('model').value = prev && [...$('model').options].some((o) => o.value === prev && !o.disabled) ? prev : '';   // never chosen for you: None until picked
  if (prev && !$('model').value) { const h = hook(); if (h && h.epForModel) h.epForModel(''); }   // the model went away
  showModelNote();
}
// opened images (#269, #242): no model was made for them, and the page says so where a model is chosen and in the information about the image
const NO_MODELS = 'None of the models applies to this image. All of them were made for the light-sheet slabs of DANDI 000108.';
const showModelNote = () => { const m = MODELS.find((x) => x.key === $('model').value); $('modelnote').textContent = current && current.image ? NO_MODELS : !MODELS.some((x) => x.key) ? 'No model applies to this image.' : m && m.key ? (m.status === 'experimental' ? 'Experimental (acceptance gates not passed): ' : m.status === 'retired' ? 'Retired: ' : '') + m.note : ''; };
const hook = () => { if (!current) return null; const f = $('ng'); try { return f && f.contentWindow && f.contentWindow.__hwNg; } catch (e) { return null; } };
let linkPlaces = '';                                                          // version of the corrected places that the opened view was made with (#295)
const filesPlaces = () => $('strips-files').checked, slabValues = () => (filesPlaces() ? false : $('even').checked ? 'joined' : 'places');   // what a stitched slab shows (packages/core/src/volumes.ts, SlabValues)
// The slab on screen, and the one place that names it: `at` (subject, stain, sample, acquisition, mode, strip) is set together with
// the layers. Null while a slab is being opened or when it could not be: there is then no viewer page either, so models, Python,
// tracing, links and project files have nothing to work on. The pickers say what was chosen last, not what is on screen.
let current = null, polled = 0, wasBusy = false, runTask = null, infoHook = null, viewStain = null;
// ---- channels (issue #18): the other stains of this acquisition as channels of the view, and the channel manager (channels-ui.js)
const channels = installChannels({
  root: $('chanpanel'), measuring: (on) => { $('hw-measuring').textContent = on ? 'Setting brightness…' : ''; }, assets, find: (id) => files.find(id), hook: () => hook(), log: (m, k) => banner.log(m, k), order: PRIMARY,
  at: () => ({ ...(current ? current.at : { sub: $('sub').value, sample: $('sample').value, session: $('session').value, stain: $('stain').value, mode: $('mode').value }),
    swOk, values: slabValues() }),
  geometry: () => current && { sp: current.sp, origin: current.off, ids: current.ids } });
const colors = installColor({ root: $('chanpanel'), slab: channels.panel, fresh: () => (current && plainView === opens && dressed !== opens ? opens : null), held: () => heldRoles, number: () => (current ? opens : null), hook: () => hook(), image: () => current && current.image, plane: () => planeNow(), log: (m, k) => banner.log(m, k) });   // color images, and the background
$('chanpanel').querySelector('summary').after($('evenrow'));                     // next to the channels; the modes put them into the one panel over the image
$('ci-more').querySelector('summary').after($('filesrow'));                       // for checking the original data: under More
// labels and brain regions over the image (#419), below the settings of the image. Of a slab they hold for its strips at their corrected places
const warnings = installWarnings({ root: $('hw-warn'), frame: () => $('ng').contentDocument });   // the sign with what one must know of the picture; other parts of the page can add to it (#589)
const regions = installRegions({ warnings, openDisplay: () => { const b = $('hw-display'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); }, stainOf: (name) => { const h = hook(), l = h && h.ready && h.core.layers().find((q) => q.name === name && q.type === 'image'); return (l && channels.stainOf(l)) || ''; }, root: $('chanpanel'), base: new URL('./', location.href).href, log: (m, k) => banner.log(m, k), shown: () => regionsOn(), layer: (l) => { const h = hook(); if (h && h.ready && h.core) h.core.setPageLayer(l); },
  viewer: () => { const h = hook(); return h && h.ready && h.core ? { viewer: h.core.viewer, doc: $('ng').contentDocument } : null; } });
const fill = installFill({ root: $('chanpanel'), trace: () => { const h = hook(); return (h && h.ready && h.trace && h.trace.filled && h.trace) || null; }, tell: (t) => tell(t) });   // below the regions: how the annotations are filled on screen
function regionsOn() {
  const c = current; if (!c) return null;
  if (c.image) { const d = c.image.files.length === 1 && c.image.files[0].dandi; return d ? { key: c.image.id, file: { dandiset: d.dandiset, path: d.path }, ...(c.image.system ? { place: { matrix: c.image.system.matrix, voxel: c.image.voxel } } : {}) } : null; }
  const { sub, session, sample, mode } = c.at, even = !filesPlaces(), no = mode !== 'slab' ? 'Open the whole slab to see its regions: one strip alone is shown at another place.' : !c.joins ? 'The regions cannot be shown: it is not known where the strips of this slab lie.'
    : !even ? 'The regions are off: they fit the strips at their corrected places. Switch “Strips where the files put them” off, under More in Display.' : '';
  return { key: [sub, session, sample, mode, even, !!c.joins].join('/'), slab: { sub, session, sample, sp: c.sp, off: c.off }, ...(no ? { no } : {}) };
}
const joins = new Joins(new URL('./', location.href).href, async () => (await files.load()).rows());   // where the strips fit together (#295); the viewer's page reads it itself
const evenFiles = new EvenFields(new URL('./', location.href).href, async () => (await files.load()).rows());
function setPrimary(st) {                                                        // another stain of this acquisition becomes the first channel (model input)
  const was = $('stain').value, keep = { sample: $('sample').value, session: $('session').value, chunk: (assets.find((a) => a.zarr === $('strip').value) || {}).chunk };
  const has = (id, v) => [...$(id).options].some((x) => x.value === v);
  $('stain').value = st; fillSamples();
  if (has('sample', keep.sample)) { $('sample').value = keep.sample; fillSessions(); }
  if (has('session', keep.session)) { $('session').value = keep.session; fillStrips(); }
  const strip = sel().find((a) => a.chunk === keep.chunk); if (strip) $('strip').value = strip.zarr;
  choose(() => { channels.swap(was, st); fillModels(); });
}

const pickers = () => ({ sub: $('sub').value, stain: $('stain').value, sample: $('sample').value, session: $('session').value, mode: $('mode').value, strip: $('strip').value });
const nameOf = (at) => at.name || `${at.sub} ${at.stain} sample ${at.sample}`;
/** the name of the image that labels belong to (its id); null: this page does not know it */
const imageName = (asset) => { const id = String(asset || '').split('+')[0], a = files.find(id) || assets.find((q) => (anew.get(q.zarr) || { was: [] }).was.includes(id)); return a ? nameOf(a) : null; };
/** An image of the dandiset can be stored anew under another id (#242). Shapes and labels made on the one before hold, unless it got room for missing camera images (zarr.js, madeOn) */
const madeHere = (kept, now) => { const m = kept && now && madeOn(kept, now); return !!m && !m.filled.length; };
/** the strips that got such room, for a text */
const filledText = (ids) => `${names(ids.map(chunkOf))} ${ids.length === 1 ? 'has a new file' : 'have new files'} since, with room for camera images that are missing`;
const farText = (um) => (um >= 1000 ? `${(um / 1000).toFixed(1)} mm` : `${Math.round(um)} µm`);
/** the strips that lie elsewhere since `what` was made (madeOn), for a text; '' when none does */
const movedText = (what, moved) => (moved.length ? `${what} made before these strips got another place, so shapes and results on them lie beside the tissue by up to: ${moved.map(([id, um]) => `${(assets.find((a) => a.zarr === id) || {}).stain} strip ${chunkOf(id)}, ${farText(um)}`).join('; ')}.` : '');
const imageNamed = (asset) => imageName(asset) || 'an image that this page does not know';
const setPickers = (at) => {
  $('stain').value = at.stain; $('sub').value = at.sub; fillSamples(); $('sample').value = at.sample; fillSessions(); $('session').value = at.session; fillStrips();
  $('mode').value = at.mode; $('strip').hidden = $('striplab').hidden = at.mode !== 'strip'; if (at.strip) $('strip').value = at.strip;
};
// ---- unsaved work. A new view drops what was drawn in the one before, and another slab ends the review. Before that the page asks
// once (in the page, #leave), with the choice to stay; it does not ask when nothing would be lost.
const OWN_NOTES = /^allineate |^py: /;                                                 // annotation layers that model runs and Python make
const noteKey = (l, a) => JSON.stringify([l.name, a.id, a.type, a.point, a.points, a.pointA, a.pointB, a.center, a.radii, a.description]);
/** the annotations drawn with Neuroglancer's own tools (outlines of traced shapes, `trace-…`, belong to the traced labels), by their keys */
const isNote = (l, a) => !!a && !OWN_NOTES.test(l.name) && !/^trace-/.test(a.id || '');
const notesNow = (h) => new Map((h.viewState().layers || []).filter((l) => l.type === 'annotation').flatMap((l) => (l.annotations || []).filter((a) => isNote(l, a)).map((note) => [noteKey(l, note), { layer: l, note }])));
const drawnNotes = (h) => [...notesNow(h).keys()];
let savedNotes = { hook: null, has: new Map() };                                 // those the view was opened with, or the last project file holds
// The browser can load the viewer's page alone again ("Reload frame" in its menu, #568). Its view comes back from its address, which has the outlines
// only. So until the shapes are back with all that belongs to them, this is what the page had when it went: { t: its trace-ui.js, talk: for the new
// page, draftMark, draftNow, draft, unsaved: what t gave, away: what was missing already, in short, notes: savedNotes.has, lost: a shape or a change was not
// finished, asked: Save waits for it }
let frameAgain = null, pageGoes = false;
for (const e of ['pagehide', 'pageshow']) window.addEventListener(e, () => { pageGoes = e === 'pagehide'; });
/** call it before a file is made; the function it returns, once the file is out, says that the file holds the labels and annotations */
function savePoint(h, all = true) {
  const t = h.trace, m = t && t.mark(), notes = all && { hook: h, has: notesNow(h) };
  const c = all && current, im = c && c.image;
  const asset = t && t.asset;
  return () => { if (t) t.saved(m); savedShapes.saved(asset); if (notes) savedNotes = notes; if (im && c.image === im) c.corrected = c.aligned = false; if (im && dataNow) dataNow.projectSaved(im); keepView(); };   // a page that ends without a word, as in a crash, starts again from that view
}
/** Before the labels go into a file or a link: every shape drawn so far is in them. It says that it waits, and throws when one is missing. */
async function shapesDone(h, say, what) {
  const t = h && h.trace; if (!t || !t.busy) return;
  say('finishing the last shape …'); const slow = setTimeout(() => say(`still finishing the last shape. The first one loads Python. The ${what} is made when it is done`), 8000);
  // the shapes are made in the viewer's frame. When another image is opened the frame goes, and its promise never settles: this page's own timer sees that
  let look; const gone = new Promise((_, no) => { look = setInterval(() => { if (hook() !== h) no(new Error('another image was opened meanwhile')); }, 250); });
  try { await Promise.race([t.settled(), gone]); } finally { clearTimeout(slow); clearInterval(look); }
  if (hook() !== h) throw new Error('another image was opened meanwhile');
}
let pyBusy = false;                                                             // Python runs now
let pyAt = '';                                                                  // the slab whose Python output the panel shows
let seen = null;                                                                 // the slab on screen, or the last one that was
const sameView = (at) => !!seen && ['sub', 'stain', 'sample', 'session', 'mode', 'imageId'].every((k) => at[k] === seen.at[k]) && (at.mode !== 'strip' || at.strip === seen.at.strip) && JSON.stringify(at.skip || []) === JSON.stringify(seen.skip);
const decisions = (n) => `${n} review decision${n === 1 ? '' : 's'} (keep with "Export JSON" or "Export CSV" in Review)`;
/** what is lost when the view goes; next: the slab that comes, null when the slab stays */
function unsaved(next) {
  const h = hook(), out = [], some = (n, one, more = one + 's') => `${n} ${n === 1 ? one : more}`; let t = null, notes = [];
  try { t = frameAgain ? frameAgain.unsaved : h && h.trace && h.trace.unsaved(); notes = h && savedNotes.hook === h ? drawnNotes(h).filter((a) => !savedNotes.has.has(a)) : []; } catch (e) { /* starting: nothing drawn yet */ }
  const keep = 'keep with "Export labels" in Annotate, or "Save project"';
  if (t && t.own) out.push(`${some(t.own, 'shape')} (${keep})`); else if (t && t.changed) out.push(`changes to ${t.loaded ? 'the labels loaded from a file' : 'labels saved before'} (${keep})`);
  if (t && t.away) {                                                             // shapes that wait for an approval (#531) come back with it
    const w = (h && h.trace && h.trace.waiting) || 0, k = h && h.trace && h.trace.awayKinds(); if (w) out.push(`${some(w, 'shape')} that wait${w === 1 ? 's' : ''} for your approval in the bar above (approve ${w === 1 ? 'it' : 'them'}, or open the file again)`);
    if (k || !w) out.push(`${k || 'comments or label sets'} of the saved file that the reload could not bring back (open the file again)`);
  }
  if (t && t.drawing) out.push('a shape that is not finished');
  if (frameAgain && frameAgain.away) out.push(`${frameAgain.away} of the saved file that the reload could not bring back (open the file again)`);
  const begun = (window.__modes && window.__modes.unsentComments) || 0; if (begun) out.push(`${some(begun, 'comment')} that you began and did not send`);
  if (notes.length) out.push(`${some(notes.length, 'annotation')} drawn with Neuroglancer's tools (keep with "Save project")`);
  if (current && current.corrected) out.push('sections, contrasts or positions that you corrected on this image (keep with "Save project")');
  if (current && current.aligned) out.push('how you aligned the images (keep with "Save project")');
  if (backWaits()) out.push(`what you aligned or corrected on the images before (press "${cameFrom.text}", then "Save project")`);
  if (marking()) out.push('the pairs that you marked to align two images (press "Done", then "Save project")');
  const n = next && !sameView(next) && window.__modes ? window.__modes.unsavedReview : 0; if (n) out.push(decisions(n));
  return out;
}
/** what "Save project" would keep of the work on screen and no file holds yet: shapes, Neuroglancer's annotations, corrected facts */
function unsavedCount() {
  const h = hook(); if (!frameAgain && (!h || !h.ready)) return 0;
  try { const t = frameAgain ? frameAgain.unsaved : h.trace && h.trace.unsaved(), notes = h && savedNotes.hook === h ? drawnNotes(h).filter((a) => !savedNotes.has.has(a)).length : 0; return (t ? t.count : 0) + notes + (current && current.corrected ? 1 : 0) + (current && current.aligned ? 1 : 0) + (backWaits() ? 1 : 0) + (marking() ? 1 : 0); } catch (e) { return 0; }
}
let answer = () => {};                                                          // settles the question that is open
// The answer counts at once: the browser reports a closed dialog only with its next frame, which can be a second later on a busy computer (#414)
const leaveSaid = (go) => { $('leave').close(); answer(go); };
$('leave-stay').onclick = () => leaveSaid(false); $('leave-go').onclick = () => leaveSaid(true); $('leave').oncancel = (e) => { e.preventDefault(); leaveSaid(false); };   // Escape: stay
$('leave').onclose = () => { if (!$('leave').open) answer(false); };             // closed in another way. Still open: a late event of the question before
/** Put the question: what is lost, and why. True: go on; false: stay; null: another question replaced this one. */
function ask(why, what) {
  answer(null);                                                                  // not possible by hand: the question covers the page
  $('leave-head').textContent = why;
  $('leave-what').replaceChildren(...what.map((t) => { const li = document.createElement('li'); li.textContent = t; return li; }));
  const d = $('leave'); if (!d.open) d.showModal();
  return new Promise((res) => { answer = res; });
}
/** before a new review queue replaces the one with these decisions (Review) */
const askReview = (n) => ask(`Another queue replaces this one. Not saved on ${nameOf(seen.at)}:`, [decisions(n)]);
/** before a change of mode ends the shape that is being drawn (Annotate) */
const askShape = () => ask('Another mode ends the shape that you are drawing.', ['a shape that is not finished (to keep it, stay and finish it first)']);
// Reloading or closing the tab: only the browser can ask then, in its own words. The Neuroglancer page's own reload (ng-hook.js)
// is not a reload of this page, so it asks nothing.
window.addEventListener('beforeunload', (e) => { if (unsaved({}).length || (dataNow && dataNow.lost().length)) { e.preventDefault(); e.returnValue = true; } });
// A reload opens what is on screen now: the mode, the image and the place (#483). Shapes and annotations are as they were last saved, or as the
// link has them: the browser has asked about the changes. An image of this computer needs its files again, and a review set knows its own way: for both, the address counts.
// firstView: `opens` of the view that the page started with, from the moment it begins: a project file may replace it before the start is
// over (#387). startOver: the start has ended, also with an error
let firstView = null, startOver = false;
function viewNow() {
  if (otherLink()) return null;                                                  // a link typed into this tab: the reload opens it
  const m = window.__modes; if (!m || (from.again && !startOver) || frameAgain) return undefined; if (m.structures.open || isLocal(current && current.image)) return null;
  const again = { explore: document.body.dataset.hwExplore, corrected: !!(current && current.corrected), aligned: !!(current && current.aligned) || backWaits() };
  const as = (ng) => keptHash(linkText(ng)), search = '';
  try {
    const h = hook(); if (h && h.unread && h.unread()) return undefined;         // the frame was loaded again and has not read its view yet: what was kept stays
    const { ng } = linkView();
    again.talk = talkWithSets(h.trace ? h.trace.savedTalk() : talkBack, project.otherSets(h));
    if (h.trace) { const o = h.trace.savedOutlines(ng.layers); if (!o) { again.talk = withoutTalk(again.talk); return again.talk && (again.talk.away || again.talk.own) ? { search: location.search, hash: location.hash, again: { ...again, ...numbersOf(numbersNow()) } } : null; } ng.layers = [o, ...o.beside].reduce((l, q) => drawnAsSaved(l, q.name, o.ids, q.outlines), ng.layers); }   // null: the layer of the outlines was taken away by hand, and the address still has the shapes
    if (savedNotes.hook === h) ng.layers = notesAsSaved(ng.layers, [...savedNotes.has.values()], isNote); return { search, hash: as(ng), again };
  } catch (e) { /* the image is not there yet */ }
  again.talk = firstView === null || opens === firstView ? talkBack : null;
  if (current) return { search, hash: as(shared && shared.ng && (firstView === null || opens === firstView) ? shared.ng : undefined), again };
  if (from.again && hashS !== null && !cameUp) return undefined;                 // the kept view has not come up, as without a network: it waits for the next reload (#527)
  return hashS === null ? { search: withMode(from.search, m.mode), hash: '', again } : null;
}
const keepView = () => { try { const v = viewNow(); if (v === undefined) return;
  const room = keepStart(v) || !v || !!(v.again.talk && keepStart({ ...v, again: { ...v.again, talk: withoutTalk(v.again.talk) } })); if (!room) keepLost(); savedShapes.keep(room ? null : hook()); }   // no room: then it says how many comments there were, or that there was a view, and what was saved on it is missing
  catch (e) { /* the page is still starting: what it started from stays */ } };
window.addEventListener('pagehide', keepView); document.addEventListener('visibilitychange', () => { if (document.hidden) keepView(); });   // a tablet may drop a hidden tab without a word
/** `next` is on screen already, with shapes that are not saved: it stays as it is, instead of a question whether to drop them (#539) */
const keepsWork = (next) => { try { return !!current && sameView(next) && !!traceApi().unsaved(); } catch (e) { return false; } };
/** go(): drops the view and opens `next`; stay(): the person keeps it. Without unsaved work, go() runs at once. */
function leave(next, go, stay = () => null) {
  const what = unsaved(next); if (!what.length) return go();
  return ask(`This opens a new view. Not saved on ${nameOf(seen.at)}:`, what).then((a) => {
    if (a === null) return null; if (!a) return stay();
    if (!sameView(next) && window.__modes) window.__modes.dropReview(); return go();
  });
}
// Opens are numbered. Each one takes the slab before off the screen at once, and only the latest may put one there or report a
// failure: whatever an older one still finds is dropped.
let nameNote = '';                                                               // a link or file whose names do not fit its image (named), or that could not be read in full (sayUnread); once it is open: what the page says of its strip
/** says it over the viewer, which every mode shows, until the person closes it or another image opens; before what is said there already */
function sayOver(text) { const e = $('imagenote'); if (text) { e.firstChild.textContent = `${text} ${e.hidden ? '' : e.firstChild.textContent}`.trim(); e.hidden = false; } }
let unsaid = () => '';                                                           // said over the next image of the data panel: the page started with that panel (?data=)
let dressed = -1;                                                                // `opens` of a view that a scene file gave its brightness
let heldRoles = [];                                                              // what the views of the link or file on screen show, by role
let plainView = -1;                                                              // `opens` of a view that no link, file or project brought its shapes with
let opens = 0, cameUp = false, leaveView = () => {}, viewLeft = null;         // cameUp: an image was open before this view. viewLeft: settles when the slab on screen is taken off
/** `none`: said in place of the name of a slab, when none is chosen: a link to other data */
function clearView(waiting, none = '') {
  if (none) document.body.dataset.hwNone = none; else delete document.body.dataset.hwNone;
  delete document.body.dataset.hwStart;                                          // the ways to open something, in place of the viewer (packages/app/src/modes/start-panel.ts)
  parkSaved(); frameAgain = null; const wasImage = !!(current && current.image); opens++; cameUp ||= !!current; current = null; forgetPhotos(); guard.clear(); lack.stop.abort(); lack.h = null; unclear.clear(); inNote.clear(); if (wasImage) fillModels(); leaveView(); viewLeft = new Promise((res) => { leaveView = res; });
  const f = document.createElement('iframe'); f.id = 'ng'; f.title = 'Neuroglancer'; $('ng').replaceWith(f);   // a new, empty frame: the old viewer is gone now, not when a page has loaded
  if (runTask) { banner.finish(runTask, true, 'stopped: another slab was chosen'); runTask = null; }
  channels.reset(); evenKey = depthKey = placeKey = ''; evenView = null; $('evenstate').textContent = waiting && !none ? READING : ''; $('evenstate').dataset.state = 'wait'; nameNote = lackNote = '';
  for (const id of ['evennote', 'modelreads', 'pyreads', 'missnote', 'placenote', 'slabdepth', 'trace-status']) $(id).textContent = '';
  listNow(); $('missnote').hidden = $('placenote').hidden = $('openfail').hidden = true; setBar.say('');
  document.body.classList.remove('hw-image', 'hw-cut', 'hw-local', 'hw-stack'); $('layerlist').hidden = true; refreshSets(); $('planebar').hidden = $('imagenote').hidden = $('partsnote').hidden = true;
  if (pyAt) { $('pyout').textContent = `Output from ${pyAt}, in a view that is closed now:\n${$('pyout').textContent}`; pyAt = ''; }
  $('openwait').textContent = waiting; $('openwait').hidden = !waiting;
  updateInfo(); return opens;
}
// a choice in the pickers: one choice can change several of them, so the opening starts when they have settled
const SETTLE = 150;
function choose(go = () => {}) {
  if (keepsWork(pickers())) return current;
  leave(pickers(), () => { go(); linkPlaces = ''; const n = clearView(`Opening ${nameOf(pickers())}…`); setTimeout(() => { if (n === opens) open(); }, SETTLE); }, () => setPickers(seen.at.mode === 'image' ? seen.pickers : seen.at));
}

/** the other stains of the acquisition (Explore, issue #150) as hidden image layers, each at its own place on the main stain's grid */
async function hiddenStains(stains, at, sp, off, view, skip, live = null) {   // live: the open viewer they are added to (its page has its own addresses, as in channels-ui.js)
  const made = await Promise.all(stains.filter((st) => st !== at.stain).map(async (st) => {
    const ids = assets.filter((a) => a.sub === at.sub && a.sample === at.sample && a.stain === st && a.session === at.session && !skip.includes(a.zarr)).sort((a, b) => a.chunk - b.chunk).map((a) => a.zarr);
    if (!ids.length) return null;
    try {
      const z = new Slab(ids); await z.init(true); const L0 = z.levels[0], name = `${st} (${(at.mode === 'slab' && swOk ? z.listed : z.ids).length} strips)`;
      if (!sameSpacing(L0.sp, sp, SP_TOL)) throw new Error(`voxel size ${L0.sp.join(' x ')} um, the main stain has ${sp.join(' x ')} um`);
      if (at.mode !== 'slab' || !swOk) return { stain: st, layer: { ...ngState(z.ids, { sp, off }, view).layers[0], name, visible: false } };   // Neuroglancer places each zarr itself
      const l = ngStateVirtual(z.listed, { sp }, view, slabValues()).layers[0], transform = offsetTransform(off, L0.origin, sp);
      const url = live ? live.volumes.slabUrl(z.listed, slabValues()) : l.source;
      return { stain: st, layer: { ...l, source: transform ? { url, transform } : url, name, visible: false } };
    } catch (e) { banner.log(`${st} is left out: ${e.message}`, 'error'); return null; }
  }));
  return made.filter(Boolean);
}

// The plane a slab opens on: inside the tissue, and the same for all stains of the acquisition, when their correction
// files say where that is (issue #273), else the middle of most strips: the archive states some strips far from the others in depth. The files are small (about 30 KB); a slow answer is not waited for.
async function openingPlane(src, join) {
  const L = src.levels[0]; if (!src.ids) return L.shape[0] / 2;
  const at = join ? join.order.map((i, k) => join.shift(i, 0, Math.round(k ? join.seams[k - 1].cut : 0))[0]) : L.offs.map((o) => o[0]), mid = at.sort((a, b) => a - b)[at.length >> 1] + src.members[0].levels[0].shape[0] / 2;
  const strips = src.members.map((m, i) => ({ id: src.ids[i], levels: m.levels, was: m.was, filled: m.filled })), me = assets.find((a) => a.zarr === src.ids[0]) || {}, others = new Map();
  for (const a of assets) if (a.sub === me.sub && a.session === me.session && a.sample === me.sample && a.stain !== me.stain && !others.has(a.stain)) others.set(a.stain, a.zarr);
  const find = evenFiles.openingDepth(strips, [...others.values()]).catch(() => null);
  const um = await Promise.race([find, sleep(1500)]);
  return um == null ? mid : Math.floor(um / L.sp[0]) + 0.5;
}
/** the view of a link or project file with every slab named by all its strips: older ones name only some (#295). `ids`: those of the slab being opened, of `rows` */
async function wholeSlabs(ng, ids, rows, skip) {
  const known = new Map(), named = []; withWholeSlabs(ng, (some) => { named.push(some); return null; });
  const slabWith = (a) => assets.filter((q) => q.sub === a.sub && q.session === a.session && q.sample === a.sample && q.stain === a.stain && !skip.includes(q.zarr)).sort((x, y) => x.chunk - y.chunk).map((q) => q.zarr);
  await Promise.all(named.map(async (some) => {
    const a = assets.find((q) => q.zarr === some[0]) || some.map((id) => assets.find((q) => q.zarr === id)).find(Boolean) || null;
    if (some.some((id) => !assets.some((q) => q.zarr === id))) {                  // made before the archive stored some strips anew (#242): by the names that they have now
      const slabs = a ? [slabWith(a)] : [ids, ...[...new Set(assets.filter((q) => q.sub === rows[0].sub && q.session === rows[0].session && q.sample === rows[0].sample && q.stain !== rows[0].stain).map((q) => q.stain))].map((stain) => slabWith({ ...rows[0], stain }))];
      for (const now of slabs) {
        if (now.length !== some.length) continue; if (now !== ids) { const z = new Slab(now); await z.init(true).then(() => joins.of(z)).then((j) => j && z.widen(j)).catch(() => {}); }   // where its strips lie now, too
        const m = madeOn(some.join('+'), now.join('+')); if (!m) continue;
        nameNote = [nameNote, m.filled.length && `The link or file was made before, but ${filledText(m.filled)}. So results of models on this stain are left out, and shapes of the link lie at the earlier places, which can be beside the tissue.`, movedText('The link or file was', m.moved)].filter(Boolean).join(' ');
        if (!m.filled.length) known.set(some.join(), now); return;
      }
      return;
    }
    if (!a || some.length < 2) return;
    const all = rows.includes(a) ? rows : assets.filter((q) => q.sub === a.sub && q.session === a.session && q.sample === a.sample && q.stain === a.stain && !skip.includes(q.zarr)).sort((x, y) => x.chunk - y.chunk);
    if (!some.every((id) => all.some((q) => q.zarr === id)) || some.join() === (all === rows ? ids : all.map((q) => q.zarr)).join()) return;   // the same strips in another order are named anew too
    const z = all === rows ? null : new Slab(all.map((q) => q.zarr)); if (z) await z.init(true).catch(() => {});
    known.set(some.join(), z ? z.listed : ids);
  }));
  return withWholeSlabs(ng, (some) => { const all = known.get(some.join()); return all && all.length ? all : null; });
}
/**
 * Open what the pickers name; resolves to the slab on screen, or null when it could not be opened or a newer choice replaced it.
 * stains: other stains as hidden channels (Explore); skip: zarr ids to leave out
 */
async function open(ngOverride = null, stains = [], skip = [], what = 'link') {   // what: 'link' or 'project file' (the state guard's prompts)
  annotateGeneric(false);
  const at = pickers(); let note = nameNote; const n = clearView(`Opening ${nameOf(at)}…`), latest = () => n === opens; if (!ngOverride) plainView = opens; heldRoles = ngOverride ? rolesIn(viewSet) : [];
  if (files.stale) {                                                            // the list is older than the dataset: this slab is asked for anew
    await files.piece(at.sub, at.sample); if (!latest()) return null; if (files.note !== saidNote) { saidNote = files.note; banner.log(files.note, 'error'); }
    const keep = { session: $('session').value, strip: $('strip').value }; fillSessions(); if ([...$('session').options].some((o) => o.value === keep.session)) { $('session').value = keep.session; fillStrips(); }
    if ([...$('strip').options].some((o) => o.value === keep.strip)) $('strip').value = keep.strip;
  }
  // One strip: by its name, since its file may have been replaced on DANDI. A link to the earlier file opens that; a choice of the person, the file of today
  if (at.mode === 'strip') {
    // (some strips have two files of one name: a file of today is taken itself); one of another slab than the pickers name is not this strip
    const want = linkStrip || at.strip, f = want ? files.find(want) : null, s = f && ['sub', 'sample', 'stain'].every((k) => f[k] === at[k]) && (!at.session || f.session === at.session) ? f : null, now = s ? assets.find((a) => a.zarr === want) || assets.find((a) => sameStrip(a, s)) : null, linked = !!linkStrip || want === oldStrip?.zarr;
    oldStrip = s && now && now.zarr !== want && linked ? s : null;
    at.strip = oldStrip ? want : now ? now.zarr : s ? want : '';
    const t = oldStrip ? `The file of strip ${s.chunk} was replaced on DANDI after this link or file was made. The earlier file is shown.` : want && !s ? `The strip that was asked for (${String(want).slice(0, 40)}) is ${f ? 'of another slab' : 'in no list of this site'}. Another strip is shown.` : '';
    if (t) { banner.log(t, 'error'); nameNote = [t, nameNote].filter(Boolean).join(' '); }
    fillStrips(); if (at.strip) $('strip').value = at.strip;
  }
  linkStrip = null;
  const rows = sel().filter((a) => !skip.includes(a.zarr)), bt = banner.start('open', `Opening ${at.mode === 'slab' ? `the stitched slab (${rows.length} strips)` : 'one strip'} · ${nameOf(at)}`);
  try {
    if (!rows.length) throw new Error('the list of the app has no strips for it');
    if (at.mode !== 'slab') at.strip ||= rows[0].zarr; else evenFiles.prefetch(rows[0].zarr);   // for the opening plane, and the correction is there with the first chunks
    const src = at.mode === 'slab' ? new Slab(rows.map((a) => a.zarr)) : new Zarr(at.strip); await src.init(); if (!latest()) return replaced(bt);
    if (at.mode !== 'slab' && src.levels[0].sp.every((v) => v === 1)) {            // one strip is shown as its file says
      await new Slab(rows.map((a) => a.zarr)).init().catch(() => {}); if (!latest()) return replaced(bt); const r = resized.get(at.strip);
      if (r) nameNote = `The file of this strip states a voxel size of ${sizeText(r.said)}, but all other strips of the slab state ${sizeText(r.used)}. Sizes and the scale bar are wrong here. The whole slab shows it at the right size.`;
    }
    if (at.mode === 'slab' && !swOk && src.members.some((m) => m.placed)) nameNote = 'This browser cannot put the slab together itself. Some strips have a new file with a corrected place and others may not, so strips, results, and shapes can lie beside each other here.';   // the viewer then places every file by itself (#242)
    const virtual = at.mode === 'slab' && swOk, join = virtual ? await joins.of(src).catch(() => null) : null, whole = join ? src.joined(join) : src; if (!latest()) return replaced(bt);   // a table that cannot be read: the viewer's page says so
    const L0 = (slabValues() ? whole : src).levels[0], sp = L0.sp, off = src.ids ? L0.origin : L0.tr, ids = virtual ? src.listed : src.ids || [at.strip];
    const others = hiddenStains(stains, { ...at, session: rows[0].session }, src.before ? src.before.sp : sp, off, { cx: 0, cy: 0, z: 0, p: 1 }, skip); others.catch(() => {});   // read while the opening plane is looked up; their layers do not hold a place
    const opening = () => openingPlane(src, slabValues() ? join : null), z0 = ngOverride ? L0.shape[0] / 2 : await opening(); if (!latest()) return replaced(bt);
    const frame = $('ng').getBoundingClientRect(), wum = L0.shape[2] * sp[2], hum = L0.shape[1] * sp[1], extent = L0.shape.map((n, a) => n + (L0.start || [0, 0, 0])[a]);   // extent: from the zero point of the slab, where the grid can start earlier
    const view = { cx: extent[2] * sp[2] - wum / 2, cy: hum / 2, z: z0, p: Math.max(wum / Math.max(frame.width - 330, 300), hum / Math.max(frame.height, 300)) * 1.05 };   // leave room for Neuroglancer's layer panel
    const state = virtual ? ngStateVirtual(ids, { sp }, view, slabValues()) : ngState(ids, { sp, off }, view);   // virtual volume: our blended stitch, not Neuroglancer's native overlap compositing
    const extra = [];
    for (const { stain, layer } of await others) { state.layers.push(layer); extra.push({ stain, layer: layer.name }); }
    if (!ngOverride) Object.assign(state, colors.ground());
    if (ngOverride && virtual) ngOverride = await wholeSlabs(ngOverride, ids, rows, skip);
    if (ngOverride && latest()) Object.assign(state, admitView(ngOverride, what, whole, ids, state));   // a link or project file: its Neuroglancer state once checked (layers, view, shader, panels)
    else if (latest()) extra.push(...await channels.decorate(state, { sp, origin: off, ids }));   // the stains chosen in the channel manager (issue #18), not already in the view
    if (!latest()) return replaced(bt);
    viewStain = at.stain; $('openwait').hidden = true;
    const f = document.createElement('iframe'); f.id = 'ng'; f.title = 'Neuroglancer'; f.allow = 'fullscreen';
    openFrame(f, 'ng/index.html?embedded=1', JSON.stringify(state)); $('ng').replaceWith(f);
    current = { at, joins: !!join, opening: ngOverride ? opening : () => z0, ...(ngOverride && state.layout ? { layout: state.layout } : {}), skip, ids, sp, off, dropped: src.dropped || [], lacks: src.lacks || [], members: [...src.members || [], ...src.spare || []], shape: extent, channels: [{ stain: at.stain, layer: state.layers[0].name }, ...extra] }; seen = current; polled = 0; wasBusy = false; refreshSets(); photoAhead(current);
    banner.finish(bt, true, `${ids.length} strip${ids.length > 1 ? 's' : ''}${current.dropped.length ? `, the archive states ${current.dropped.length} of them on top of others` : ''}${current.lacks.length ? `, ${current.lacks.length} not complete in the archive` : ''}, level-0 grid ${L0.shape.join(' x ')}`);
    if (nameNote) { $('missnote').textContent = nameNote; $('missnote').hidden = false; } sayOver(note); sayOver(files.over);   // a list that may be old is said over the image
    updateInfo(); return current;
  } catch (e) {
    if (!latest()) return replaced(bt);
    banner.finish(bt, false, e.message); clearView(''); $('openfail').textContent = `${nameOf(at)} cannot be shown: ${e.message}.`; $('openfail').hidden = false; sayOver(note); return null;
  }
}
// ---- images opened from other dandisets and from folders on the computer (issue #269, docs/design/DATA-SOURCES.md). open-data.js asks which image and what its files do not
// say; the Neuroglancer page finds the image in __openImages by its id and reads it itself.
window.__openImages = new Map();
guard.ctx.fileIds = { has: (id) => window.__openImages.has(id) };
guard.ctx.openZarrs = { has: (id) => [...window.__openImages.values()].some((im) => zarrsIn(im.info).includes(id)) };   // OME-Zarrs the viewer reads itself (#242)
// the images that are open together (#242): on or off, how much of each is seen, its brightness
let layerList = null;
// aligning two of them by hand: the views live in the Neuroglancer page (packages/app/src/compare/align3d-views.ts), the tools in a bar under them
let alignBar = null;
const laying = () => { const h = hook(), v = h && h.ready && h.align3d; return v && v.on ? v : null; };
/** pairs are marked or changed, and "Done" is not pressed yet */
const marking = () => { const v = laying(); return !!v && v.info().changed; };
/** the image at `i` beside the first one lies where the person marked it, or (null) where its file says */
async function layAs(i, hand) {
  const m = await layerNamed(), c = current, h = hook(), im = c && c.image; if (!im || !im.beside || !im.beside[i] || !h || !h.ready) return;
  const b = layByHand(im.beside[i], hand, im), r = typeof b === 'string' ? b : hand ? m.broughtBack(im, 0, i + 1, b) : { info: m.takenBack(im, i + 1) }; if (typeof r === 'string') return banner.log(r, 'error');   // what was laid on it goes along
  const { info } = r; window.__openImages.get(info.id).info = info; c.image = info; c.aligned = true; showLayers(info);
  try { await h.setImage(info); banner.log(`${b.name} lies ${hand ? 'as aligned by hand' : 'where its file says'}`); } catch (e) { banner.log('the image could not be laid again: ' + e.message, 'error'); }
}
const alignTools = () => (alignBar ||= import('./open-data.js').then((m) => m.installAlign3dBar({ bar: $('align3d'), views: () => { const h = hook(); return (h && h.ready && h.align3d) || null; }, apply: layAs, busy: (on) => { document.body.classList.toggle('hw-align3d', on); if (window.__modes) window.__modes.updatePlane(); } })));
/** the layers of the image at `i` beside the first one, and those of the first one */
const layersFor = (all, i) => { const from = all.findIndex((q) => q.beside === i), next = all.findIndex((q, k) => k > from && q.beside !== undefined); return { other: all.slice(0, all.findIndex((q) => q.beside !== undefined)).map((q) => q.layer), own: all.slice(from, next < 0 ? undefined : next).map((q) => q.layer) }; };
// aligning two of them by software (#654): the button in the list and the tool in Run come to the same bar. The work and its views are in the Neuroglancer page (packages/app/src/compare/auto-views.ts)
let autoBar = null, autoOn = null;                                               // its promise, and the bar once it is there
const autoViews = () => { const h = hook(); return (h && h.ready && h.autoAlign) || null; };
let shutAfter = null;                                                             // Display was closed when the alignment began, so it closes with the bar; null: none runs
const autoTools = () => (autoBar ||= import('./open-data.js').then((m) => (autoOn = m.installAutoBar({ bar: $('autoalign'), views: autoViews, image: () => current && current.image, apply: layAs, next: () => otherWay(), adjust: (l) => { colors.choose(l); window.__modes.openDisplay(); }, busy: (on, bar) => { if (window.__modes) { if (bar) shutAfter ??= !window.__modes.displayOpen; else { if (shutAfter) window.__modes.closeDisplay(); shutAfter = null; } } document.body.classList.toggle('hw-align3d', on); document.body.classList.toggle('hw-autobar', bar); if (window.__modes) { window.__modes.compare(on); window.__modes.updatePlane(); } } }))));
async function alignAuto(i, told) {
  const bar = await autoTools(), { besideLayers, namesOf } = await import('./open-data.js'), im = current && current.image, no = !im || !im.beside || !im.beside[i] ? 'This image is not open.' : laying() || byHand.waits ? 'Finish aligning by hand first.' : ''; if (no) { bar.refuse(no); return { error: no }; }
  const all = besideLayers(im), names = namesOf(im, all), r = await bar.start({ info: im, beside: i, layers: layersFor(all, i), names: { own: names[all.findIndex((q) => q.beside === i)], other: names[0] } }, told); banner.log(`align automatically: ${r.error || r.no || (r.hand ? 'a fit was found' : 'stopped')}. ${(r.say || []).join(' ')}`, r.error ? 'error' : undefined); return r;
}
// "Align two images": the same button wherever images are on screen, and the tool in Run. Both have the images from one list (packages/app/src/compare/open-images.ts). Two
// that do not lie on each other yet, such as two of a stack, are opened on each other first; `cameFrom` is the way back, and what was kept there goes along
let layerNames = null, cameFrom = null;                                          // the module with that list, once an image is open
/** two images are open to be aligned, and what was done on the images before is in no file yet */
const backWaits = () => { if (current && cameFrom && cameFrom.pair === current) for (let f = cameFrom; f; f = f.before) if (f.aligned || f.corrected) return true; return false; };
const layerNamed = () => (layerNames ? Promise.resolve(layerNames) : import('./open-data.js').then((m) => { layerNames = m; if (window.__modes) window.__modes.updatePlane(); refreshTwo(); return m; }));
const NO_IMAGES = { shown: 'one', images: [], software: 'The images are loading.', hand: 'The images are loading.' };
let onesOf = [];
const openOnes = () => { if (!layerNames) return NO_IMAGES; const im = current && current.image || null, slab = isSlab(current); if (onesOf[0] !== im || onesOf[1] !== slab) onesOf = [im, slab, layerNames.openImages(im, slab)]; return onesOf[2]; };
/** the images in the views come first, the active one moves */
const firstOnes = () => { if (!layerNames) return { stays: 0, moves: 0 }; const v = comparing() && comparing().info(), z = v ? v.views.map((q) => q.plane) : [planeNow()]; return layerNames.firstTwo(openOnes(), !v ? (openOnes().shown === 'stack' ? z : []) : v.active > 0 ? [z[0], z[v.active]] : z); };
/** pressed right after an image was opened: waits for its view, and says so. false: another image came, or it does not come */
async function viewThere() {
  const c = current, there = () => { const h = hook(); return !!h && h.ready; }, WAITS = 'The images are still loading. They are shown in the other way when they are there.';
  for (let k = 0; k < 1200 && current === c && !there(); k++) { if (!$('told').textContent) tell(WAITS, 'hint'); await new Promise((r) => setTimeout(r, 100)); } if ($('told').textContent === WAITS) tell(''); return current === c && there();
}
/** opens images that are on screen in another way. What was done on them waits meanwhile, so nothing asks about it; `why`: they are not opened, and all is as before */
async function reopen(what) {
  const c = current, way = cameFrom, was = { aligned: !!c.aligned, corrected: !!c.corrected }; let why = ''; cameFrom = null; c.aligned = c.corrected = false;
  try { await openEntry(what); } catch (e) { why = e.message; } if (current === c) { Object.assign(c, was); cameFrom = way; } return { was, why, there: current !== c && !!current && !!current.image };
}
const looksOn = (m, given) => (s, info) => { s.layers = given.reduceRight((l, k, i) => m.withLook(info, l, i, k), s.layers); return given.some((k) => k && k.gray); };
/** `how`: 'software', 'hand', or 'on', which only opens the two on each other */
async function alignTwo(stays, moves, how, told) {
  const m = await layerNamed(), c = current, im = c && c.image, all = openOnes(), no = all[how] || (stays === moves ? 'Choose two different images.' : laying() || byHand.waits || autoOn && autoOn.on ? 'Two images are being aligned already.' : ''); if (no) return { error: no };
  let at = m.inPlace(all, stays, moves);
  if (at === null && how === 'hand' && all.shown === 'stack') { await (await compareBar).openAlign({ stays, moves }); return {}; }
  if (at === null) {
    if (!await viewThere()) return { stopped: true };
    const h = hook(), v = comparing(), display = window.__modes.displayOpen, two = m.twoOf(im, stays, moves), ng = h.core.state(), given = [stays, moves].map((k) => m.lookOf(im, ng.layers, k)), was = { aligned: !!c.aligned, corrected: !!c.corrected }, from = { info: im, ng, given, arrangement: v && v.info().views.length > 1 ? v.arrangement() : { views: [{ plane: stays }, { plane: moves }], active: 1 }, stays, moves, text: m.backTo(all), ...was, before: cameFrom && cameFrom.pair === c ? cameFrom : null };
    // they open where they lie now and as they are shown now. What was kept before waits on the way back, so nothing asks about it here
    const r = await reopen({ ...two, how: 'layers', arrive: (o) => ({ ...o, info: m.laidAsBefore(o.info, m.placedNow(im, stays, moves)) }), dress: looksOn(m, given) });
    if (r.why) return { error: r.why }; if (!r.there || !current.image.beside) return { stopped: true };   // the person stays with what is not saved
    cameFrom = { ...from, display, pair: current, laid: current.image.beside[0] }; refreshTwo(); at = 0;
  }
  if (how === 'on') return {};
  if (how === 'hand') { const l = m.besideLayers(current.image), names = m.namesOf(current.image, l); await byHand.start(at, { own: names[l.findIndex((q) => q.beside === at)], other: names[0] }); return {}; }
  return alignAuto(at, told);
}
/** the other way to see the images on screen, in words: the way back when there is one, else side by side, or two of them on each other; '' for a volume */
const otherWay = () => { const all = openOnes(); return cameFrom && cameFrom.pair === current ? cameFrom.text : !layerNames || !current ? '' : layerNames.notApart(current.image || null) !== null ? layerNames.APART : all.shown === 'stack' && all.images.length === 2 && !all.software ? 'On each other' : ''; };
async function goOther() {
  if (cameFrom && cameFrom.pair === current) return goBack();
  const m = await layerNamed(); if (!await viewThere()) return; const im = current.image, h = hook(), why = m.notApart(im || null); if (laying() || byHand.waits || autoOn && autoOn.on) return;
  if (why) return tell(why, 'error'); if (why === null) { const r = await alignTwo(0, 1, 'on'); if (r.error) tell(r.error, 'error'); return; }
  const keys = openOnes().images.map((q) => q.key), layers = h.core.state().layers, given = keys.map((k) => m.lookOf(im, layers, k)), set = m.twoOf(im, ...keys), r = await reopen({ assets: set.assets, facts: set.facts.map((f, i) => (f.section === undefined && toldOf.get(set.assets[i].asset)) || f), how: 'beside', arrive: (o) => ({ ...o, info: m.laidApart(im, o.info) }), dress: looksOn(m, given) });
  if (r.why) tell(r.why, 'error'); if (r.there) { Object.assign(current, r.was); refreshTwo(); }
}
/** what was on screen before two images were opened on each other, with the fit that was kept */
async function goBack() {
  const f = cameFrom, c = current; if (!f || !c || f.pair !== c) return; if (autoOn) autoOn.end();
  const m = await layerNamed(), b = c.image.beside[0], fit = JSON.stringify(b.matrix) !== JSON.stringify(f.laid.matrix) || b.hand?.by !== f.laid.hand?.by ? m.broughtBack(f.info, f.stays, f.moves, b) : { info: f.info, say: '' }, bad = typeof fit === 'string'; if (bad && !await ask('The fit cannot be taken along:', [fit])) return;
  const h = hook(), ng = m.viewMoved({ ...f.ng, layers: h && h.ready ? m.looksBack({ ...f, layers: f.ng.layers }, c.image, h.core.state().layers) : f.ng.layers }, bad ? undefined : fit.moved), was = { aligned: c.aligned, corrected: c.corrected };
  cameFrom = null; c.aligned = c.corrected = false; await leave(imageAt(f.info), () => openSpec(specOf(bad ? f.info : fit.info), ng, 'link', f.arrangement, bad ? '' : fit.say));
  if (current === c) { Object.assign(c, was); cameFrom = f; return; } if (!current) return; if (!f.display) window.__modes.closeDisplay(); current.corrected = f.corrected; current.aligned = f.aligned || !bad && fit.info !== f.info; if (f.before) cameFrom = { ...f.before, pair: current }; refreshTwo();
}
const alignRun = {
  images: openOnes, first: firstOnes,
  run: (stays, moves, told) => alignTwo(stays, moves, 'software', (p) => told(p.step === 'read' ? p : { step: 'align', done: p.done, total: 1 })).then((r) => (r.stopped || r.error ? r : { lines: r.no ? [`${r.no} Nothing was changed.`, ...r.say] : ['Fitted by software, not checked. Compare before and after beside this panel, then keep it or drop it.', ...r.say] })),
  stop: () => { if (autoOn) autoOn.end(); },
};
let twoBar = null;
/** the button stands under an opened image. Not on a slab: the dataset places its stains, and none of them can be aligned */
function refreshTwo() {
  if (!layerNames || !current) return;
  twoBar ||= layerNames.installAlignTwo({ images: openOnes, first: firstOnes, back: otherWay, goBack: () => void goOther(), start: async (stays, moves, how) => (await alignTwo(stays, moves, how)).error || '' });
  const box = $('planebar'); if (twoBar.element.parentElement !== box) box.append(twoBar.element); twoBar.element.hidden = openOnes().images.length < 2; twoBar.refresh();   // one image: nothing to align, and its bar stays one row
}
const byHand = {
  async start(i, names) { const bar = await alignTools(), { besideLayers } = await import('./open-data.js'), c = current; if (!c || !c.image || !c.image.beside) return; if (autoOn) autoOn.end();
    const im = c.image, layers = layersFor(besideLayers(im), i), there = () => { const v = autoViews(); return !!v && v.loaded(layers.own) && v.loaded(layers.other); }, WAITS = 'The images are still loading. Aligning starts when they are there.';   // it takes the place of the line on how a tool works, which is also at the top
    if (byHand.waits) return; if (!there()) { byHand.waits = true; for (let k = 0; k < 1200 && current === c && c.image === im && !there(); k++) { const on = $('told'); if (!on.textContent || on.dataset.kind === 'tool') tell(WAITS, 'hint'); await new Promise((r) => setTimeout(r, 100)); } byHand.waits = false; if ($('told').textContent === WAITS) tell(''); if (current !== c || c.image !== im) return; }
    const why = there() ? bar.start(im, { beside: i, names, layers }) : 'The images have not loaded. Look whether they are on the screen, then try again.'; if (why) { banner.log(why, 'error'); tell(why, 'error'); } },
  auto: (i) => void alignAuto(i),
  back: (i) => layAs(i, null),
  async save(i) { const { alignFile } = await import('./open-data.js'), im = current && current.image, f = im && alignFile(im, i); if (!f) return; const short = (n) => n.replace(/\.ome\.zarr$/, '').replace(/[^\w+-]+/g, '-').slice(0, 80), a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(f, null, 2)], { type: 'application/json' })); a.download = `${short(im.beside[i].name)}_to_${short(im.name)}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); },
};
let layersNow = null;                                                             // the list, once it is there
/** the stains and contrasts of the dataset of the image on screen */
const contrastsNow = () => { const f = current && current.image && filesIn(current.image)[0], d = f && f.dandi && datasetsHere && datasetsHere.find((q) => q.id === f.dandi.dandiset); return (d && d.contrasts) || null; };
const showLayers = (info) => { if (alignBar) alignBar.then((b) => b.refresh()); if (autoOn) autoOn.refresh(); void layerNamed().then(refreshTwo); if (!layerList && !(info && info.beside)) return; (layerList ||= import('./open-data.js').then((m) => m.installLayerList({ words: (n) => { const c = contrastsNow(); return c ? m.stackName(n, c) : ''; }, root: $('layerlist'), core: () => { const h = hook(); return h && h.ready ? h.core : null; }, adjust: (l) => { colors.choose(l); window.__modes.openDisplay(); }, problem: (l) => { const h = hook(); return (h && h.layerProblem && h.layerProblem(l)) || ''; }, go: (at) => { const h = hook(); if (h && h.ready) h.core.viewer.position.restoreState(h.core.dimensionNames().map((k, i) => at['zyx'.indexOf(k)] ?? h.core.position()[i])); }, hand: byHand }))).then((l) => { layersNow = l; const put = () => l.show(current && current.image === info ? info : null); put(); if (info && info.beside && !datasetsHere) readDatasets().then(put); }); };
let openData = null, dataNow = null;                                             // its promise, and the panel once it is there
const openers = { slab: (c) => openCard(openSample, c), image: (c) => openCard(openEntry, c) };   // "Open" and Explore's gallery (#703)
const dataPanel = () => (openData ||= import('./open-data.js').then((m) => (dataNow = m.installOpenData({ doc: document, show: (im) => showImage({ ...im, say: [unsaid(), im.say].filter(Boolean).join(' ') }, null, 'link', im.beside ? { views: Array.from({ length: Math.min(4, im.info.size[0]) }, (_, plane) => ({ plane })), active: 0 } : null), turn: () => { const n = opens; return () => n === opens; }, ask, log: (m, k) => banner.log(m, k), slabOf, project: (f) => window.__project.load(f), open: openers, loading: () => { const h = hook(); return !!current && (!h || !h.ready || h.core.viewer.display.isReady() === false); } }))).catch((e) => { openData = null; throw e; }));
const isLocal = (info) => !!info && info.files.some((f) => f.local);               // on the person's computer: its names go into a project file only, never into a link or a report
const imageAt = (info) => ({ sub: '', stain: '', sample: '', session: '', mode: 'image', imageId: info.id, name: info.title || info.name, ...(isLocal(info) ? { local: true } : {}) });
// An image that Explore's list asked for (openEntry), known by its files: the list stays as it is beside it.
let listed = null;                                                              // the entry on its way
/** the one dandiset that all files of an image are from, or null */
const datasetOf = (info) => { const d = new Set(filesIn(info).map((f) => (f.dandi && f.dandi.dandiset) || '')); return d.size === 1 ? [...d][0] || null : null; };
const filesOf = (info) => filesIn(info).map((f) => (f.dandi ? { asset: f.dandi.asset, path: f.dandi.path } : { asset: '', path: '' }));
const isListed = (info) => !!listed && listed.files.length === filesIn(info).length && filesOf(info).every((f, i) => f.asset === listed.files[i].asset || (!!f.path && f.path === listed.files[i].path));
/** the place on screen, for another image of the same sample with the same voxels (an MRI, and slabs laid into it): plane, position and zoom; else null */
const twoOf = (a, b) => { const path = (im) => { const f = im.size[0] === 1 ? filesIn(im) : []; return f.length === 1 && f[0].dandi && f[0].dandi.path; }, [p, q] = [path(a), path(b)]; for (const { list } of refFiles.values()) { const l = list && p && q && p !== q && imagesOf(list, p), other = l && l.all.find((x) => q.endsWith(`/${x.image}`)); if (other) return { own: l.own, other }; } return null; };
function placeFor(info) {
  const was = current && current.image, h = hook(); if (!was || !h || !h.ready) return null; const pair = twoOf(was, info); if (!pair && (String(was.size) !== String(info.size) || !was.voxel.every((v, i) => v && info.voxel[i] && Math.abs(v / info.voxel[i] - 1) < 1e-4))) return null;
  const s = h.core.state(), names = Object.keys(s.dimensions || {}), at = ['x', 'y', 'z'].map((n) => s.position && s.position[names.indexOf(n)]);   // by name: the viewer may keep its axes in another order
  if (!at.every(Number.isFinite)) return null; if (pair) { at.splice(0, 3, ...sameTissue(pair.own, pair.other, was, info, at)); if (s.crossSectionScale > 0) s.crossSectionScale *= was.voxel[2] / info.voxel[2]; }   // two images of one section: the same tissue at the same size
  return { position: at, ...Object.fromEntries(['crossSectionBackgroundColor', 'projectionBackgroundColor'].map((k) => [k, s[k] || '#000000'])), ...Object.fromEntries(['crossSectionScale', 'crossSectionOrientation', 'showAxisLines', 'layout'].filter((k) => s[k] !== undefined && (k !== 'layout' || typeof s[k] === 'string')).map((k) => [k, s[k]])) };
}
/** show an opened image ({ info, files, windows }) in a new frame; ng, arrangement: the view of a link or project file, and its images side by side. Null when the person stays. */
function showImage(im, ng = null, what = 'link', arrangement = null) {
  const own = isListed(im.info) ? listed : null; if (own && own.arrive) im = own.arrive(im); const at = imageAt(im.info), { info } = im;
  return leave(at, () => {
    if (own) { listed = null; if (own.opening) own.opening(); }
    if (!swOk) throw new Error('this browser runs no service worker here, which images from other dandisets need');
    const place = own && own.same && !ng ? placeFor(info) : null;
    clearView(''); if (!ng) plainView = opens; heldRoles = rolesIn(readViewSet(arrangement)); imageEven(); const pick = pickers(), bt = banner.start('open', `Opening ${nameOf(at)}`), box = $('ng').getBoundingClientRect(), levels = withVoxel(imageLevels(info), info.voxel);
    window.__openImages.set(info.id, { info, files: im.local || im.files.map(({ name, size, url }) => ({ name, size, url })) });
    const state = fileNgState(info, zarrSourceUrl('vol', fileVolumeAddress(info.id, info.voxel), new URL('.', location.href).href), { width: box.width - 330, height: box.height }, im.windows.length ? im.windows : null);
    Object.assign(state, place || (ng ? {} : colors.ground()));
    const say = [own && own.say, im.say];
    let asIs = true;                                                             // the image opens with the brightness of its data; a link or file that shows it keeps its own
    if (im.dress && !ng) { const looks = () => JSON.stringify(state.layers.map((l) => l.shaderControls)), was = looks(); im.dress(state); if (looks() !== was) dressed = opens; }
    if (own && own.dress && !ng && own.dress(state, info)) asIs = false;
    if (ng) { const o = ownImage(ng, state); asIs = !(o.state.layers || []).some((l) => l.type === 'image' && l.shaderControls && Object.keys(l.shaderControls).length); say.push(o.say); Object.assign(state, admitView(o.state, what, { ids: [info.id], levels }, [info.id], state)); if (im.places) say.push(im.places(state)); }   // the image on screen is the named one
    const note = say.filter(Boolean).join(' '); if (note) { banner.log(note, 'error'); $('imagenote').firstChild.textContent = note; $('imagenote').hidden = false; }
    const f = document.createElement('iframe'); f.id = 'ng'; f.title = 'Neuroglancer'; f.allow = 'fullscreen';
    openFrame(f, `ng/index.html?embedded=1&image=${info.id}${asIs ? `&window=${!info.zarr ? 'given' : im.dress && state.layers[0].shaderControls?.value ? 'beside' : 'auto'}` : ''}`, JSON.stringify(state)); $('ng').replaceWith(f);
    current = { arrangement, at, chosen: !!(own && own.choice), ...((ng || place) && state.layout ? { layout: state.layout } : {}), pickers: pick, skip: [], ids: [info.id], sp: levels[0].sp, off: [0, 0, 0], dropped: [], lacks: [], members: [], shape: info.size, image: info, channels: [{ stain: info.name, layer: state.layers[0].name }] }; seen = current; polled = 0; wasBusy = false; refreshSets();
    $('openwait').textContent = 'Loading the image…'; $('openwait').hidden = false; document.body.classList.add('hw-image'); document.body.classList.toggle('hw-local', isLocal(info)); document.body.classList.toggle('hw-stack', isStack(info));
    if (!own && window.__modes) window.__modes.follow(datasetOf(info), { keep: !!(ng && what === 'link' && ui.explore && ui.explore.filter) });   // Explore's list is that of this image from now on
    fillModels(); annotateGeneric(true); showPlanes(); if (window.__modes) window.__modes.updatePlane(); showLayers(info); updateInfo();   // the bar for the planes is there before the image
    banner.finish(bt, true, `${info.format}, ${info.size[2]} x ${info.size[1]} pixels${info.size[0] > 1 ? `, ${info.size[0]} planes` : ''}, ${info.voxel[2] === null ? 'pixel size not known' : `${+info.voxel[2].toPrecision(4)} µm per pixel`}`);
    return current;
  });
}
/** a link to a dataset, and no image chosen from it: Explore's list is that of the dataset; `keep`: it is already, with its filters */
function noImage(dataset, keep = false) {
  clearView('No image is open. Choose one in Explore, or press Open.', 'No image'); document.body.dataset.hwStart = '1'; if (window.__modes) window.__modes.follow(dataset, { list: true, keep });
}
/** the list of one other dataset, with the image of its card on the front page beside it, else the first of the list; nothing of 000108 is read; `note` is said over it, and not over what the person opens meanwhile */
async function openList({ dataset, all }, note) {
  const n = clearView('Opening an image of the list…', 'No image'), rows = all ? await fetch('collections/index.json').then((r) => r.json()).then((j) => j.datasets, () => []) : [];
  if (n !== opens) return; const card = (rows || []).find((d) => d.id === dataset), view = card && card.front && card.front.view;
  if (view && view.ui && view.ui.image) { const mine = listed = { files: [...view.ui.image.files, ...view.ui.image.beside || []] }; const at = opens; let ok; try { ok = await openSpec(view.ui.image, view.ng, 'link', null, note); } finally { if (listed === mine) listed = null; } if (ok || opens !== at + 1) return; }   // it cannot be opened, and nothing else was opened meanwhile: the first of the list
  if (!await window.__modes.openFirst(note) && !current) { noImage(dataset, true); sayOver(note); }
}
/** an image as a link or project file names it (packages/app/src/image-spec.ts) */
async function openSpec(spec, ng, what, arrangement = null, note = '') {      // note: what the page says about the link or file (nameNote)
  const n = clearView('Opening the image…', 'Opening the image…'); imageEven();
  if (!subjects.length && ng && /virtual\/(?:[0-9a-f]{32}\/)?slab\//.test(JSON.stringify(ng))) await needStrips().catch((e) => banner.log(e.message, 'error'));
  try { const p = await dataPanel(), im = await p.fromSpec(spec, what, ng); if (!im) throw new Error('its folder was not chosen. Load the project again to choose it'); if (ng && im.info.id !== spec.id) ng = JSON.parse(JSON.stringify(ng).replaceAll(spec.id, im.info.id));   // a view from before the ids were lasting
    return n === opens ? await showImage({ ...im, say: [note, im.say].filter(Boolean).join(' ') }, ng ? rebase(ng) : null, what, arrangement) : null; } catch (e) {
    if (n !== opens) return null; banner.log(`the image could not be opened: ${e.message}`, 'error');
    $('openwait').hidden = true; $('openfail').textContent = `The image cannot be shown: ${e.message}. ${note}`.trim(); $('openfail').hidden = false; return null;
  }
}
// ---- images of a stack side by side (issue #280): packages/app/src/compare. The views live in the Neuroglancer page, their controls in this bar
const isStack = (info) => info.shape === 'sections' && info.size[0] > 1;
const comparing = () => { const h = hook(), v = h && h.ready && h.views; return v && v.on ? v : null; };
let compareBar = null;
/** a stack is on screen and its viewer is ready: the views start, as the link or project file had them, or as the mode asks */
async function startViews(h) {
  const c = current; if (!c || !c.image || !isStack(c.image) || !h.views) return;
  compareBar ||= import('./open-data.js').then((m) => m.installCompareBar({ bar: $('planebar'), views: () => comparing() }));
  const bar = await compareBar; await undrawn(h); if (current !== c) return;
  h.views.onChange(() => { planeKey = ''; showPlanes(); bar.refresh(); }, () => { c.aligned = true; });
  for (const t of ['keydown', 'keyup']) $('ng').contentWindow.addEventListener(t, bar.onKey, true);
  h.views.start(c.image, c.arrangement); modeViews(); bar.refresh();
}
/** the views stay as they are when the mode changes, so that one can draw in each */
function modeViews(mode = window.__modes && window.__modes.mode) { syncSets(mode); const v = comparing(); if (v) v.chrome(); }
// ---- view sets of a slab (issue #306): which stains stand in which view. The description and the control are view-sets.js, the views live in the
// Neuroglancer page. The set stays when one goes to the next slab, and between Explore and Annotate; the other modes put it aside.
let viewSet = null;                                                              // what the person picked; null: one view, as set in Channels
let viewLooks;                                                                   // how the MRI, the photo and other slabs are shown (#547): kept when another set is picked, over "Channels", and to the next slab
const withLooks = (set) => { if (!set) return set; const { looks: _, ...s } = set; return viewLooks ? { ...s, looks: viewLooks } : s; };
let answerEnds = 0;
/** Someone draws a shape or drags one. The views then neither open, close nor start again: the image would move under the outline, and it would go on at other places (#417) */
const draws = (h) => hook() === h && !!(h && h.trace && h.trace.hold('')), DRAWN_FIRST = 'A shape is being drawn. Finish it first.';
/** f(), as soon as nobody draws */
function onceDrawn(h, f) { if (draws(h)) setTimeout(onceDrawn, 100, h, f); else f(); }
const undrawn = (h) => new Promise((r) => onceDrawn(h, r));
/** the views start again: the pictures in them have changed. Views that are only opening have made theirs already, and make them anew */
function startAgain(h) { const c = current; if (c && c.setting) c.anew = true; else onceDrawn(h, () => { if (hook() !== h) return; if (setsOn()) h.sets.stop(); syncSets(); }); }
const SET_MODES = ['explore', 'annotate'], modeNow = () => window.__modes && window.__modes.mode, setsOn = () => { const h = hook(); return !!(h && h.ready && h.sets && h.sets.on); };
const isSlab = (c) => !!c && !c.image && c.at.mode === 'slab', hasSets = (c) => isSlab(c) || !!c && (c.image ? !isStack(c.image) && !c.image.beside : c.at.mode === 'strip'), IMAGE = 'Image';   // one image or one strip alone: its results and labels side by side. Not a stack: nothing makes results for one yet
/** what was drawn and what models found on the image on screen */
function foundOn(h) { const l = h && h.ready ? h.core.layers() : []; return { labels: l.some((q) => q.name.startsWith('trace: ')), results: l.filter(isResultLayer).map((q) => resultOver(q.name).slice(7)) }; }
const has_ = (c) => (isSlab(c) ? { stains: stainsOf(c), first: c.at.stain, ...besideOf(c).has, near: ['next', 'before'], ...foundOn(hook()) } : hasSets(c) ? { stains: [ownOf(c)], first: ownOf(c), ...imagesHas(c), ...(c.image ? besideOf(c).has : {}), ...foundOn(hook()) } : null);
/** Results is on, and a result or the first label came or went: its views are made again, once nobody draws. Views that the person changed stay. What came and stands in no view is named, and so are labels that Explore does not show. */
let foundThen = null;
function fitResults(h) {
  if (!setsOn() || !viewSet || !hasSets(current)) { foundThen = null; return; } const { set } = h.sets.info(), has = has_(current), next = resultsAgain(set, has, has.first);
  if (next) h.sets.refit(next);
  const quick = modeNow() === 'annotate', was = foundThen, names = [...(has.labels ? ['labels'] : []), ...has.results.map((n) => `result:${n}`)]; foundThen = { names, quick }; if (!was) return;
  const unseen = names.filter((n) => (!was.names.includes(n) || n === 'labels' && was.quick) && !(n === 'labels' && quick) && !(next || set).views.some((v) => !v.over || v.over.includes(n))).map((n) => (n === 'labels' ? 'the labels' : n.slice(7)));   // Annotate draws labels in every view
  if (unseen.length) setBar.say(`No view shows ${unseen.join(' and ')}. Choose ${unseen.length > 1 || unseen[0] === 'the labels' ? 'them' : 'it'} in the menu of a view.`);
}
/** the stains of the slab's acquisition; after a set has started, those that can be shown */
const stainsOf = (c) => c.stains || PRIMARY.concat(assets.map((a) => a.stain)).filter((st, i, l) => l.indexOf(st) === i && assets.some((a) => a.stain === st && a.sub === c.at.sub && a.sample === c.at.sample && a.session === c.at.session && !c.skip.includes(a.zarr)));
const MAP_WIDE = 340, mapWish = {}; let mapHere = null; let slabHas = null, layersKey = '';                                                               // the row stays where it is while the next slab opens: the image must not move under the mouse
const setBar = installSetBar({ bar: $('setbar'), has: () => { if (current) slabHas = has_(current); const m = modeNow(); return !m || SET_MODES.includes(m) ? slabHas : null; }, views: () => { const h = hook(); return (h && h.ready && h.sets) || null; }, wide: () => modeNow() !== 'annotate', map: { on: () => (mapHere ? document.body.classList.contains('hw-map') : null), press: (on) => pressMap(on), opens: () => !!mapOf(current, true) }, shown: () => { const h = hook(); return h && h.ready ? h.core.layers().filter((l) => l.type === 'image' && l.visible !== false).map((l) => channels.stainOf(l)) : []; },
  pick(set) { const h = hook(); if (draws(h)) return setBar.say(DRAWN_FIRST); setBar.say(''); viewSet = withLooks(set && h && h.sets && h.sets.on && h.sets.colored() ? inColors(set) : set); forgetPhotos(PHOTO_LATE); if (h && h.sets && h.sets.on) h.sets.stop(); syncSets(); },
  near: (role) => void showBeside(role) });
function refreshSets() { if (current && current.image) current.called = calledNow(current); showMap(); setBar.refresh(); if (isSlab(current)) void layerNamed().then(refreshTwo); document.body.classList.toggle('hw-sets', !$('setbar').hidden); document.body.classList.toggle('hw-views', setsOn()); if (window.__modes) { window.__modes.scaleBar(); window.__modes.stainButtons(); window.__modes.updatePlane(); } }
// The MRI of the same brain and the photo of the section in the space of a slab: slab-places.json and photo-places.json say where they lie, and are read once, when a slab of
// that brain is on screen. The photo itself is read when a view shows it.
let places = null, photoPlaces = null, placesAsked = null, placesFailed = {};
const placesFile = (key, name, what) => fetch(name, { signal: AbortSignal.timeout(20000) }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))).then((d) => { delete placesFailed[key]; return d; }, (e) => { placesAsked = null; placesFailed[key] = `The page could not read where the ${what} lies. Reload it to try again.`; banner.log(`the place of the ${what} is not available: ${e.message}`, 'error'); return null; });
const readPlaces = () => (placesAsked ||= Promise.all([places || placesFile('mri', 'slab-places.json', 'MRI'), photoPlaces || placesFile('photo', 'photo-places.json', 'photo')]).then(([m, p]) => { places = m; photoPlaces = p; }));
const photos = new Map(), photosWait = new Map(), PHOTO_LATE = 15000, PHOTOS = 3;   // by asset: what opens it; those that have not come: when something of them came last (ms), how much is there, and what stops them. So many are kept
/** gives up the photos of which nothing has come for this long: with the slab, and the late ones when a person chooses the views again, which asks again */
const forgetPhotos = (ms = 0) => { for (const [asset, w] of photosWait) if (Date.now() - w.at >= ms) { photos.delete(asset); photosWait.delete(asset); w.stop.abort(); } };
/** the photo of a section, read once and whole: the viewer gets the file from here */
function photoFile(asset) {
  let p = photos.get(asset);
  if (!p) {
    const w = { at: Date.now(), part: 0, stop: new AbortController() }, over = () => { if (photosWait.get(asset) === w) photosWait.delete(asset); };
    p = dataPanel().then((d) => d.readAsset({ asset, dandiset: '000108', version: 'draft' }, { stop: w.stop.signal, part: (part) => { w.at = Date.now(); w.part = part; } })).then(({ info, file }) => { w.stop.signal.throwIfAborted(); window.__openImages.set(info.id, { info, files: [file], quick: true }); return info; });   // quick: one only looks at it
    photosWait.set(asset, w); p.then(over, (e) => { over(); if (photos.get(asset) === p && !(e.name === 'ReadError' && !e.passing)) photos.delete(asset); });   // a file that can never be shown is not asked for again
  }
  photos.delete(asset); photos.set(asset, p);                                    // the one used last stands last
  for (const [k, old] of [...photos].slice(0, -PHOTOS)) if (!photosWait.has(k)) { photos.delete(k); old.then(({ id }) => { if (window.__openImages.get(id)?.quick) window.__openImages.delete(id); }, () => {}); }
  return p;
}
const openPhoto = (asset) => photoFile(asset).then((info) => ({ id: info.id, url: hook().volumes.imageUrl(info), size: info.size, rgb: !!info.rgb }));
/** whether the places of the MRI and the photos hold slabs of this subject */
const hasPlaces = (c) => c.at.sub === 'MITU01';
/** asks for the photo that the views of a slab will show, before the many parts of the slab take all connections (#411) */
function photoAhead(c) {
  const mode = modeNow(); if (!isSlab(c) || !hasPlaces(c) || !viewSet || (mode && !SET_MODES.includes(mode)) || !(viewSet.set === 'mri' && !viewSet.changed || viewSet.views.some((v) => v.show.includes('photo')))) return;
  readPlaces().then(() => { const b = current === c && besideOf(c).list.find((x) => x.asset); if (b && !b.ask) photoFile(b.asset).catch(() => {}); });   // the view says what is wrong with it
}
// The same for an opened image whose dataset has a reference (`features.reference`, datasets/): a section and a template of the brain. The list of the places, one matrix for
// each image as for the slabs, is read when a person first opens this view.
let datasetsHere = null, datasetsAsked = null, seenRef = null, pieceMap = null, mapLoads = null; const refFiles = new Map(), refAsked = new Map();
const readDatasets = () => (datasetsAsked ||= fetch('collections/index.json', { signal: AbortSignal.timeout(20000) }).then((r) => r.json()).then((j) => { datasetsHere = j.datasets; }, () => { datasetsAsked = null; }));
const rolesIn = (set) => (set ? set.views.flatMap((v) => v.show) : []);
const wantsMri = (set) => !!set && (set.set === 'mri' || set.views.some((v) => v.show.includes('mri')));
function refOf(c) {
  const im = c && c.image, f = im && !isStack(im) && !im.beside && im.size[0] === 1 ? filesIn(im) : [], at = f.length === 1 && f[0].dandi; if (!at) return null;
  const d = datasetsHere && datasetsHere.find((q) => q.id === at.dandiset), r = d && d.features && d.features.reference; return r && at.path.startsWith(r.images) ? { ...r, at, entries: d.entries, ...refFiles.get(r.places.file) } : null;
}
/** why the image of a reference is not the one that the places were made for: a file of a draft in the archive can be replaced. '' when it is */
async function otherFile({ url, bytes, called }) {
  if (!bytes) return ''; const r = await fetch(url.slice(url.indexOf('https:')), { method: 'HEAD', signal: AbortSignal.timeout(20000) }).catch(() => null), n = r && r.headers.get('content-length');
  return r && (r.status === 404 || r.status === 403) ? `The ${called} is no longer in the archive at the address that the places were made for.` : n && +n !== bytes ? `The archive has another file for the ${called} than the one that the places were made for.` : '';
}
/** reads the places for the image on screen; what went wrong is said in place of the picture */
async function readRef(c, checks = false) {
  await readDatasets(); const r = refOf(c); if (!r) return; const { file } = r.places; await readPlacesOf(r); const has = refFiles.get(file); if (!checks || !has || !has.list || has.checked) return;
  const no = await (has.checks ||= otherFile(has.list.mri)); has.checked = true; if (no) has.failed = no;   // its size, only when a view is about to show it
}
/** the list of places of a reference, read once */
async function readPlacesOf(r) {
  const { file } = r.places;
  if (!refAsked.has(file)) refAsked.set(file, fetch(file, { signal: AbortSignal.timeout(20000) }).then((q) => (q.ok ? q.json() : Promise.reject(new Error(String(q.status))))).then((list) => { refFiles.set(file, { list }); }, (e) => { refAsked.delete(file); refFiles.set(file, { failed: `The page could not read where the ${r.name.toLowerCase()} lies. Reload the page to try again.` }); banner.log(`the places in the ${r.name.toLowerCase()} are not available: ${e.message}`, 'error'); }));
  await refAsked.get(file); return (refFiles.get(file) || {}).list || null;
}
/** the image on screen as the list of places has it, and as a slab is described (slab-mri.ts) */
const pieceNow = (c, r) => { const p = pieceOf(r.list, r.at.path); return p && { ...p, session: '', sp: c.sp, off: [0, 0, 0], flat: true }; };
function referenceBeside(c) {
  const r = refOf(c); if (!r) return { list: [], has: {} }; const has = { reference: r.name, piece: r.piece }; if (!r.list && !r.failed) return { list: [], has: { ...has, others: ['mri'] } };
  const at = r.list && !r.failed && pieceNow(c, r), b = r.failed ? { no: r.failed } : at && mriFor(r.list, at) || { no: `This image is not in the list of places in the ${r.name.toLowerCase()}.` };
  if (b.layer && !(refFiles.get(r.places.file) || {}).checked) { const { layer } = b; delete b.layer; b.load = async () => { await readRef(c, true); const { failed } = refFiles.get(r.places.file); if (failed) throw new Error(failed.replace(/\.$/, '')); return layer; }; }
  const more = imagesBeside(c, r), others = more.map((q) => q.role); const its = imagesNow(c), choices = !its ? undefined : [...(b.no ? [] : [{ role: 'mri', name: `${r.name} (MRI)`, tip: 'not of this brain' }]), ...its.all.map((q) => ({ role: q === its.own ? `stain:${q.name}` : `image:${q.name}`, name: q.name, tip: meaningOf(r, q.name) })), ...more.filter((q) => !its.all.some((i) => `image:${i.name}` === q.role)).map((q) => ({ role: q.role, name: q.name, tip: `the ${r.piece} beside this one` }))];
  return b.no ? { list: more, has: { ...has, others, choices, missing: { mri: b.no } } } : { list: [...more, b], has: { ...has, others: ['mri', ...others], choices } };
}
/** the images of the section on screen, as the stains of a slab: which there are, the name of the open one, and the others, laid on it by the matrices of the files */
const imagesNow = (c) => { const r = c && c.image && refOf(c); return r && r.list ? imagesOf(r.list, r.at.path) : null; }, ownOf = (c) => { const l = imagesNow(c); return l ? l.own.name : IMAGE; };
const meaningOf = (r, name) => { const d = datasetsHere.find((q) => q.id === r.at.dandiset), m = d && (d.contrasts || []).find((q) => q.id === name.split('-')[0]); return (m && m.meaning) || ''; };
const imagesHas = (c) => { const l = imagesNow(c), r = l && refOf(c); return l ? { images: l.all.map((q) => q.name), tips: Object.fromEntries(l.all.map((q) => [q.name, meaningOf(r, q.name)])) } : {}; };
function imagesBeside(c, r) {
  const l = imagesNow(c); if (!l) return []; const open = (q) => async () => (await dataPanel()).describeAsset(await assetOf(r, q.image)), near = neighborOf(r.list, l.sample);
  return [...l.all.filter((q) => q !== l.own).map((q) => imageBeside(l.own, q, c.image, meaningOf(r, q.name), open(q))), ...(near ? [neighborBeside(l.own, near, c.image, r.piece, open(near.image))] : [])];
}
/** an image of the dataset by the name of its file */
async function assetOf(r, image) {
  const d = await fetch(`collections/${r.entries}`).then((q) => (q.ok ? q.json() : Promise.reject(new Error('the list of images did not come')))), e = d.entries.find((q) => q.path.endsWith(`/${image}`)); if (!e) throw new Error('it is not in the list of images');
  return { dandiset: r.at.dandiset, version: r.at.version, path: e.path, ...e.open.assets[0], facts: e.facts };
}
/** the map of all pieces for the one on screen, slab or section alike: the list of places, its name in it, and how another one is opened; null: there is no map now. `could`: also before the reference is shown */
function mapOf(c, could = false) {
  if (!c || !could && !wantsMri(viewSet) || !SET_MODES.includes(modeNow())) return null;
  if (isSlab(c)) return hasPlaces(c) && places && places.map ? { file: 'slab-places.json', places, key: `${c.at.sample} ${c.at.session}`, at: (n = c) => ({ sample: n.at.sample, session: n.at.session, stain: n.at.stain, sp: n.sp, off: n.off, corrected: !!n.joins && !filesPlaces() }), open: (key, stains) => openSlabOf(c, key, stains) } : null;
  const r = refOf(c); return r && r.list && r.list.map ? { file: r.places.file, places: r.list, key: (pieceNow(c, r) || { sample: '' }).sample, at: (n = c) => pieceNow(n, r), open: (key, stains) => openSection(r, key, stains) } : null;
}
// It opens by itself in Explore where the views keep 860 px beside it, enough for two in a row; the button "Map" of the row opens and closes it. What a person chose stays, for each mode
const mapOpens = () => { const m = modeNow(), wide = innerWidth > 1000; return mapWish[m] ?? (m === 'explore' && wide && document.querySelector('main').clientWidth + (document.body.classList.contains('hw-map') ? MAP_WIDE : 0) - MAP_WIDE > 860); };
function showMap() {
  const c = current; if (!c && viewSet) return; const m = mapHere = mapOf(c), on = !!m && mapOpens(); document.body.classList.toggle('hw-map', on); document.body.classList.toggle('hw-ref', !!c && !!c.image && (wantsMri(viewSet) && !!refOf(c) || !!viewSet && !!imagesNow(c)));
  if (!on) { if (pieceMap) pieceMap.map.hide(); return; }
  mapLoads ||= import('./piece-map.js').catch((e) => { mapLoads = null; banner.log(`the map is not available: ${e.message}`, 'error'); });
  mapLoads.then((lib) => { if (!lib || current !== c || !document.body.classList.contains('hw-map')) return;
    if (!pieceMap || pieceMap.file !== m.file) { if (pieceMap) pieceMap.map.remove(); pieceMap = { file: m.file, map: lib.installPieceMap({ root: document.querySelector('main'), places: m.places, file: (n) => new URL(n, location.href).href, open: (key, at) => openPiece(lib, key, at), close: () => pressMap(false) }) }; }
    pieceMap.map.show(m.key); });
}
function pressMap(on = !document.body.classList.contains('hw-map')) { mapWish[modeNow()] = on; refreshSets(); }
addEventListener('resize', () => { if (mapHere) refreshSets(); });
/** opens another piece of the map: the same kind of image as on screen if it has one; `at`: at this point of the reference */
async function openPiece(lib, key, at) {
  const m = mapOf(current); if (!m) return; const its = m.at(); let c = current;
  if (m.key !== key) { const all = m.places.slabs[key].stains, ok = (st) => all[st] && all[st].slab_from_mri_um; await m.open(key, [...(its && ok(its.stain) ? [its.stain] : []), ...Object.keys(all).filter(ok)]); c = current; }
  const n = at && c && mapOf(c), to = n && n.key === key && n.at(c) && lib.inSlab(n.places, n.at(c), at); if (!to) return;
  const core = () => { const h = current === c && hook(); return h && h.ready && h.core || null; }, now = await lib.until(core); if (now) await lib.goTo(now, core, to);
}
async function openSection(r, key, stains) {
  const { facts, ...asset } = await assetOf(r, r.list.slabs[key].stains[stains[0]].image); await openEntry({ assets: [asset], facts: [facts] });
}
async function openSlabOf(c, key, stains) { const [sample, session] = key.split(' '); await openSample({ sub: c.at.sub, sample, session, stain: stains[0] }); }
/** the section on screen in the words of the slabs, in the bar at the top: whose brain, how it was stained or taken, and which one */
const calledNow = (c) => { const r = refOf(c), p = r && c.image.planes && c.image.planes[0]; return p && p.section ? [(/(?:^|\/)sub-([^/_]+)/.exec(r.at.path) || [])[1], p.contrast, `${r.piece} ${p.section}`].filter(Boolean).join(' · ') : ''; };
/** the pictures that can stand beside the stains of a slab: { list, has } (has: for the view sets) */
function besideOf(c) {
  if (c.image) return referenceBeside(c);
  if (!hasPlaces(c)) return { list: [], has: {} };
  const at = { sample: c.at.sample, session: c.at.session, stain: c.at.stain, sp: c.sp, off: c.off, corrected: !!c.joins && !filesPlaces() };   // docs/models/STRIPS.md
  const all = {
    mri: placesFailed.mri ? { no: placesFailed.mri } : places && (mriFor(places, at) || { no: 'The place of this slab in the MRI is not known.' }),
    photo: placesFailed.photo ? { no: placesFailed.photo } : photoPlaces && photoFor(photoPlaces, at, c.shape[0], openPhoto, places) };
  if (all.photo && all.photo.asset) all.photo.part = () => photosWait.get(all.photo.asset)?.part;
  const list = Object.values(all).filter((b) => b && b.role);
  return { list, has: { others: list.map((b) => b.role), missing: Object.fromEntries(Object.entries(all).filter(([, b]) => b && b.no).map(([k, b]) => [k, b.no])) } };
}
/** another slab for a view: `next`, `before` or `slab:MITU01/91/YO`; { no } says why there is none */
async function nearSlab(role, c, h) {
  if (!window.__modes) return { no: 'The list of samples is not there.' };
  const s = await window.__modes.beside(role, c.at.stain); if (s.no) return s;
  const ids = assets.filter((a) => a.sub === s.sub && a.sample === s.sample && a.stain === s.stain && a.session === s.session && !s.skip.includes(a.zarr)).sort((a, b) => a.chunk - b.chunk).map((a) => a.zarr);
  if (!ids.length) return { no: `${s.sub} ${s.sample} has no strips in the list of the app.` };
  const z = new Slab(ids); await z.init(true); if (c.at.sub === 'MITU01') await readPlaces();
  const fits = !filesPlaces(), join = await joins.of(z).catch(() => null), L0 = (fits && join ? z.joined(join) : z).levels[0];   // as show() opens a slab
  const plane = (off, sp, at) => off[0] + (at - 0.5) * sp[0], [mine, its] = await Promise.all([c.opening(), openingPlane(z, fits ? join : null)]);   // um: both slabs on the plane they open on
  return slabBeside(places, { ...c.at, sp: c.sp, off: c.off, shape: c.shape, plane: plane(c.off, c.sp, mine), corrected: !!c.joins && fits }, { ...s, sp: L0.sp, off: L0.origin, shape: L0.shape.map((n, a) => n + (L0.start || [0, 0, 0])[a]), plane: plane(L0.origin, L0.sp, its), corrected: !!join && fits }, role, ngStateVirtual(z.listed, { sp: L0.sp }, { cx: 0, cy: 0, z: 0, p: 1 }, slabValues()).layers[0], h.volumes.slabUrl(z.listed, slabValues()));
}
/** the other slabs that the views of a set show: { list, has } */
async function nearOf(set, c, h) {
  const list = [], missing = {}, get = async (role) => { try { const b = await nearSlab(role, c, h); if (b.no) missing[role] = b.no; else list.push(b); return !b.no; } catch (e) { missing[role] = `The other sample cannot be shown: ${e.message}.`; return false; } };
  if (set.set === 'samples' && !set.changed) await get('next') || await get('before');
  else for (const role of new Set(set.views.flatMap((v) => v.show).filter(isNear))) await get(role);
  return { list, has: { near: list.map((b) => b.role), missing } };
}
/** one more view with another slab (the menu of the views, and the details in Explore's list) */
async function showBeside(role) {
  const c = current, h = hook(); if (!isSlab(c) || !h || !h.ready || !h.sets) return setBar.say('Open a sample first.'); if (draws(h)) return setBar.say(DRAWN_FIRST);
  if (role === `slab:${c.at.sub}/${c.at.sample}/${c.at.stain}`) return setBar.say('This sample is on screen already.');
  if (!h.sets.on) { viewSet = withLooks({ set: 'samples', views: [{ show: [`stain:${c.at.stain}`] }, { show: [role] }], active: 0, ...(role === 'next' ? {} : { changed: true }) }); return syncSets(); }
  setBar.say('Opening the other sample…'); const b = await nearSlab(role, c, h).catch((e) => ({ no: `The other sample cannot be shown: ${e.message}.` })); await undrawn(h); if (current !== c || !h.sets.on) return;
  setBar.say(b.no || (h.sets.info().set.views.length > 3 ? 'Four views at most.' : '')); if (!b.no) { h.sets.bring(b); h.sets.add([role]); }
}
// the stack of all slabs over the MRI, or of all sections in a template, and one of them: which one is at a point, and there and back (#267, packages/app/src/compare/stack-chip.ts)
/** a dataset with `features.slabs` is such a stack: its card is the view to go back to. Its pieces are slabs, or the images of the dataset with a reference that it belongs to */
const stacksHere = () => (datasetsHere || (readDatasets(), [])).filter((d) => d.features && d.features.slabs && d.features.slabs.file).map((d) => {
  const base = datasetsHere.find((q) => q !== d && q.features && q.features.reference && d.id.startsWith(`${q.id}-`)), r = base && { ...base.features.reference, at: { dandiset: base.id, version: 'draft', path: '' }, entries: base.entries };
  return { file: d.features.slabs.file, dataset: base ? base.id : '', places: r ? () => readPlacesOf(r) : () => readPlaces().then(() => places), show: (at) => openStack(d, at),
    open: r ? async (o) => { const list = await readPlacesOf(r); if (!list) return false; return withReference(async () => { await openSection({ ...r, list }, o.sample, [o.stain]); const now = current; return !!(now && now.image && (pieceOf(list, ((filesIn(now.image)[0] || {}).dandi || {}).path || '') || {}).sample === o.sample); }); } : (o) => withReference(async () => !!await openSample(o)) };
});
/** what is opened from the stack stands beside its MRI or template, also when the person looked at something else before; when it does not open, the views stay as they were */
async function withReference(f) { const was = viewSet; if (!wantsMri(viewSet)) viewSet = withLooks(readViewSet({ v: 2, set: 'mri', views: [{ show: ['stains'] }] })); let ok = false; try { ok = await f(); } finally { if (!ok) viewSet = was; } return ok; }
async function openStack(d, at) {
  const v = d.front && d.front.view; if (!v) return; const m = v.ng.dimensions, p = at && at(['x', 'y', 'z'].map((k) => m[k][0] * 1e6));
  await openEntry({ assets: [...v.ui.image.files, ...v.ui.image.beside || []], facts: [], view: p ? { ...v, ng: { ...v.ng, position: p } } : v });
}
const stackChip = installStackChip({ root: document.querySelector('main'), core: () => { const h = hook(); return h && h.ready && h.core || null; }, stacks: stacksHere, opens: () => modeNow() === 'explore' && !laying(),
  now() { const c = current; if (!c) return null; if (c.image) { const r = refOf(c), at = r && r.list && pieceNow(c, r), s = at && stacksHere().find((q) => q.dataset === r.at.dandiset); if (s) return { slab: { ...at, sub: (/(?:^|\/)sub-([^/_]+)/.exec(r.at.path) || [])[1] || '', stack: s.file } }; const v = c.image.voxel; return { image: { paths: filesIn(c.image).map((f) => (f.dandi ? f.dandi.path : '')), voxel: [v[2], v[1], v[0]], corrected: !filesPlaces() } }; }
    return isSlab(c) ? { slab: { ...c.at, stack: 'stack-slabs.json', sp: c.sp, off: c.off, corrected: !!c.joins && !filesPlaces() } } : {}; },
  failed: (why) => tell(`It could not be opened: ${why}.`, 'error') });
const withoutPlaces = (set) => set && { ...set, views: set.views.map(({ show, over, color }) => ({ show, ...(over ? { over } : {}), ...(color === undefined ? {} : { color }) })) };   // where views look by themselves is kept for this slab only
/** the gray values of the reference (MRI, template) are kept from image to image, but not for another reference: there they mean something else */
const graysOf = (file) => { if (seenRef !== null && seenRef !== file && viewLooks && viewLooks.mri) { const { mri: _, ...l } = viewLooks; viewLooks = l; if (viewSet) viewSet = withLooks(viewSet); } seenRef = file; };
/** the views of the slab on screen are as the person and the mode want them; another stain that a view needs is added as a hidden channel, as Explore does */
async function syncSets(mode = modeNow()) {
  const h = hook(), c = current; refreshSets(); if (c && c.image && !c.asksRef) { c.asksRef = true; readRef(c).then(() => { if (datasetsHere && current === c) refreshSets(); }); }
  if (isSlab(c) && c.at.sub === 'MITU01' && !(places && photoPlaces) && h && h.ready) readPlaces().then(() => { if (current === c && setsOn() && besideOf(c).list.length) hook().sets.offer(besideOf(c).list); refreshSets(); });
  if (seenRef === null && viewLooks && isSlab(c) && hasPlaces(c)) seenRef = 'slab-places.json';   // gray values from a link to a slab are those of its MRI, also when no view shows it
  if (!h || !h.ready || !h.sets || !mode || !hasSets(c)) return;
  if (!viewSet || !SET_MODES.includes(mode)) { if (h.sets.on) h.sets.stop(); return refreshSets(); }
  h.sets.chrome(mode !== 'annotate'); if (h.sets.on) return;
  if (c.setting) return; c.setting = true; photoAhead(c);
  try {
    if (c.at.sub === 'MITU01' && (viewSet.set === 'mri' || viewSet.views.some((v) => v.show.some((r) => r === 'mri' || r === 'photo')))) await readPlaces();   // the stains do not wait for them
    if (c.image) await readRef(c, wantsMri(viewSet));   // the names of its images are in the list
    if (c.image && wantsMri(viewSet)) { graysOf((refOf(c) || { places: { file: '' } }).places.file); refreshSets(); } else if (isSlab(c) && hasPlaces(c)) graysOf('slab-places.json');
    const found = () => h.core.layers().filter((l) => l.type === 'image').slice(0, isSlab(c) ? 16 : 1).map((l) => ({ stain: isSlab(c) ? channels.stainOf(l) : ownOf(c), layer: l.name })), have = new Set(found().map((s) => s.stain));
    const more = !isSlab(c) ? [] : await hiddenStains(stainsOf(c).filter((st) => !have.has(st)), c.at, c.sp, c.off, { cx: 0, cy: 0, z: 0, p: 1 }, c.skip, h);
    const near = isSlab(c) ? await nearOf(viewSet, c, h) : { list: [], has: {} };
    if (draws(h)) { setBar.say(DRAWN_FIRST); await undrawn(h); if (current === c) setBar.say(''); }
    if (current !== c || c.anew || !viewSet || !SET_MODES.includes(modeNow())) return;
    if (more.length) h.core.setLayers((cur) => { const i = cur.reduce((k, l, j) => (l.type === 'image' ? j + 1 : k), 0); cur.splice(i, 0, ...more.map((m) => m.layer)); return cur; });
    const all = found(); c.stains = isSlab(c) ? stainsOf(c).filter((st) => all.some((s) => s.stain === st)) : [ownOf(c)];
    c.channels.push(...more.filter((m) => !c.channels.some((q) => q.layer === m.layer.name)).map((m) => ({ stain: m.stain, layer: m.layer.name })));
    const b = isSlab(c) || c.image ? besideOf(c) : { list: [], has: {} };
    const images = imagesHas(c); if (c.chosen && images.images && viewSet.views.length === 1 && viewSet.views[0].show[0].startsWith('image:')) viewSet = { ...viewSet, views: [{ ...viewSet.views[0], show: [`stain:${ownOf(c)}`] }] }; c.chosen = false;   // chosen in the list by its name
    const fit = fitTo(c.image && refOf(c) ? onImages(viewSet, ownOf(c), images.images || []) : viewSet, { stains: c.stains, ...images, ...b.has, ...near.has, ...foundOn(h), missing: { ...b.has.missing, ...near.has.missing } }, isSlab(c) ? c.at.stain : ownOf(c)); if (!fit.set) return setBar.say(fit.note);
    // what this slab lacks comes back with the next one: the choice stays until the person changes what the views show
    const chosen = viewSet = withoutPlaces(viewSet), shows = (s) => JSON.stringify(s.views.map((v) => [v.show, v.color])), fitted = shows(fit.set); let starts = true;
    h.sets.onChange(() => { if (h.sets.on && !starts) { const now = withoutPlaces(h.sets.set()), { layout: _, ...same } = chosen; viewLooks = now.looks; viewSet = withLooks(shows(now) !== fitted ? now : shows(chosen) === fitted ? now : { ...same, ...(now.layout ? { layout: now.layout } : {}) }); } refreshSets(); });
    h.sets.start(c.stains.map((st) => ({ ...all.find((s) => s.stain === st), color: channels.colorFor(st) })), fit.set, { width: c.shape[2] * c.sp[2], height: c.shape[1] * c.sp[1] }, [...b.list, ...near.list]); starts = false; setBar.say(fit.note);
    h.sets.onAnswer((ms) => { document.body.classList.add('hw-answer'); clearTimeout(answerEnds); answerEnds = setTimeout(() => document.body.classList.remove('hw-answer'), ms); });   // "Draw in a view of a stain": the note about thick planes and the line about the tool would cover it
    h.sets.onMatch((stains) => { const l = all.filter((s) => stains.includes(s.stain)); if (l.length === 1) return channels.auto(l[0].layer);   // as "auto" in Channels, which one image follows
      for (const s of l) channels.rangeOf(s.layer, true).then((r) => { if (!r || current !== c) return; h.sets.setRanges({ [s.stain]: r }); if (channels.panel.looks.ranged().includes(s.layer)) channels.panel.set(s.layer, r); }, () => {}); });   // a range that the person set gives way
    for (const s of all) channels.rangeOf(s.layer).then((r) => { if (r && current === c) h.sets.setRanges({ [s.stain]: r }); }, () => {});   // each stain its own range where they are combined
  } catch (e) { banner.log('the views are not available: ' + e.message, 'error'); } finally { c.setting = false; refreshSets(); if (c.anew) { c.anew = false; if (current === c) syncSets(); } }
}
// the bar under an opened image: what its plane is (the section, the stain, the place) and its pixel size. The control for the planes is above the image
let planeKey = '';
/** the axis that the bar steps along: the one the view is square to; null for a view cut at an angle. Sections are always stepped by z. */
const barAxis = () => { const h = hook(), im = current && current.image; return im && im.shape === 'volume' && h && h.ready ? cutAxis(h.core.state()) : 'z'; };
async function showPlanes() {
  const im = current && current.image; $('planebar').hidden = !im; document.body.classList.toggle('hw-cut', !!im && im.shape === 'volume'); if (!im) return;
  const { planeText, planePath, pixelsAt } = await import('./open-data.js'), h = hook(), ax = barAxis(), n = ax ? im.size['zyx'.indexOf(ax)] : 1; if (!current || current.image !== im) return;
  const names = h && h.ready ? h.core.dimensionNames() : [], z = names.length ? Math.max(0, Math.min(n - 1, Math.floor(h.core.position()[names.indexOf(ax || 'z')] ?? 0))) : 0, px = (im.planes && im.planes[z] && im.planes[z].pixel) ?? im.voxel[2];
  // of images that are open together the finest one in the middle of the view is named, and beside it the first, whose size the button corrects
  const on = new Set(im.beside && names.length ? h.core.layers().filter((l) => l.visible !== false && l.opacity !== 0).map((l) => l.name) : []), px3 = im.beside && names.length ? pixelsAt(im, ['z', 'y', 'x'].map((k) => h.core.position()[names.indexOf(k)] ?? 0), (l) => on.has(l)) : null, fine = px3 && px3.finest && px3.finest.beside >= 0 ? px3.finest : null, size = (u) => `${+u.toPrecision(4)} µm per pixel`, cut = (n) => (n.length > 30 ? `${n.slice(0, 29)}…` : n);
  const key = [im.id, ax, z, px, px3 && px3.first.name, fine && fine.name, fine && fine.um].join('|'); if (key === planeKey && !$('planebar').hidden) return; planeKey = key; if (compareBar && !comparing()) void compareBar.then((b) => b.refresh());   // an image after a stack: the views of the stack are gone
  $('plane-text').textContent = ax === 'z' && n > 1 ? planeText(im, z).replace(/^Plane \d+ \(0–\d+\)(: )?/, '') : n > 1 || !ax ? '' : im.name; $('plane-text').hidden = !$('plane-text').textContent; $('plane-text').title = planePath(im, z) || (im.planes && im.planes[z] && im.planes[z].name) || im.name;
  $('plane-fine').hidden = !fine; $('plane-fine').textContent = fine ? `${cut(fine.name)}: ${size(fine.um)}${fine.file ? `, ${+fine.file.toPrecision(4)} by its file` : ''}` : ''; $('plane-fine').title = fine ? `The finest image in the middle of the view: ${fine.name}` : '';
  $('plane-size').textContent = `${px3 ? `${cut(px3.first.name)}: ` : ''}${px === null ? 'Pixel size not known: set it' : size(px)}`; $('plane-size').classList.toggle('missing', px === null);
}
const NONE_POLLS = 15;   // a view that shows no part of the image (its layer is off, or the view is beside it): not waited for
/** says for each plane that it is loading until its first part is on screen: reading a large file takes seconds, and the view is gray until then; and why it cannot be shown */
function awaitImage(h) {
  const c = current; if (!c.image) return; const s = h.imageState(), many = c.image.size[0] > 1, z = planeNow(); if (c.waitZ !== z) { c.waitZ = z; c.none = 0; } if (s !== 'none') c.none = 0; else if ((c.none = (c.none || 0) + 1) < NONE_POLLS) return; const done = s !== 'loading'; $('openwait').hidden = done;
  if (!done) { $('openwait').textContent = c.drawn && many ? `Loading plane ${z}…` : 'Loading the image…'; $('openfail').hidden = true; return; } c.drawn = true;
  if (s.error) $('openfail').textContent = `${many ? `Plane ${z}` : 'The image'} cannot be read: ${s.error}.`; $('openfail').hidden = !s.error;
}
const goPlane = (z) => { const h = hook(), im = current && current.image, ax = barAxis(); if (!ax) return; if (h && h.trace && h.trace.hold()) { planeKey = ''; return; } if (h && h.ready && im) { h.core.moveTo({ [ax]: Math.max(0, Math.min(im.size['zyx'.indexOf(ax)] - 1, z)) + 0.5 }); planeKey = ''; showPlanes(); } };
const planeNow = () => { const h = hook(), i = h && h.ready ? h.core.dimensionNames().indexOf('z') : -1; return i < 0 ? 0 : Math.floor(h.core.position()[i]); };
let wheelAt = 0;   // the wheel steps through sections too (Neuroglancer's own step needs the axis on screen); with Ctrl it zooms, as everywhere
const planeWheel = (e) => { const im = current && current.image; if (!im || im.shape === 'volume' || e.ctrlKey || e.metaKey || e.altKey || !e.deltaY || !(e.target.closest && e.target.closest('.neuroglancer-panel, .neuroglancer-rendered-data-panel'))) return; e.preventDefault(); e.stopPropagation(); if (im.size[0] < 2 || e.timeStamp - wheelAt < 60) return; wheelAt = e.timeStamp; goPlane(planeNow() + Math.sign(e.deltaY)); };
$('plane-size').onclick = async () => {
  const drawing = hook(); if (drawing && drawing.trace && drawing.trace.hold('image')) return;
  const was = current, p = await dataPanel(), said = was && was.image && await p.correct(was.image); if (!said || current !== was) return;
  const { describe, rescaled } = await import('./open-data.js'), old = was.image, info = rescaled(old, describe(old, said)), h = hook(); if (!h || !h.ready) return;
  if (JSON.stringify(old.planes) !== JSON.stringify(info.planes) && !p.take(old, info)) was.corrected = true;   // the list it was opened from takes the sections; without it they are on the image only
  const together = was.image.planes && was.image.planes.some((p) => p.align); if (together && !(info.planes || []).some((p) => p.align)) { const t = 'Every image has another pixel size now. The alignment was made for the sizes before, so it is removed. Align the images again.'; $('imagenote').firstChild.textContent = t; $('imagenote').hidden = false; banner.log(t, 'error'); }
  window.__openImages.get(info.id).info = info; was.image = info; showLayers(info); was.sp = info.voxel.map((v) => v ?? 1);
  try { await h.setImage(info); document.body.classList.toggle('hw-stack', isStack(info)); if (isStack(info) && !h.views.on) await startViews(h); else if (!isStack(info) && compareBar) (await compareBar).refresh(); planeKey = ''; showPlanes(); updateInfo(); banner.log(`${info.name}: ${info.voxel[2] === null ? 'shown in pixels' : `${+info.voxel[2].toPrecision(4)} µm per pixel`}; the shapes stay where they are in the image, their sizes in µm follow`); } catch (e) { banner.log('the new pixel size could not be applied: ' + e.message, 'error'); }
};
// other people's images start with a label of free text in the plain "tissue" set, not with the cortex classes
let generic = false;
function annotateGeneric(on) {
  if (generic === on) return; generic = on; const set = (id, v) => { $(id).value = v; $(id).dispatchEvent(new Event('change')); };
  set('trace-task', on ? 'tissue' : 'regions'); picked = on ? { source: 'text', text: 'region' } : null; showLabel(); const t = syncTrace(); if (t) t.aside(null);
}
/** planes that are not a volume are shown one at a time: a layout that cuts across them goes back to one plane */
function onePlane(h) {
  const im = current.image, v = h.core.viewer; if (im.shape === 'volume' || !v.layout) return; const l = v.layout.toJSON(), t = typeof l === 'string' ? l : l && l.type;
  if (['4panel', '4panel-alt', '3d', 'xz', 'yz', 'xy-3d', 'xz-3d', 'yz-3d'].includes(t)) { v.layout.restoreState('xy'); banner.log('separate sections are shown one at a time; choose "one aligned volume" under the pixel size to cut across them'); }
}
$('imagenote').lastChild.onclick = () => { $('imagenote').hidden = true; };
$('open-data').onclick = async () => { try { (await dataPanel()).open(); } catch (e) { banner.log('Open data is unavailable: ' + e.message, 'error'); } };
const replaced = (bt) => { banner.finish(bt, true, 'not shown: another slab was chosen'); return null; };
/** a link's or project file's state as the guard lets it load; run boxes are checked against the volume just opened; without an image layer of its own the sidebar's stays */
function admitView(ng, what, src, ids, base) {
  const s = guard.admit(ng, { what, levelsOf: (v) => (v.ids.join('+') === ids.join('+') && (v.virtual || v.ids.length > 1) === !!src.ids ? src.levels : null) });
  if (!(s.layers || []).some((l) => l.type === 'image')) s.layers = [...base.layers.filter((l) => l.type === 'image'), ...(s.layers || [])];
  return s;
}
// The strips of the slabs on screen that the archive does not hold completely (zarr.js, lacking). A strip that is in the
// acquisition but not in the layer is looked up once.
// A strip in the layer can hold no image at all; the slab keeps its place, black.
const looked = new Set();
// Strips of the slabs on screen without a clear answer so far (#395): zarr id -> since when it waits without news from the archive, or 0 when its answer
// does not tell. The note names them, those that wait after Zarr.newsLimit: missing data must not pass for empty tissue. `inNote`: those it has named so far.
const unclear = new Map(), inNote = new Set();
// On a slow connection their lists of files wait behind the images, which the viewer reads in its own frame (#438). What comes there is news too, while a list
// still waits for a connection (zarr.js READS); from then on only its own data are. Without `late`, the browser has an older copy of zarr.js for some minutes.
const READS = Zarr.reads && Zarr.reads.late ? Zarr.reads : null, hearFrame = () => { const h = hook(); if (READS) READS.follow(h && h.reads); };
setInterval(hearFrame, 1000);
/** whether a strip that waits since `since` has waited too long: 0 is an answer that does not tell. Asks the frame first, since the timers of a hidden page run late */
const noNews = (since) => { hearFrame(); return !since || (READS ? READS.late(since) : Date.now() - since >= Zarr.newsLimit); };
let lack = { stop: new AbortController() };                                    // the look at the strips on screen: it stops with their slab
/** zarr ids of the strips of a slab that are left out because the archive states them on top of others; `p`: its places (ng-hook.js) */
const notShown = (s, p) => (s.joined && p.known ? p.over.filter((id) => !p.back.includes(id)) : p.over);
const chunkOf = (id) => (assets.find((a) => a.zarr === id) || {}).chunk;
const names = (n) => `strip${n.length > 1 ? 's' : ''} ${n.join(', ').replace(/, (\d+)$/, ' and $1')}`;
/** looks up the strips of the slabs `on`, or the one strip that is open alone (#401); `show` gets the note once each was asked for, or after a second, and again when more is known */
function updateLacking(h, on, show) {
  const c = current || { at: {}, dropped: [] }, one = (s) => !!s.own && s.ids.length === 1 && c.at.mode !== 'slab';   // one: its neighbors are not on screen, so nothing is said about them
  const key = JSON.stringify(on.map((s) => [s.ids, s.joined, one(s)])); if (h === lack.h && key === lack.key) return;
  lack.stop.abort(); const stop = new AbortController(), { signal } = stop, strips = new Map(); lack = { h, key, stop };
  const slabs = on.map((s) => ({ s, a: assets.find((q) => q.zarr === s.ids[0]) })).filter(({ a }) => a)
    .map(({ s, a }) => ({ s, a, alone: one(s), left: c.dropped, rows: one(s) ? [a] : assets.filter((q) => q.sub === a.sub && q.session === a.session && q.sample === a.sample && q.stain === a.stain) }));
  for (const id of new Set(slabs.flatMap(({ rows }) => rows.map((q) => q.zarr)))) if (!looked.has(id) && !lacking.has(id) && unclear.get(id) !== 0) {
    strips.set(id, (current && current.members.find((m) => m.base.endsWith(id))) || new Zarr(id)); if (!inNote.has(id)) unclear.set(id, Date.now());
  }
  const after = (ms, fn) => { const end = () => clearTimeout(t), t = setTimeout(() => { signal.removeEventListener('abort', end); fn(); }, ms); signal.addEventListener('abort', end); };
  let said = '', due = false;
  const write = async () => { const [text, open] = await lackingText(h, slabs); if (signal.aborted) return; for (const id of open) inNote.add(id); show(said = text); };
  const soon = () => { if (due) return; due = true; after(said ? 5000 : 1000, () => { due = false; write(); }); };   // several strips at once: a screen reader reads the whole note at each change
  // a clear answer: those that wait get their time anew, since a slow connection is not a silent archive. A strip that the note names stays named until its own answer
  const news = () => { const now = Date.now(); for (const [id, since] of unclear) if (since && !inNote.has(id)) unclear.set(id, now); };
  let late = ''; const watch = () => after(1000, () => { const now = [...unclear].filter(([id, since]) => !inNote.has(id) && noNews(since)).map(([id]) => id).join(); if (now !== late) { late = now; if (now) write(); } if (unclear.size) watch(); });
  const look = async (id, again) => {
    const z = strips.get(id);
    try {
      if (!z.levels) await z.init(false, undefined, signal);
      const has = await z.held(signal, again ? [] : undefined); if (has === null) unclear.set(id, 0); else { unclear.delete(id); news(); }
      if (has === 'all') looked.add(id); else if (has) lacking.set(id, has === 'none' ? 'image' : 'part');
    } catch (e) { if (!e.lacks) throw e; unclear.delete(id); }
    soon();
  };
  const line = new Line(2);                                                      // two at once: the others of the browser's six connections stay free for the image
  const ask = (id, wait, again) => line.go(0, () => look(id, again), signal).catch(() => { if (!signal.aborted) after(wait, () => ask(id, Math.min(2 * wait, 300000), true)); });
  soon(); watch(); Promise.all([...strips.keys()].map((id) => ask(id, 5000))).then(write);
}
/** the note, and the zarr ids of the strips that it names as not known */
async function lackingText(h, slabs) {
  const lines = [], open = [], places = await Promise.all(slabs.map(({ s }) => (s.own ? null : h.places(s.ids).catch(() => null))));
  for (const [i, { s, a, rows, alone, left }] of slabs.entries()) {
    const those = (n) => (alone ? `this strip (${a.stain})` : `${names(n)} of this slab (${a.stain})`);
    for (const [what, text, which] of [['data', 'The archive does not hold all of', ' in the version this app uses'], ['place', 'The archive gives no voxel size and position for', '']]) {
      const n = rows.filter((q) => lacking.get(q.zarr) === what).map((q) => q.chunk).sort((x, y) => x - y);
      if (n.length) lines.push(`${text} ${those(n)}${which}: left out, and the place stays black where no other strip covers it.`);
    }
    for (const q of rows.filter((x) => !s.own && s.ids.includes(x.zarr) && resized.has(x.zarr))) { const { said, used } = resized.get(q.zarr); lines.push(`The file of strip ${q.chunk} of this slab (${a.stain}) states a voxel size of ${sizeText(said)}. All other strips state ${sizeText(used)}, so the page uses that for it too.`); }
    const p = places[i], off = p ? notShown(s, p) : s.own ? left : [];
    const shown = (what) => rows.filter((q) => s.ids.includes(q.zarr) && !off.includes(q.zarr) && lacking.get(q.zarr) === what).map((q) => q.chunk).sort((x, y) => x - y), none = shown('image'), part = shown('part');
    if (none.length) lines.push(`The archive has no image data for ${those(none)}: the place stays black where no other strip covers it.`);
    if (part.length) lines.push(`${those(part).replace(/^./, (t) => t.toUpperCase())} ${part.length > 1 ? 'are' : 'is'} incomplete in the archive: parts are missing, also at some zoom levels. Black areas there are missing data, not empty tissue.`);
    const unsaid = rows.filter((q) => unclear.has(q.zarr) && (inNote.has(q.zarr) || noNews(unclear.get(q.zarr))) && !off.includes(q.zarr)).sort((x, y) => x.chunk - y.chunk); open.push(...unsaid.map((q) => q.zarr));
    if (unsaid.length) lines.push(`The archive has not said whether ${those(unsaid.map((q) => q.chunk))} ${unsaid.length > 1 ? 'are' : 'is'} complete.`);
  }
  return [lines.join(' '), open];
}
const sizeText = (s) => `${[2, 1, 0].map((a) => +s[a].toFixed(3)).join(' x ')} µm`;

function updateInfo() {
  fillModelStain();
  const h = hook(), rows = [];
  if (current && current.image) {
    const im = current.image, u = (v, i) => (v === null ? 'not known' : `${+v.toPrecision(4)} µm`); rows.push(['Image', im.name], ['Size', `${im.size[2]} x ${im.size[1]} pixels${im.size[0] > 1 ? `, ${im.size[0]} planes` : ''}`], ['Pixel', u(im.voxel[2])]);
    if (im.size[0] > 1) rows.push(['Plane to plane', u(im.voxel[0])]); const d = im.files[0] && im.files[0].dandi; if (d && d.dandiset) rows.push(['Dandiset', `${d.dandiset} (${d.version})`]); if (isLocal(im)) rows.push(['From', `the folder "${im.files[0].local.folder}" on this computer`]); rows.push(['Format', im.format]); for (const t of im.notes) rows.push(['Note', t]); rows.push(['Models', 'none applies: they were made for the light-sheet slabs of DANDI 000108'], ['Python', 'cannot read this image yet']);
  } else if (current) { rows.push(['Subject', current.at.sub]); rows.push(['Strips', `${current.shown && current.shown < current.ids.length ? `${current.shown} of ${current.ids.length} shown` : current.ids.length}${current.lacks.length ? ` (+${current.lacks.length} not complete in the archive)` : ''}`]); rows.push(['Voxel (level 0)', current.sp.map((x) => x.toFixed(2)).join(' x ') + ' um']); }
  if (h && h.last) rows.push(['Last run', `${h.last.n} detections (${h.last.model}, level ${h.last.level}${h.last.read ? `, read the ${h.last.read === 'seams' ? 'seam-corrected' : 'stored'} values` : ''})`]);
  const of = { Subject: 'same', 'Voxel (level 0)': 'same', Models: 'run', Python: 'run', 'Last run': 'run' };   // Explore's panel leaves these out: said there already, or about runs (modes.css)
  $('info').replaceChildren(...rows.flatMap(([k, v]) => { const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = k; dd.textContent = String(v); dt.className = dd.className = of[k] || (k === 'Strips' && !/shown/.test(v) ? 'same' : ''); return [dt, dd]; }));   // text only: view-state values come from links
}

// ---- compute-backend badge next to Run (issue #186): GPU, CPU, or amber CPU after a WebGPU -> WASM fallback (sticky for the page)
let epFell = '';
function updateEpBadge(e) {
  const b = $('epbadge'); if (!e) return;
  if (e.reset) epFell = '';                                       // another model was chosen: nothing of the last one carries over
  if (!e.ep) { if (e.reset) b.hidden = true; return; }
  if (e.epFallback) epFell = e.epFallback;
  const gpu = e.ep === 'webgpu';
  if (gpu) epFell = '';
  const [state, text, tip] = gpu ? ['gpu', 'GPU', 'Running on WebGPU'] : epFell ? ['fallback', 'CPU', epFell] : ['cpu', 'CPU', `Running on the CPU (WASM)${e.epReason ? `: ${e.epReason}` : ''}`];
  b.hidden = false; b.dataset.state = state; b.textContent = text; b.title = tip; b.setAttribute('aria-label', `${text}: ${tip}`);
}
$('model').addEventListener('change', () => { const h = hook(); if (h && h.epForModel) h.epForModel($('model').value); });   // the badge follows the chosen model
// ---- memory (issue #406): this page and the viewer in it have one budget. When the device has no more, both empty their caches, and the person is told once
const memorySaid = new Set(); CHUNK_CACHE.max = memoryLimits(window).app;
CHUNK_CACHE.onshort = () => { sayShort(); const h = hook(); if (h && h.memory) h.memory.free(); };
const sayShort = () => sayMemory('This device is short of memory: fewer images are kept, so moving is slower.');
const sayTooMuch = () => sayMemory('This view needs more memory than the page may take on this device, so parts of it stay blurred or empty. Zoom in, or show fewer images.');
function sayMemory(text) {
  if (memorySaid.has(text)) return; memorySaid.add(text);
  banner.log(text); if (!failure) { failure = { text, close() {} }; tell(''); }
}
// ---- parts of an image that a server does not give (issue #445): said while their place is on screen. When no part comes at all, `openfail` says it
const PARTS = 'Some parts of the image could not be read, so they are black or blurred.', PARTS_AGAIN = 'Reading the missing parts again…';
function sayParts(p) {
  const e = $('partsnote'), was = !e.hidden && e.firstChild.textContent, text = !p || !$('openfail').hidden ? '' : p.failed ? PARTS : was === PARTS_AGAIN && p.waiting ? PARTS_AGAIN : '';
  if (text && text !== was) { e.firstChild.textContent = text; if (text === PARTS) banner.log(text, 'error'); } e.hidden = !text; e.lastChild.hidden = text === PARTS_AGAIN;
}
$('partsnote').lastChild.onclick = () => { const h = hook(); if (!h || !h.parts) return; $('partsnote').firstChild.textContent = PARTS_AGAIN; h.parts.again(); sayParts(h.parts); };
// ---- bridge to the hook inside the iframe: status events -> banner, busy flag -> a banner task
setInterval(() => {
  const h = hook(); $('run').disabled = !(h && h.ready) || !$('model').value; if (!pyBusy) $('pyrun').disabled = !current; $('pyrun').title = current ? '' : 'Open an image first';
  if (!h) return;
  updateEpBadge(h.ep); if (h.memory && h.memory.short) { h.memory.short = 0; sayShort(); freeChunks(false); }
  if (h.memory && h.memory.tooMuch) sayTooMuch();
  sayParts(h.parts);
  if (h.ready && h !== infoHook) { infoHook = h; $('ng').contentWindow.addEventListener('keydown', setBar.onKey, true); syncSets(); startViews(h).catch((e) => banner.log('images side by side are not available: ' + e.message, 'error')); if (current && current.image) if (current && current.image) $('ng').contentWindow.addEventListener('wheel', planeWheel, { capture: true, passive: false }); savedNotes = { hook: h, has: notesNow(h) }; updateInfo(); }                // a new viewer is ready: its window (from a link, say) joins the info rows
  for (const e of h.events) if (e.n > polled) { polled = e.n; banner.log((/^trace/.test(e.msg) ? '' : 'model: ') + e.msg, /^error|request failed:/.test(e.msg) ? 'error' : /^trace: /.test(e.msg) ? 'quiet' : 'info'); }   // numbered: the hook keeps only the last 200
  if (h.ready && hasSets(current)) { const key = h.core.viewer.layerManager.managedLayers.map((l) => l.name).join('|'); if (key !== layersKey) { layersKey = key; refreshSets(); } fitResults(h); }   // a result or a label came: they can stand side by side
  if (h.ready) { updateEven(h); updateDepth(h); updatePlaces(h); if (current && current.image) { showPlanes(); onePlane(h); awaitImage(h); if (current.image.beside && layerList) layerList.then((l) => l.refresh()); } } if (alignBar) alignBar.then((b) => b.refresh()); stackChip.refresh();
  if (h.busy && !wasBusy) runTask = banner.start('infer', `${MODELS.find((m) => m.key === $('model').value)?.label || 'model'} on the current view`);
  if (!h.busy && wasBusy && runTask) { const last = h.events[h.events.length - 1]; banner.finish(runTask, !/^error/.test(last ? last.msg : ''), last ? last.msg : ''); runTask = null; updateInfo(); }
  if (runTask && h.events.length) banner.update(runTask, { detail: h.events[h.events.length - 1].msg });
  wasBusy = h.busy;
}, 400);

// ---- controls
$('stain').onchange = () => { fillSamples(); choose(() => { channels.swap(viewStain, $('stain').value); fillModels(); }); };
$('sub').onchange = () => { fillSamples(); choose(); };
$('sample').onchange = () => { fillSessions(); choose(); };
$('session').onchange = () => { fillStrips(); choose(); };
$('mode').onchange = () => { $('strip').hidden = $('striplab').hidden = $('mode').value !== 'strip'; choose(); };
$('strip').onchange = () => { linkStrip = null; choose(); };
$('model').onchange = showModelNote;
$('segalpha').oninput = () => { $('segalpha-v').textContent = $('segalpha').value + '%'; const h = hook(); if (h && h.setSegAlpha) h.setSegAlpha($('segalpha').value / 100); };
$('depth').onchange = () => { const h = hook(); if (h) h.setDepth($('depth').value); };
$('run').onclick = () => { const h = hook(); if (h) { h.setDepth($('depth').value); if (h.setSegAlpha) h.setSegAlpha($('segalpha').value / 100); } if (h && $('model').value) h.runModel($('model').value); };
$('fit').onclick = () => leave(pickers(), () => { nameNote = ''; open(); });
// ---- even illumination (issue #236): the same slabs with ~j in their volume id (~p: the stored counts at the same places). Switching it changes the layers' source in place, so
// the view stays where it is. The Neuroglancer page (ng-hook.js) applies the field, and answers whether a slab has one (h.even).
const EVEN_NOTE = 'Removes the strips, the fine lines and the change of brightness with depth. It can also make soft light or dark patches that the tissue does not have: compare a finding with the stored image (switch it off).', EVEN_MODELS = 'Even illumination is for looking only: models and Python read the stored values, each from one strip, at the same places.';
const READING = 'reading…', EVEN_AGAIN = 5000;                                                        // ms until a correction that could not be read is asked for again
let evenAgain = false;                                                          // the next look at the layers only asks again
let askedSeams = false;                                                          // a link with ui.seams, the option this page had before
const imagesShown = (h) => h.core.layers().filter((l) => l.type === 'image' && (h.sets && h.sets.on ? h.sets.shows(l.name) : l.visible !== false));   // a view set says itself what it shows (#306)
/** the strips on screen, by layer: of whole slabs, and (`own`) those that Neuroglancer reads itself: a strip alone, or a slab without the service worker (#401) */
const stripLayers = (h) => imagesShown(h).flatMap((l) => {
  const s = l.source, v = volumeIdOf(typeof s === 'string' ? s : (s && s.url) || ''), slab = v && v.which === 'slab' && parseSlabId(v.id), ids = slab || (current && current.image) ? [] : zarrIdsOf(l);
  return slab ? [{ name: l.name, ...slab }] : ids.length ? [{ name: l.name, ids, own: true }] : [];
});
const slabLayers = (h) => stripLayers(h).filter((s) => !s.own);
let evenKey = '', evenView = null, evenAsked = false;                          // evenAsked: switched while the viewer was starting
function evenSay(text, slabs) {
  const s = evenState(slabs), reads = slabs.some((q) => q.seams) ? 'Reads the seam-corrected values.' : s.state === 'even' || s.state === 'some' ? 'Reads the stored values, not the even image on screen.' : 'Reads the stored values.';
  $('evennote').textContent = text; $('evenstate').textContent = s.text; $('evenstate').dataset.state = s.state;
  $('modelreads').textContent = current && current.image ? '' : reads; $('pyreads').textContent = current && current.image ? 'Python cannot read this image yet: it reads the light-sheet slabs only.' : reads;
}
function swapEven(h) {
  const swap = (s) => (typeof s === 'string' ? withSlabValues(s, slabValues()) : s && s.url ? { ...s, url: withSlabValues(s.url, slabValues()) } : s);
  h.core.setLayers((cur) => cur.map((l) => (l.type === 'image' ? { ...l, source: swap(l.source) } : l)));
  if (current && current.setting || setsOn() && viewSet && viewSet.views.some((v) => v.show.some(isNear))) startAgain(h);   // the other slab too, and stains that are only being added
}
let lackNote = '';                                                               // what updateLacking said last
function sayMiss(h) {
  const n = $('missnote'), say = [nameNote, movedText('The labels or shapes from a file, or your unsaved work, were', (h.trace && h.trace.moved) || []), lackNote].filter(Boolean).join(' '); if (n.textContent !== say) n.textContent = say; n.hidden = !say;
}
async function updateEven(h) {
  sayMiss(h);
  const strips = stripLayers(h), on = strips.filter((s) => !s.own), results = h.resultPlaces ? h.resultPlaces() : [], key = JSON.stringify([strips, results]), fresh = h !== evenView;
  if (!fresh && key === evenKey) return;
  evenKey = key; evenView = h;
  if (on.length && evenAsked) { evenAsked = false; swapEven(h); evenKey = ''; return; }   // the next poll reads the new layers
  if (fresh && on.length) showPlaces(!on.some((s) => s.joined), on.some((s) => s.even));   // the switches say what the layers show
  updateLacking(h, strips, (t) => { lackNote = t; sayMiss(h); });
  if (!on.length) { elsewhere = ''; placesSay(); warnings.set('places', []); return evenSay(current && current.image ? 'For the built-in slabs only: this image is shown as stored.' : 'For whole slabs only: a single strip is shown as stored.', []); }
  if (!evenAgain && on.some((s) => s.even)) { $('evennote').textContent = 'The correction is being read.'; $('evenstate').textContent = READING; $('evenstate').dataset.state = 'wait'; }
  evenAgain = false;
  const at = await Promise.all(on.map((s) => h.places(s.ids).catch((e) => ({ known: false, over: [], back: [], far: [], failed: e.message }))));
  const answers = await Promise.all(on.map(async (s) => ({ ...s, ...await h.even(s.ids).catch((e) => ({ ok: false, failed: true, reason: e.message.replace(/; try again$/, ''), warnings: [] })) })));
  if (key !== evenKey || h !== evenView) return;
  const stain = (s) => (assets.find((a) => a.zarr === s.ids[0]) || {}).stain || s.name, slabs = answers.map((s) => ({ ...s, stain: stain(s) })), no = answers.filter((s) => !s.ok), warn = answers.flatMap((s) => s.warnings);
  const lines = no.map((s) => (s.failed ? `The picture of ${stain(s)} could not be loaded: ${s.reason}. Reload the page to try again.` : s.retry ? `${stain(s)}: ${s.reason}. ${s.even ? 'It is tried again; switch even illumination off to see the stored values.' : 'It is tried again.'}`
    : `No correction for ${stain(s)}: ${s.reason}. Its stored values are shown.`));
  if (no.some((s) => s.retry)) setTimeout(() => { if (key === evenKey) { evenKey = ''; evenAgain = true; } }, EVEN_AGAIN);   // the next poll asks again
  if (on.some((s) => s.seams)) lines.push('This link shows the former seam correction, which the page no longer offers. Models and Python read these seam-corrected values too. Switch “Strips where the files put them” off to leave it.');
  else if (askedSeams) lines.push('This link asks for the former seam correction, which the page no longer offers: the stored values are shown.');
  if (no.length < on.length && !on.every((s) => s.seams)) lines.push(EVEN_NOTE, ...(on.some((s) => s.seams) ? [] : [EVEN_MODELS]), ...(warn.length ? [`Of note: ${warn.join('; ')}.`] : []));
  const raw = answers.map((s, i) => [s, (s.without || []).filter((id) => s.even && !notShown(s, at[i]).includes(id)).map(chunkOf)]).filter(([, n]) => n.length);
  if (raw.length) lines.push(`No correction for these strips, their stored values are shown: ${raw.map(([s, n]) => `${stain(s)} ${n.join(', ')}`).join('; ')}.`);
  const even = slabs.filter((s) => s.ok && s.even).map((s) => s.stain), stored = slabs.filter((s) => s.ok && !s.even && !s.seams).map((s) => s.stain);
  placesNow = on.some((s) => s.joined) ? at.map((a) => a.version).find(Boolean) || '' : ''; const loaded = (_, i) => !answers[i].failed, places = placesText(on.filter(loaded), at.filter(loaded), stain, results); if (places) lines.push(places);
  if (stored.length) lines.unshift(`${stored.join(', ')}: stored.`); if (even.length) lines.unshift(`${even.join(', ')}: even.`);
  { const k = current ? on.findIndex((s) => s.ids.join() === current.ids.join()) : -1; if (k >= 0) { current.shown = on[k].ids.length - notShown(on[k], at[k]).length - (on[k].joined && at[k].known ? on[k].ids.filter((id) => !at[k].over.includes(id) && at[k].copies.some((c) => c[0] === chunkOf(id))).length : 0); updateInfo(); } }
  evenSay(lines.join('\n'), slabs);
}
// Two stains of one acquisition are shown where the archive states that they are. Those positions can disagree by millimeters; the
// page says so where it shows them there, and not where it shows both at corrected places (#295).
const PLACE_TOL = 200, AXIS_TEXT = { x: 'along x', y: 'along y', z: 'in depth (z)' };   // um
let placeKey = '';
async function updatePlaces(h) {
  const on = imagesShown(h).map((l) => JSON.stringify(l.source || '')), key = on.join('|');
  if (key === placeKey) return; placeKey = key;
  const stains = [];
  for (const s of on) {
    const rows = [...new Set(s.match(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g) || [])].map((id) => assets.find((a) => a.zarr === id)).filter(Boolean);
    const src = JSON.parse(s), v = volumeIdOf(typeof src === 'string' ? src : (src && src.url) || ''), slab = v && v.which === 'slab' && parseSlabId(v.id), p = slab && await h.places(slab.ids).catch(() => null), off = p ? notShown(slab, p) : [];
    if (rows.length && !stains.some((q) => q.rows[0].stain === rows[0].stain)) stains.push({ rows: rows.filter((r) => !off.includes(r.zarr)), at: new Map(), alone: !slab, corrected: !!(slab && slab.joined && p && p.known) });
  }
  if (key !== placeKey) return; const say = [];
  if (stains.length > 1) {
    await Promise.all(stains.flatMap((s) => s.rows.map((r) => statedPlace(r.zarr, s.alone).then((p) => { if (p) s.at.set(r.chunk, p); }, () => {}))));
    if (key !== placeKey) return;
    const [main, ...rest] = stains, name = (s) => s.rows[0].stain;
    for (const s of rest) { if (s.corrected && main.corrected) continue; const g = s.rows[0].session === main.rows[0].session && statedGap(main.at, s.at, PLACE_TOL); if (g && g.over) say.push(`${gapText(name(s), g)} from ${name(main)} ${AXIS_TEXT[g.axis]}`); }
  }
  $('placenote').textContent = say.length ? `The archive states different positions for these stains; they may not line up: ${say.join(', ')}.` : ''; $('placenote').hidden = !say.length;
}
// what the note says about the places of the strips (#295, docs/models/STRIPS.md). `results`: the places that results and shapes on screen were made with
let placesNow = '';                                                             // version of the corrected places on screen, for links
function placesText(on, at, stain, results) {
  const all = on.map((s, i) => ({ ...s, ...at[i] })), known = all.filter((s) => s.known), say = [], far = farText, most = Math.max(0, ...known.flatMap((s) => s.um)), moves = Math.round(most) > 0, um = far(most), joined = known.filter((s) => s.joined);
  const list = (of, text) => of.map((s) => `${stain(s)} ${text(s)}`).join('; '), some = (key) => joined.filter((s) => s[key].length), misplaced = (s) => [...new Set([...s.back.map(chunkOf), ...s.far])].sort((a, b) => a - b);
  const why = all.map((s) => s.failed).find(Boolean); if (why) say.push(`The table with the places of the strips could not be used (${why}). The strips are shown where the archive states them, so they may not fit together. Reload the page to try again.`);
  const lost = all.filter((s) => s.joined && !s.known && !s.failed && s.strips > 1).map(stain); if (lost.length) say.push(`Not known where the strips fit together, shown where the archive states them: ${lost.join(', ')}.`);
  if (joined.length) {
    const tall = joined.filter((s) => Math.abs(s.height[1] / s.height[0] - 1) > 0.005), rows = joined.filter((s) => s.stretch > 0.01), turned = joined.filter((s) => s.turned).map(stain);
    say.push(`The strips are shown where they fit together, and the sharper one where two overlap.${moves ? ` ${joined.some((s) => misplaced(s).length) ? 'Other tissue' : 'Tissue'} lies up to ${um} from where the archive states it, and so do shapes drawn at the stated places.` : ''}`);
    if (tall.length) say.push(`The voxel height is corrected as well: ${list(tall, (s) => `${s.height[1].toFixed(2)} µm, the archive states ${s.height[0].toFixed(2)} µm`)}. This is our estimate from the images. In depth the voxels keep the stated size, so these stains fit together in the middle of the slab, and are up to 0.2 mm apart at its faces.`);
    if (rows.length) say.push(`To make them fit, rows are left out or shown twice. Sizes across the strips (y), measured on screen, change by up to: ${list(rows, (s) => `${Math.round(100 * s.stretch)} %`)}.`);
    if (turned.length) say.push(`${turned.join(', ')}: this image is turned by about half a degree against the other stains, so its strips cannot meet exactly. About 40 µm remain at each joint.`);
    const back = joined.filter((s) => misplaced(s).length); if (back.length) say.push(`The archive states these strips at wrong places; the page shows them where they belong: ${list(back, (s) => misplaced(s).join(', '))}.`);
    const gaps = some('unknown'); if (gaps.length) say.push(`It could not be measured how these strips fit together, so they may not: ${list(gaps, (s) => s.unknown.map((p) => p.join('–')).join(', '))}.`);
    const other = some('other'); if (other.length) say.push(`The files of these strips give another place than this page used before, so they may not fit to the others, and what was made on them before can lie beside the tissue: ${list(other, (s) => s.other.map((q) => `${q.chunk} by ${far(q.um)}`).join(', '))}.`);
    const left = some('left'); if (left.length) say.push(`Strips with an unknown place, shown only where no other strip has data: ${list(left, (s) => s.left.join(', '))}.`);
  } else if (known.length) {
    const wrong = known.filter((s) => misplaced(s).length); if (wrong.length) say.push(`The archive states these strips at wrong places, so they are not where they belong, or not shown where they lie on top of others: ${list(wrong, (s) => misplaced(s).join(', '))}. With “Strips where the files put them” off, the page shows them where they belong.`);
    say.push(`With “Strips where the files put them” off, the page shows the strips where they fit together${moves ? `, which moves ${wrong.length ? 'the other tissue' : 'tissue'} by up to ${um}` : ''}. Shapes and results do not move.`);
  }
  // strips on top of others whose place is not known: imaged twice where another strip has the same number, else we cannot tell
  const over = (twice) => all.map((s) => [s, s.failed ? [] : s.over.filter((id) => !s.back.includes(id)).filter((id) => s.ids.some((q) => !s.over.includes(q) && chunkOf(q) === chunkOf(id)) === twice).map(chunkOf).filter((c) => twice || !(s.copies || []).some((q) => q[0] === c))]).filter(([, n]) => n.length).map(([s, n]) => `${stain(s)} ${n.join(', ')}`).join('; ');
  if (over(true)) say.push(`These strips were imaged twice, and the page shows one of the two: ${over(true)}.`);
  if (over(false)) say.push(`Not shown, because the archive states them on top of other strips, and their place is not known: ${over(false)}.`);
  for (const s of all) for (const of of new Set((s.copies || []).map((c) => c[1]))) { const n = s.copies.filter((c) => c[1] === of).map((c) => c[0]), one = n.length < 2; say.push(`${one ? 'Strip' : 'Strips'} ${n.join(', ')} of ${stain(s)} ${one ? 'is' : 'are'} missing in the archive: the ${one ? 'file is a copy' : 'files are copies'} of ${of}. ${s.joined && s.known ? 'Not shown here.' : `What you see there is ${of}.`}`); }
  const now = joined.length ? `corrected ${joined[0].version}` : 'stated', other = known.length ? results.filter((r) => r !== now) : [];
  if (other.length) say.push(`Some results or shapes on screen were made with the strips at other places (${other.join(', ')}; now ${now}). They stay there${moves ? `, up to ${um} beside the tissue shown now` : ''}.`);
  elsewhere = other.length ? `Some shapes or results on screen were made with the strips at other places. They stay there${moves ? `, up to ${um} beside the tissue` : ''}.` : ''; placesSay(); warnings.set('places', elsewhere ? [{ text: elsewhere }] : []);
  if (joined.length && linkPlaces && linkPlaces !== joined[0].version) say.push(`This view was made with version ${linkPlaces} of the corrected places, the page now has version ${joined[0].version}: what it points at can lie a little beside the tissue.`);
  return say.join(' ');
}
const firstField = async (h) => { const s = slabLayers(h)[0]; return s ? h.slabDepth(s.ids, s.joined) : null; };
let depthKey = '';
async function updateDepth(h) {                                                  // how far the plane on screen is from the slab's middle, at the current x and y
  const key = `${evenKey}|${h.core.position().map(Math.round).join()}`; if (key === depthKey) return; depthKey = key;
  const d = await firstField(h).catch(() => null); if (key !== depthKey) return;
  $('slabdepth').hidden = !d || (d.z >= d.top && d.z <= d.bottom); if (!d) { $('slabdepth').textContent = ''; return; }   // said where the plane is outside the slab; else in the words over "Middle"
  const off = d.z - d.middle, um = Math.round(Math.abs(off) * d.um);
  $('slabdepth').textContent = d.z < d.top || d.z > d.bottom ? `This plane is outside the slab here, ${um} µm from its middle.` : `This plane is ${um} µm from the middle of the slab here.`;
}
const slabMiddle = async () => { const h = hook(), d = h && h.ready && await firstField(h).catch(() => null); return d ? Math.round(d.middle) : null; };
// The two switches: even illumination, and the strips where the files put them, to check the original data. Even illumination needs the
// corrected places: at those of the files it is off and gray, and comes back as it was.
let evenWas = false;
function showPlaces(files, even) {
  const e = $('even'); if (files && !filesPlaces()) evenWas = !!even;
  $('strips-files').checked = files; e.checked = !files && !!even; e.disabled = files;
  e.parentElement.title = files ? 'Off: the strips are where the files put them, and even illumination needs their corrected places. See More' : 'Even illumination: on, or the stored image (key I)';
  placesSay();
}
let elsewhere = '';                                                              // shapes and results on screen that were made at other places than those of now
function placesSay() { const t = [filesPlaces() ? 'Even illumination and regions are off meanwhile.' : 'To check the original data.', elsewhere].filter(Boolean).join(' '), n = $('strips-note'); if (n.textContent !== t) n.textContent = t; }
/** `moved`: the strips lie elsewhere now, and the MRI and the photo follow them */
function shownAnew(moved) {
  askedSeams = false;
  const h = hook(); if (!(h && h.ready)) { evenAsked = true; return; }            // the viewer takes it when it has started
  if (slabLayers(h).length) swapEven(h);                                         // one strip: the next slab takes it
  if (moved && (places || photoPlaces) && isSlab(current) && current.joins) startAgain(h);
}
$('even').onchange = () => shownAnew(false);
$('strips-files').onchange = () => { const files = filesPlaces(), was = $('even').checked; $('strips-files').checked = !files; showPlaces(files, files ? was : evenWas); shownAnew(true); };
const toggleFilesPlaces = () => { $('strips-files').checked = !filesPlaces(); $('strips-files').onchange(); };
const toggleEven = () => {
  if ($('even').disabled) return tell('Even illumination needs the strips at their corrected places. Switch “Strips where the files put them” off first, under More in Display.');
  $('even').checked = !$('even').checked; $('even').onchange();
};
/** an image that is not a slab: its state is known at once, so the top bar does not wrap in another way when it is said (#426) */
function imageEven() { const s = evenState([]); $('evenstate').textContent = s.text; $('evenstate').dataset.state = s.state; }
const showEven = (on) => { $('evenpop').hidden = !on; $('evenstate').setAttribute('aria-expanded', String(on)); };
$('evenstate').onclick = () => showEven($('evenpop').hidden);
$('evenctl').onkeydown = (e) => { if (e.key === 'Escape' && !$('evenpop').hidden) { showEven(false); $('evenstate').focus(); } };
document.addEventListener('pointerdown', (e) => { if (!$('evenctl').contains(e.target)) showEven(false); });
window.addEventListener('blur', () => { if (document.activeElement === $('ng')) showEven(false); });   // a click in the viewer's frame
// A link = this page + sidebar choices + the full Neuroglancer state (layers, view, shader, panel). Segmentation layers carry their
// run parameters in the source URL, so opening the link regenerates them on demand; the (large) cell-centre annotation layer is left out.
const uiState = () => ({ ...(current ? current.at : pickers()), ...(current && current.image ? { image: specOf(current.image) } : {}), ...(comparing() ? { views: comparing().arrangement() } : {}), ...(viewSet && hasSets(current) ? { views: { v: 2, ...(setsOn() ? hook().sets.set() : viewSet) } } : viewLooks && isSlab(current) ? { looks: viewLooks } : {}), even: $('even').checked, strips: filesPlaces() ? 'files' : 'page', ...(placesNow ? { places: placesNow } : {}), ...(regions.state() ? { regions: regions.state() } : {}), alpha: $('segalpha').value, fill: fill.state(), model: $('model').value, depth: $('depth').value, ...numbersOf(numbersNow()), ...(window.__modes ? window.__modes.linkState() : {}) });
// The highest number that each label ever got ("Cortex 5"), where no shape on screen shows it, so that none is given twice (packages/annotate/src/numbers.ts).
// numbersBack: those of the view that a link, a project file or a reload brings; they are of its image, the next one that opens. A reload that could not
// keep the view, as its layer of the shapes was gone, has them beside it (viewNow)
let numbersBack = null;
const numbersNow = () => { const t = traceApi(); return t && t.numbers ? t.numbers() : window.__numbersAgain(); }, numbersOf = (n) => (n && Object.keys(n).length ? { numbers: n } : {});
window.__numbersAgain = () => (frameAgain && frameAgain.numbers ? frameAgain.numbers : from.again && from.again.numbers && (firstView === null || opens === firstView) ? from.again.numbers : numbersBack && opens <= numbersBack.at ? numbersBack.of : null);   // read by the viewer's page (trace-ui.js)
// What a link carries is said on copy (issue #76): Python code layers are named with their line counts and Python annotation layers
// with their points, and all of them can be left out. Layers whose code was not approved on this page (waiting, ignored in the review
// panel of issue #67, or refused) are left out unless the person ticks the one box that keeps them, in the copy notice: a link never
// passes on code its sharer did not run unless the sharer says so.
const NO_LINK = 'This image is on your computer, and a link cannot carry it. Save a project file instead: it holds your labels and the names of the files, and it asks for the folder when it is opened.';
function linkView() {
  if (isLocal(current && current.image)) throw new Error(NO_LINK);
  const h = hook(); if (!h || !h.viewState) throw new Error('no slab is on screen yet');   // the view state comes from the viewer core (ng-hook.js)
  const ng = h.viewState(); ng.layers = (ng.layers || []).filter((l) => !(l.type === 'annotation' && /^allineate /.test(l.name)));
  const approved = (l) => !h.pyMayRun || h.pyMayRun(l) !== false;               // the viewer's approval record (review panel, issue #67)
  return { ng, approved };
}
/** what a link holds, as text: the choices of the page and Neuroglancer's state */
function linkText(ng) {
  const ch = channels.linkState();                                              // solo and the channels' own visibility (issue #18)
  const ui = uiState(); if (ui.image) { ui.image = shorten(ui.image); ng = ng && { ...ng, layers: withoutSources(ng.layers) }; }   // an opened image: the page writes the addresses again
  return JSON.stringify({ v: 1, ui: { ...ui, ...(ch ? { ch } : {}) }, ng });
}
/** the link to this view and what it leaves out; `choice` = { python: keep Python layers, code and points (default true), unapproved: keep
 *  layers whose code was not approved on this page (default false) } */
function shareView(choice = {}) { const { ng, approved } = linkView(), r = linkLayers(ng.layers, approved, choice); ng.layers = r.layers; return { text: linkText(ng), left: r.left }; }
async function shareInfo(choice = {}) {
  const { text, left } = shareView(choice), hash = await packedHash(text);     // packed: less than half as long (#466)
  if (!hash) throw new Error('this view is too large for a link: save the project and send the file instead');
  const u = new URL('index.html', location.href); u.search = ''; u.hash = hash; return { url: u.href, left };
}
const shareUrl = async (choice = {}) => (await shareInfo(choice)).url;
const LINK_WARN = 32 * 1024;                                                    // bigger links break in some chat tools and browsers
const FRAGMENT_NOTE = 'Everything after # stays in the browser: it is not sent to the site or to DANDI. Chat logs, browser history and link shorteners keep the whole link.';
let lastCopied = null;                                                          // for tests
/** "Link copied" on Share, for a few seconds (#497): the next message takes the message row at once, and in Annotate that row is in a menu */
let copiedTimer = 0; const sayCopied = (text, ms = 5000) => { clearTimeout(copiedTimer); $('copied').textContent = text; if (text && ms) copiedTimer = setTimeout(() => sayCopied(''), ms); };
/** whether the link is on the clipboard; `put`: the clipboard's answer. A browser can refuse, also because the click was too long ago: then the person gets the link in a field, and a button for one more try */
async function linkCopied(url, put) {
  for (;; put = copyInClick()(Promise.resolve(url))) {
    let why; try { await put; return true; } catch (e) { why = e.message; banner.log('could not copy: ' + why, 'error'); }
    const r = await askChoice({ doc: document, id: 'share-dialog', title: 'The link is not copied yet', intro: 'The browser did not let the page copy it. Try once more, or copy it from here:', lines: [], field: { label: 'Link to this view', value: url }, buttons: [{ id: 'again', label: 'Copy link', primary: true }, { id: 'close', label: 'Close' }], note: `Reason: ${why}` });
    if (r.button !== 'again') return false;
  }
}
$('copy').onclick = async () => {
  if (isLocal(current && current.image)) {
    const r = await askChoice({ doc: document, id: 'share-dialog', title: 'No link for this image', intro: NO_LINK, lines: [], checks: [], buttons: [{ id: 'save', label: 'Save project', primary: true }, { id: 'close', label: 'Close' }], focus: 'save', note: '' });
    if (r.button === 'save') $('proj-save').click(); return;
  }
  let copy = copyInClick(); sayCopied('');                                        // now, in the click, before anything is waited for
  try {
    await shapesDone(hook(), (m) => { banner.log('copy link: ' + m); sayCopied('Wait…', 0); }, 'link').finally(() => sayCopied(''));
    const { ng, approved } = linkView(), c = linkContents(ng, approved); let choice = {};
    if (hasPython(c)) {                                                          // the link would carry Python code or points: say which, offer to leave them out
      const unapproved = c.code.filter((k) => !k.approved);
      const r = await askChoice({ doc: document, id: 'share-dialog', title: 'Copy link to this view', intro: 'The link carries:', lines: describeLink(c),
        checks: unapproved.length ? [{ id: 'unapproved', label: `Also include ${unapproved.length === 1 ? 'the layer' : `the ${unapproved.length} layers`} whose code was not approved on this page (${unapproved.map((k) => k.name).join(', ')}): whoever opens the link is asked again`, checked: false }] : [],
        buttons: [{ id: 'without', label: 'Copy without Python layers', primary: true }, { id: 'with', label: 'Copy with Python layers' }, { id: 'cancel', label: 'Cancel' }],
        focus: 'without', note: FRAGMENT_NOTE });                                // Enter copies without the code
      if (!r.button || r.button === 'cancel') { banner.log('copy link: canceled'); return; } copy = copyInClick();
      choice = { python: r.button === 'with', unapproved: !!r.checks.unapproved };
    } else if (newNames('link', c.names)) {                                      // names that a person typed for shapes
      const r = await askChoice({ doc: document, id: 'share-dialog', title: 'Copy link to this view', intro: 'The link carries:', lines: describeLink(c),
        buttons: [{ id: 'copy', label: 'Copy link', primary: true }, { id: 'cancel', label: 'Cancel' }], note: `Clear a name in the box of its shape to leave it out. ${FRAGMENT_NOTE}` });
      if (r.button !== 'copy') { banner.log('copy link: canceled'); return; } copy = copyInClick();
    }
    const made = shareInfo(choice), put = copy(made.then((i) => i.url)), { url: u, left } = await made; if (!await linkCopied(u, put)) return; lastCopied = u; sayCopied('Link copied'); nowSaid('link', c.names);
    banner.log(`copied a link with the full view (${(u.length / 1024).toFixed(1)} KB), even illumination ${$('even').checked ? 'on' : 'off'}; segmentations are regenerated when it is opened`);
    const why = { code: 'Python code layer', points: 'Python annotation points', 'not approved': 'code not approved on this page' };
    if (left.length) banner.log(`the link leaves out ${left.map((x) => `${x.name} (${why[x.why]})`).join(', ')}`);
    else if (!hasPython(c)) banner.log(`the link carries ${describeLink(c).join('; ')}`);
    const t = traceApi(), ti = t && t.info();
    const said = t ? t.regions().reduce((n, r) => n + (r.comments || 0), 0) : 0; if (said) { const m = `${said === 1 ? 'The comment is' : `The ${said} comments are`} not in a link. Save the project and send the file.`; banner.log(`copy link: ${m}`); tell(m); }
    if (ti && ti.groups) { const m = 'The nuclei in the list are not in a link. Save the project and send the file.'; banner.log(`copy link: ${m}`); tell(m); }
    if (ti && ti.loaded) banner.log('this view has labels loaded from a file: links do not carry them (only traced outlines); use "Export labels" to share them', 'error');
    if (u.length > LINK_WARN) banner.log(`the link is ${(u.length / 1024).toFixed(0)} KB (traced outlines are part of it); it may be cut off when pasted: use "Export labels" to share the labels instead`, 'error');
  } catch (e) { banner.log('could not copy: ' + e.message, 'error'); askChoice({ doc: document, id: 'share-dialog', title: 'The link is not copied', intro: `${e.message.replace(/^./, (c) => c.toUpperCase())}${/[.!?]$/.test(e.message) ? '' : '.'}`, lines: [], buttons: [{ id: 'close', label: 'Close' }] }); }
};
$('regen').onclick = async () => { const h = hook(); if (!h) return; const n = await h.regenSeg(); banner.log(n ? `regenerating ${n} segmentation layer(s) from their parameters` : 'no segmentation layers to regenerate', n ? 'info' : 'error'); };
/** the slab that a pasted link names (packages/app/src/pasted-link.ts), whole or the one strip of the link; false when the list has none of its images. What stays out is said with the view. */
async function slabOf({ zarrs, others }) {
  if (!subjects.length) await needStrips();
  const hit = zarrs.map((id) => assets.find((a) => a.zarr === id)).filter(Boolean), a = hit[0]; if (!a) return false;
  const at = { sub: a.sub, stain: a.stain, sample: a.sample, session: a.session, ...(zarrs.length > 1 ? { mode: 'slab' } : { mode: 'strip', strip: a.zarr }) };
  const left = zarrs.length + others - hit.filter((x) => x.sub === a.sub && x.stain === a.stain && x.sample === a.sample && x.session === a.session).length, { leftText, ONLY_IMAGES } = await import('./open-data.js');
  leave(at, () => { setPickers(at); fillModels(); banner.log(`opened from the link: ${nameOf(at)}. ${ONLY_IMAGES}`); nameNote = [unsaid(), leftText(left)].filter(Boolean).join(' '); open(); });
  return true;
}

const PY_EXAMPLE = `import numpy as np
from scipy import ndimage as ndi              # loaded on first import (a few seconds)

v = await ng.read(depth=7)                    # log(I+1) under the current view: v.data[z, y, x]; NaN = no data
print(v)
sig = 3.0 / np.mean(v.spacing_um)             # ~3 um smoothing, in voxels
img = v.filled()                              # no data -> median of the image, so NaN does not spread through scipy
g = ndi.gaussian_filter(img, sig)
bg = ndi.gaussian_filter(img, 4 * sig)
mask = v.valid & ((g - bg) > 0.25)            # local-contrast threshold, only where there is data
labels, n = ndi.label(mask)                   # one id per connected blob
print(n, "blobs at level", v.level)
await ng.segmentation(labels.astype(np.uint32), view=v, name="python blobs")
cm = np.array(ndi.center_of_mass(mask, labels, range(1, n + 1)))
if n: await ng.annotations(cm, view=v, radii_um=5, name="python centroids")
`;
try { $('pycode').value = localStorage.getItem('hw-py-code') || PY_EXAMPLE; } catch (e) { $('pycode').value = PY_EXAMPLE; }
// data-from: whose code it was before the person took it into the editor (#450), stored when the code is: at the first change; data-demo: a demo that nobody has changed
const codeFrom = (t) => { if (t) $('pycode').dataset.from = t; else delete $('pycode').dataset.from; try { if (t) localStorage.setItem('hw-py-from', t); else localStorage.removeItem('hw-py-from'); } catch (e) { /* private mode */ } };
try { codeFrom(localStorage.getItem('hw-py-from')); } catch (e) { /* private mode */ }
$('pycode').oninput = (e) => { if (e) { delete $('pycode').dataset.demo; const f = $('pycode').dataset.from; if (!$('pycode').value.trim()) codeFrom(null); else if (f && !f.endsWith(', then changed')) codeFrom(f + ', then changed'); } try { localStorage.setItem('hw-py-code', $('pycode').value); } catch (e) { /* private mode */ } };
const pyShow = (ok, text) => { $('pyout').style.color = ok ? 'var(--muted)' : '#d33'; $('pyout').textContent = text; };
async function runPyUi(code, label) {
  const h = hook(); if (!h || !h.runPython) { pyShow(false, 'The Neuroglancer view is not ready yet: wait for the banner to say "ready", then try again.'); return; }
  const at = current.at; pyAt = ''; pyBusy = true; $('pyrun').disabled = true; pyShow(true, `${label}: running... (first use loads Python, a few seconds to a minute)`); const t = banner.start('other', label), t0 = Date.now();
  const tick = setInterval(() => { if (/running/.test($('pyout').textContent)) pyShow(true, `${label}: running... ${((Date.now() - t0) / 1000).toFixed(0)} s`); }, 1000);
  try { const r = await Promise.race([h.runPython(code), viewLeft.then(() => { throw new Error('stopped: another slab was chosen while it ran'); })]); pyShow(r.ok, (r.ok ? '' : 'Error:\n') + (r.out || (r.ok ? 'done (the demo printed nothing)' : 'failed'))); pyAt = nameOf(at); banner.finish(t, r.ok, r.ok ? 'finished' : 'error'); }
  catch (e) { pyShow(false, 'Error: ' + (e.message || e)); banner.finish(t, false, 'error'); }
  finally { clearInterval(tick); pyBusy = false; $('pyrun').disabled = false; }
}
$('pyrun').onclick = () => runPyUi($('pycode').value, 'Python on this view');
try {                                                                              // demo picker
  const demos = await (await fetch('py/demos/index.json')).json(); $('pydemo').add(new Option('(your code)', ''));
  demos.forEach((d) => $('pydemo').add(new Option(d.title, d.file)));
  $('pydemo').onchange = async () => { if (!$('pydemo').value) return; const f = $('pydemo').value; try { const t = await (await fetch('py/demos/' + f)).text(); if ($('pydemo').value === f) { $('pycode').value = t; $('pycode').oninput(); $('pycode').dataset.demo = f; codeFrom(null); } } catch (e) { pyShow(false, 'could not load the demo: ' + e.message); } };
  let stored = null; try { stored = localStorage.getItem('hw-py-code'); } catch (e) { /* private mode */ }
  if (!stored) { $('pydemo').value = '03_blobs.py'; $('pydemo').onchange(); }                // a new visitor starts on a demo that works at any zoom
} catch (e) { $('pydemo').add(new Option('(demos unavailable)', '')); }
// ---- tracing (issue #21; vector shapes, #145): the controls drive window.__hwNg.trace inside the Neuroglancer frame (packages/app/site/trace-ui.js)
const TRACE_CLS = { tissue: [4, 1, 254, 255], regions: [5, 6, 1, 254, 255], layers: [7, 8, 9, 10, 11, 12, 6, 1, 254, 255] };
const CLS_NAME = { 1: 'background', 4: 'tissue', 5: 'cortex', 6: 'white matter', 7: 'layer I', 8: 'layer II', 9: 'layer III', 10: 'layer IV', 11: 'layer V', 12: 'layer VI', 254: 'unknown', 255: 'ignore (artefact)' };
const fillTraceCls = () => { $('trace-cls').replaceChildren(); TRACE_CLS[$('trace-task').value].forEach((c) => $('trace-cls').add(new Option(`${CLS_NAME[c]} (${c})`, String(c)))); };
fillTraceCls();
// The annotator name is kept for this tab only (sessionStorage), not in origin-wide localStorage where other sites on the origin could
// read or change it (issue #76, until #68 gives allineate an origin of its own); a name kept there by an earlier version is moved.
try {
  const old = localStorage.getItem('hw-annotator'); if (old !== null) { if (!sessionStorage.getItem('hw-annotator')) sessionStorage.setItem('hw-annotator', old); localStorage.removeItem('hw-annotator'); }
  $('trace-annotator').value = sessionStorage.getItem('hw-annotator') || '';
} catch (e) { /* private mode */ }
const traceOpts = () => ({ label: pickedLabel(), on: $('trace-on').checked, tool: $('trace-tool').value, fill: $('trace-fill').checked, task: $('trace-task').value, cls: +$('trace-cls').value, mode: $('trace-mode').value, simplify: +$('trace-simplify').value, smooth: +$('trace-smooth').value, annotator: $('trace-annotator').value.trim() || 'anonymous' });
// what just happened, on the image and not in the far corner: a few seconds, a hint as long as the shape is being drawn
let toldN = 0, tellTimer = 0, failure = null;                                   // failure: a save or load that did not work (project-ui.js): it comes back after each other message, until one works or the person closes it
/** a message on the image, '': none. After a shape was made or changed it can be taken back there, and a new one be edited (`id`) */
function tell(text, kind = '', id = '', ms = { hint: 0, read: 12000, error: 9000, added: 6000, undo: 6000, back: 0 }[kind] ?? 4000) {   // ms 0: until the next one, or the failure; below 0: until the person closes it or does something
  const el = $('told'), act = (name, f) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = name; b.onclick = () => { tell(''); traceDo(f); }; return b; };
  if (kind === 'tool' && !el.hidden && ['error', 'back'].includes(el.dataset.kind)) return;   // how the tool works is also at the top: it does not take the place of what went wrong, or of "Discard"
  if (kind === 'hint' && failure) text = '';                                       // a hint of a tool does not cover what stays until it is closed
  const stays = !text && failure; if (stays) { text = failure.text; kind = 'error'; ms = 0; }
  el.replaceChildren(text);
  if (kind === 'added' && id) el.append(act('Edit it', async (t) => { const r = t.regions().find((x) => x.id === id); if (!r) return; $('trace-tool').value = 'edit'; $('trace-tool').dispatchEvent(new Event('change')); goToShape(r); }));
  if (kind === 'added' || kind === 'undo') el.append(act('Undo', (t) => t.undo()));
  if (kind === 'back') el.append(act('Discard', (t) => { t.dropUnsaved(); keepView(); }));
  if (stays && stays.act) { const b = act(stays.act[0]); b.onclick = stays.act[1]; el.append(b); }
  const keep = !!text && ms < 0; el.toggleAttribute('data-keep', keep); if (keep) { const ok = act('OK'); ok.onclick = () => tell(''); el.append(ok); ms = 0; }   // the person has to read it: nothing that comes by itself takes its place
  if (stays) { const ok = act('OK'); ok.onclick = () => { stays.close(); failure = null; tell(''); }; el.append(ok); }
  el.dataset.kind = kind; el.toggleAttribute('data-failed', !!stays); el.hidden = !text; clearTimeout(tellTimer);
  if (text && !keep && (ms || (failure && !stays && kind !== 'back'))) tellTimer = setTimeout(() => tell(''), ms || 6000);
}
/** what the viewer's page has to say. Not while shapes wait to come back (#568): what is missing is known only then.
 *  Nothing to say, as when the shapes of a reload are redrawn: what the person has to read stays, and so does "Discard" */
function hear(t) { const m = t.told; if (m.n !== toldN) { toldN = m.n; if (!m.text && ($('told').hasAttribute('data-keep') || $('told').dataset.kind === 'back')) return; if (!frameAgain && window.__modes && window.__modes.mode === 'annotate') tell(m.text, m.kind, m.id); } }
const traceApi = () => { const h = hook(); return h && h.trace; };
const syncTrace = () => { const t = traceApi(); if (t) t.set(traceOpts()); return t; };
const traceDo = async (f) => { const t = syncTrace(); if (!t) { banner.log('the Neuroglancer view is not ready yet', 'error'); return; } try { await f(t); } catch (e) { banner.log('trace: ' + (e.message || e), 'quiet'); tell(`${String(e.message || e).replace(/^./, (c) => c.toUpperCase())}${/[.!?]$/.test(e.message || e) ? '' : '.'}`, 'error'); } };
$('trace-task').onchange = () => { fillTraceCls(); showLabel(); syncTrace(); };
for (const id of ['trace-on', 'trace-tool', 'trace-fill', 'trace-cls', 'trace-mode', 'trace-simplify', 'trace-smooth']) $(id).onchange = () => { $('trace-edit').hidden = $('trace-tool').value !== 'edit'; showLabel(); syncTrace(); };
// shape editing (#147): the buttons act on the selected shape (the pointer gestures are in the frame, packages/app/site/trace-ui.js)
const traceEdit = (op) => traceDo(async (t) => { const s = t.selection(); if (!s) throw new Error('select a shape first (Select, then click it on its plane)'); await t.edit(s.id, typeof op === 'function' ? op(s, t) : op); });
$('trace-del-vertex').onclick = () => traceEdit((s) => { if (s.vertex === null) throw new Error('click a point of the selected shape first'); return { op: 'delete', i: s.vertex }; });
$('trace-simplify-shape').onclick = () => traceEdit({ op: 'simplify', tol: +$('trace-edit-tol').value });
$('trace-relabel').onclick = () => traceEdit(() => ({ op: 'label', label: currentLabel() }));
$('trace-toggle-closed').onclick = () => traceEdit((s, t) => { const sh = t.shapes().find((x) => x.id === s.id); return sh && sh.closed ? { op: 'open' } : { op: 'close', fill: false }; });
$('trace-annotator').onchange = () => { try { sessionStorage.setItem('hw-annotator', $('trace-annotator').value.trim()); } catch (e) { /* private mode */ } syncTrace(); };
$('trace-undo').onclick = () => traceDo((t) => t.undo());
$('trace-redo').onclick = () => traceDo((t) => t.redo());
$('trace-polylines').onclick = () => traceDo((t) => t.fillPolylines());
$('trace-clear').onclick = () => traceDo((t) => { if (window.confirm('Clear all shapes and labels in this view? This cannot be undone. Save them first to keep them.')) t.clear(); });
// The first save or export of shapes without a name asks for one: a shape by "anonymous" is worth less later. It may stay empty. False: do not save.
let nameAsked = false;
async function askName(t) {
  if (nameAsked || traceOpts().annotator !== 'anonymous' || !t || !t.unsigned || !t.unsigned()) return true;
  const d = $('who'); if (d.open) return false; d.returnValue = ''; $('who-name').value = ''; d.showModal(); $('who-name').focus();
  await new Promise((r) => { d.onclose = () => { if (!d.open) r(); }; }); if (d.returnValue !== 'save') return false;
  nameAsked = true; const name = $('who-name').value.trim();
  if (name) { $('trace-annotator').value = name; $('trace-annotator').onchange(); t.sign(name); }
  return true;
}
$('who-cancel').onclick = () => $('who').close('');
$('who').firstElementChild.onsubmit = (e) => { e.preventDefault(); $('who').close('save'); };   // here, not after the event: the page gives the caret back with it
// A name typed for a shape is free text, and may be the name of a person. It is said before it leaves the page (issue #76): once for each
// name and way out, a project file or a link. A label file says all that it holds each time.
const saidNames = { file: new Set(), link: new Set() };
let saidComments = false;                                                         // the texts of comments (#462): said once, before the first file that holds some
const newNames = (way, names) => names.some((n) => !saidNames[way].has(n));
const nowSaid = (way, names) => { for (const n of names) saidNames[way].add(n); };
/** until the shapes that the redraw brings are here, after a reload (#531) or beside what the person drew first (#568), at most `limit` ms. Those that
 *  wait for the approval, or that nothing brings, are not waited for: the question about them comes at once. Throws when another image opens meanwhile */
async function shapesBack(limit = 60000) {
  const t = traceApi(), n = (t && t.coming) || 0; if (!n) return;
  const text = `Waiting for ${n === 1 ? 'the shape that is' : `the ${n} shapes that are`} not drawn again yet …`; tell(text, '', '', limit);
  for (const end = Date.now() + limit; traceApi() === t && t.coming && Date.now() < end;) await sleep(250);
  if ($('told').textContent === text) tell('');
  if (traceApi() !== t) throw new Error('another image was opened meanwhile');   // the file would be made of the view that went
}
let notHere = null;                                                              // what was not saved and did not come back into the view `t` (#568): { t, kept: the browser has it }
/** the viewer's page was loaded again alone, and its image is not back: what the page says */
async function stillOut() {
  const f = frameAgain; f.said = true; const kept = f.draft && (await drafts.whole());
  return `the image is not back yet${f.shapes ? ', so your shapes are not in the list' : ''}. If it stays away, reload the page.${kept ? ' Your unsaved work is kept in this browser.' : ''}`;
}
/** Before the shapes are saved, or a file goes to them: they may be about to come back, with the viewer's page (#568) or as unsaved work that this
 *  browser kept (#492), or to be redrawn. Throws when the first do not come. The unsaved work has 10 seconds; then askAway names it */
async function shapesHere() {
  for (const from = Date.now(); frameAgain && Date.now() - from < 20000;) { frameAgain.asked = true; await new Promise((r) => setTimeout(r, 100)); }
  if (frameAgain) throw new Error(await stillOut());
  const out = () => { const t = traceApi(); meet(t); return !!t && offer.t === t && !offer.late && (!drafts.looked || !!offer.waits); }, text = 'Waiting for your unsaved work…';
  if (out()) { fileWaits = true; tell(text, '', '', 10000); for (const from = Date.now(); out() && Date.now() - from < 10000;) await new Promise((r) => setTimeout(r, 100)); fileWaits = false; if ($('told').textContent === text) tell(''); }
  if (!(offer && offer.waits && offer.t === traceApi())) await shapesBack();     // else both wait for the image
}
const KEEP_THEM = { ask: 'To keep them, approve them in the bar above before you save.', soon: 'They are still being drawn: wait until they are in the list, and save then.', lost: 'To keep them, reload the page. If they are still not in the list, keep the link or the file that has them.', stay: 'The page can show them only as outlines. To keep them, keep the link or the file that has them.' };
let fileWaits = false;                                                           // a file is made, and waits for unsaved work: this may come back now
/** before a file is made: what the last one has and this page does not, since a reload (#506), and `also` (#526), and outlines without
 *  their shape (#580), and for a project file what was saved on other images (#566), but for those of `inFile`. False: do not save */
async function askAway(also = '', inFile = null) {
  await shapesHere(); const t = traceApi(), away = t && t.away(true), work = notHere && notHere.t === t, o = offer && offer.t === t ? offer : {}, d = o.waits || o.older, { shapes: only = 0, how } = (t && t.notListed) || {};
  const kept = d ? `Shapes or comments from ${draftTime(d.at)} that you had not saved are not back yet${o.waits ? ': they wait for the image' : ''}` : !drafts.looked && 'This browser has not said yet whether it has shapes or comments that you had not saved';
  const waits = away && t.waiting && !t.awayKinds(true);                           // they only wait for an approval (#531)
  const text = [also, kept, work && 'Shapes or comments that you had not saved could not be brought back', away, only && `This view shows ${only} shape${only === 1 ? ' that is' : 's that are'} not in the list of shapes`].filter(Boolean).join('. ');
  const others = savedShapes.leftOut(t && t.asset, inFile, imageNamed); if (!text && !others) return true;
  const r = await askChoice({ doc: document, id: 'away-dialog', title: 'Save without them?', intro: `${text || others}.`, lines: [...(text ? ['The new file will not have them.'] : []), ...(d ? ['What you had not saved is still kept in this browser. The page brings it back later, or asks about it in Annotate.'] : []), ...(work && notHere.kept ? ['What you had not saved is still kept in this browser: reload the page, and choose "Bring it back".'] : []), ...(waits ? [KEEP_THEM.ask] : away ? ['To keep them, open the saved file again before you go on. Do not write over it.'] : []), ...(only && !(waits && how === 'ask') ? [KEEP_THEM[how]] : []), ...(others ? [...(text ? [`${others}.`] : []), `${text ? 'What is on other images is' : 'They are'} in the file or link that you saved or opened before. Do not write over that file.`] : [])],
    buttons: [{ id: 'cancel', label: 'Do not save', primary: true }, { id: 'save', label: 'Save without them' }] });
  if (r.button !== 'save') { shutAway = null; return false; }
  notHere = null; return true;
}
/** says what the reload could not bring back, until the person closes it (shutAway: in this view), or it is here. After "Do not save" it is said again */
let shutAway = null;
function sayAway(t) {
  const text = t.away(), said = failure && failure.away;
  if (!text) { if (said) { failure = null; if ($('told').dataset.kind === 'error' && !$('told').hasAttribute('data-keep')) tell(''); } return; }
  const full = `${text}. ${t.waiting ? 'Approve them there, or open the file again' : 'Open the file again'} to have them.`; if (t !== shutAway && (!failure || (said && failure.text !== full))) { failure = { text: full, close: () => { shutAway = t; }, away: true, act: ['Load project', () => $('proj-load').click()] }; if ($('told').hidden || ($('told').dataset.kind !== 'back' && !$('told').hasAttribute('data-keep'))) tell(''); }
}
/** before a project file is made of these label documents; false: do not save */
async function sayNames(texts) {
  const docs = texts.map((t) => JSON.parse(t)), names = docs.flatMap((d) => typedNames(d)), talk = commentsLine(docs); if (!newNames('file', names) && (saidComments || !talk)) return true;
  const r = await askChoice({ doc: document, id: 'names-dialog', title: 'Save project', intro: 'The file carries:', lines: [...(names.length ? [namesLine(names)] : []), ...(talk ? [talk] : [])],
    buttons: [{ id: 'save', label: 'Save', primary: true }, { id: 'cancel', label: 'Cancel' }], note: `They are in the file also without "include names", which leaves out only who wrote them.${names.length ? ' Clear a name in the box of its shape to leave it out.' : ''}${talk ? ' Delete a comment, or remove its earlier text, to leave it out.' : ''}` });
  if (r.button !== 'save') return false;
  nowSaid('file', names); if (talk) saidComments = true; return true;
}
// Before a label file is written, say what it records (the labels, the annotator name and the export time, provenance that came with
// loaded labels) and offer to omit the current name (issue #76). "Omit my current name" writes the file exported with the panel's
// name replaced by "anonymous" (the provenance it adds, and the author of the shapes drawn here under that name); the names still
// in that file (loaded labels and what was merged into them: provenance annotators, notes, params.exported_annotator, version and
// history authors, the authors of loaded shapes and who edited them) are listed, read from that very file. It is not a de-identified
// export (#121, #129): records that came with loaded labels pass through untouched.
$('trace-export').onclick = () => traceDo(async (t) => {
  await shapesDone(hook(), (m) => banner.log('trace: ' + m), 'file');
  if (!(await askAway()) || !(await askName(traceApi() || t))) { banner.log('trace: export canceled'); return; }
  const since = new Date(Date.now() - 1000).toISOString(), who = traceOpts().annotator;
  const done = savePoint(hook(), false);                                         // the labels as exported, for the question about unsaved work (#249)
  const named = who !== 'anonymous', file = await project.labelFile(hook(), named), { omitted } = file;
  let text = file.named;
  const { more } = file, zip = more.length > 0, begun = JSON.parse(text), of = (d) => `on the ${d.called}`, told = (d) => describeLabelExport(d, since, new Date().toISOString());
  // one file for each image: a program that reads one gets the shapes of one image (#461)
  const lines = zip ? [`${more.length + 1} label files in a ZIP, one for each image`, ...told(begun).map((l) => `on this image: ${l}`), ...more.flatMap((d) => told(JSON.parse(d.text)).map((l) => `${of(d)}: ${l}`))] : told(begun);
  const kept = describeKeptNames(JSON.parse(omitted), who); for (const d of more) {
    const q = describeKeptNames(JSON.parse(d.omitted), who), last = q.lines.pop(); if (!last) continue;   // its last line is the same for each file
    if (kept.lines.length) kept.lines.pop(); else kept.intro = q.intro; kept.lines.push(...q.lines.map((l) => `${of(d)}: ${l}`), last);
  }
  for (const x of [text, ...more.map((d) => d.text)]) { const big = wontOpen({ labelBytes: labelDocBytes(JSON.parse(x)), json: x.length }); if (big) lines.unshift(big); }   // exported all the same
  const r = await askChoice({ doc: document, id: 'export-dialog', title: 'Export labels', intro: 'The file records:', lines: [...lines, ...(current && current.image && (current.image.planes || []).some((p) => p.pixel) ? ['lengths in pixels: the images have different pixel sizes, which this file does not hold (a project file does)'] : [])],
    sections: [{ id: 'kept', ...kept }],
    buttons: [{ id: 'named', label: named ? `Export as "${who}"` : 'Export', primary: true }, ...(named ? [{ id: 'omit', label: 'Omit my current name' }] : []), { id: 'cancel', label: 'Cancel' }],
    note: 'The annotator name is the one typed in this panel (not verified). It is kept for this tab only, not stored in the browser.' });
  if (!r.button || r.button === 'cancel') { banner.log('trace: export canceled'); return; }
  if (r.button === 'omit') text = omitted;
  const a = document.createElement('a');
  const when = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-'), bytes = (x) => new TextEncoder().encode(x);
  // named by what the picture is: the names in a project can be any
  const sideNames = more.map((d, i) => { const k = more.slice(0, i).filter((q) => q.role === d.role).length; return `labels-trace-${d.role}${k ? `-${k + 1}` : ''}.json`; });
  const out = zip ? writeZip([{ name: 'labels-trace.json', data: bytes(text) }, ...more.map((d, i) => ({ name: sideNames[i], data: bytes(r.button === 'omit' ? d.omitted : d.text) }))], new Date()) : bytes(text);
  a.href = URL.createObjectURL(new Blob([out], { type: zip ? 'application/zip' : 'application/json' })); a.download = `labels-trace-${when}.${zip ? 'zip' : 'json'}`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  done(); file.written(); banner.log(`trace: exported ${(out.length / 1024).toFixed(1)} KB of label JSON (docs/labels/SCHEMA.md)${r.button === 'omit' ? ' without the current name' : ''}`);
});
$('trace-comments').onchange = () => { const f = $('trace-comments').files[0]; $('trace-comments').value = ''; if (f) project.addComments(f); };
$('trace-load').onchange = () => { const f = $('trace-load').files[0]; $('trace-load').value = ''; if (f) project.loadLabels(f); };   // what is wrong is said in every mode (#357)
// ---- labels from a list, an ontology or free text (issue #148). The picker searches recent labels, the label set's list (its
// class palette) and ontology terms (UBERON, CL) from the EBI Ontology Lookup Service, fetched from this page (its CSP
// connect-src allows www.ebi.ac.uk) and cached in localStorage; free text is the fallback. Suggestions are built with
// createElement / textContent only: label text can come from the ontology service, from links and from what people type.
const LISTS = Object.fromEntries(paletteLists(TRACE_TASKS, (c) => CLASS_NAMES[c] || String(c)).map((l) => [l.id, l]));
const RECENT_KEY = 'hw-recent-labels', OLS_KEY = 'hw-ols-cache-v1', OLS_TTL = 7 * 864e5, OLS_MAX = 100;
const kept = { get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode or full */ } } };
let picked = null;                                                               // an ontology term or free text (null: the selected class's list item)
const pickedLabel = () => (picked ? { ...picked, class: +$('trace-cls').value } : null);
const classLabel = (c) => itemLabel($('trace-task').value, { text: CLASS_NAMES[c] || String(c), class: c }), currentLabel = () => pickedLabel() || classLabel(+$('trace-cls').value);
function showLabel() {
  const l = currentLabel(), el = $('trace-label-current'); el.replaceChildren();
  const b = document.createElement('span'); b.className = 'label-badge'; b.textContent = sourceBadge(l);
  el.append('New shapes: ', b, ' ' + (l.source === 'list' ? l.text.replace(/_/g, ' ') : l.text) + (l.term ? ` (${l.term}${l.version ? ', release ' + l.version : ''})` : '') + (l.source === 'list' ? '' : `; class ${CLS_NAME[l.class] || l.class}`));
  // typed text is a label only once it is chosen: said when the person goes on without choosing (#285)
  const typed = $('trace-label-q').value.trim(); if (typed && document.activeElement !== $('trace-label-q')) el.append(`. "${typed.slice(0, 80)}" is typed but not chosen: press Enter in the box, or pick a line`);
  $('trace-label-reset').disabled = !picked;
}
const olsCache = () => { const c = kept.get(OLS_KEY, {}); return { q: c && typeof c.q === 'object' && c.q ? c.q : {}, v: c && typeof c.v === 'object' && c.v ? c.v : {} }; };
const olsFetch = async (url, signal) => { const r = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer', headers: { accept: 'application/json' } }); if (!r.ok) throw new Error(`the ontology service answered ${r.status}`); return r.json(); };
async function olsVersions(onts, signal) {                                       // ontology id -> its release, cached for OLS_TTL
  const c = olsCache(), out = {};
  await Promise.all(onts.map(async (o) => {
    const hit = c.v[o]; if (hit && Date.now() - hit.at < OLS_TTL && typeof hit.version === 'string') { out[o] = hit.version; return; }
    try { const v = olsVersion(await olsFetch(olsOntologyUrl(o), signal)); if (v) { out[o] = v; c.v[o] = { at: Date.now(), version: v }; } } catch (e) { if (hit && typeof hit.version === 'string') out[o] = hit.version; }
  }));
  const now = olsCache(); kept.set(OLS_KEY, { q: now.q, v: { ...now.v, ...c.v } }); return out;
}
async function olsSearch(q, onts, signal) {                                      // terms for a query, cached for OLS_TTL (only the parsed terms are kept)
  const key = `${onts.join(',')}|${q.trim().toLowerCase()}`, c = olsCache(), hit = c.q[key];
  if (hit && Date.now() - hit.at < OLS_TTL && Array.isArray(hit.docs)) return parseOlsSearch({ response: { docs: hit.docs } }, onts);
  const hits = parseOlsSearch(await olsFetch(olsSearchUrl(q, onts), signal), onts);
  c.q[key] = { at: Date.now(), docs: hits.map((h) => ({ obo_id: h.term, iri: h.iri, label: h.text, ontology_name: h.ontology })) };
  const keys = Object.keys(c.q).sort((a, b) => c.q[b].at - c.q[a].at); for (const k of keys.slice(OLS_MAX)) delete c.q[k];
  kept.set(OLS_KEY, c); return hits;
}
let labelQuery = null, labelTimer = 0, suggestions = [];
function renderSuggestions(list) {
  suggestions = list; const ul = $('trace-label-results'); ul.replaceChildren();
  for (const [i, s] of list.entries()) {
    const li = document.createElement('li'), b = document.createElement('button'), badge = document.createElement('span'), text = document.createElement('span');
    b.type = 'button'; b.dataset.i = String(i); b.dataset.kind = s.kind;
    badge.className = 'label-badge'; badge.textContent = s.kind === 'recent' ? 'recent ' + sourceBadge(s.label) : s.kind === 'text' ? 'free text' : sourceBadge(s.label);
    text.textContent = s.label.text; b.append(badge, text);
    if (s.label.term) { const t = document.createElement('span'); t.className = 'label-term'; t.textContent = s.label.term; b.append(t); }
    b.onclick = () => chooseLabel(s.label); li.append(b); ul.append(li);
  }
}
function updateSuggestions() {
  const q = $('trace-label-q').value, onts = $('trace-label-ont').value.split(',').filter(Boolean), recent = cleanLabels(kept.get(RECENT_KEY, [])), list = LISTS[$('trace-task').value] || null;
  renderSuggestions(document.activeElement === $('trace-label-q') || q ? suggestLabels(q, { recent, list }) : []);
  if (labelQuery) labelQuery.abort(); clearTimeout(labelTimer);
  if (!onts.length || q.trim().length < 2) { $('trace-label-status').textContent = onts.length ? 'Type two or more letters to search the ontologies.' : 'Ontology search is off: recent labels, the class list and free text only.'; return; }
  const ctl = new AbortController(); labelQuery = ctl;
  labelTimer = setTimeout(async () => {
    $('trace-label-status').textContent = `Searching ${onts.map((o) => o.toUpperCase()).join(' and ')}...`;
    try {
      const [hits, versions] = await Promise.all([olsSearch(q, onts, ctl.signal), olsVersions(onts, ctl.signal)]);
      if (ctl.signal.aborted) return;
      renderSuggestions(suggestLabels(q, { recent, list, hits, versions }));
      $('trace-label-status').textContent = `${hits.length} ontology term${hits.length === 1 ? '' : 's'} (EBI Ontology Lookup Service${Object.keys(versions).length ? '; releases ' + Object.entries(versions).map(([o, v]) => `${o.toUpperCase()} ${v}`).join(', ') : ''}).`;
    } catch (e) { if (!ctl.signal.aborted) $('trace-label-status').textContent = `Ontology search unavailable (${e.message || e}); recent labels, the class list and free text still work.`; }
  }, 250);
}
/** a class takes the place of a label that was typed: Undo brings that label back as it was, before it takes a shape back */
function dropPicked() {
  if (!picked) return;
  const now = () => [$('trace-task').value, $('trace-cls').value, picked], was = now(), t = traceApi(), typed = `"${picked.text.slice(0, 80)}"`; let then;
  const put = ([task, cls, l]) => {
    picked = l; if ($('trace-task').value !== task) { $('trace-task').value = task; $('trace-task').dispatchEvent(new Event('change')); }
    $('trace-cls').value = cls; $('trace-cls').dispatchEvent(new Event('change'));
  };
  const said = () => tell(`The label is now ${currentLabel().text.replace(/_/g, ' ')}, not ${typed}.`, 'undo');
  picked = null; if (!t) return;
  t.aside({ undo: () => { then = now(); put(was); tell(`The label is ${typed} again.`); }, redo: () => { put(then); said(); } }); queueMicrotask(said);   // the class is set by then
}
function chooseLabel(l) {
  if (l.source === 'list') {                                                     // a list item: its label set and class
    dropPicked();
    if (LISTS[l.list] && $('trace-task').value !== l.list) { $('trace-task').value = l.list; fillTraceCls(); }
    if ([...$('trace-cls').options].some((o) => +o.value === l.class)) $('trace-cls').value = String(l.class);
  } else { picked = { ...l }; delete picked.class; const t = traceApi(); if (t) t.aside(null); }   // its class is the selected one
  kept.set(RECENT_KEY, pushRecent(kept.get(RECENT_KEY, []), currentLabel()));
  $('trace-label-q').value = ''; renderSuggestions([]); showLabel(); syncTrace();
  $('trace-label-status').textContent = `Label for new shapes: ${currentLabel().text}.`;
}
$('trace-label-q').oninput = updateSuggestions;
$('trace-label-q').onfocus = updateSuggestions;
$('trace-label-q').onblur = () => setTimeout(showLabel, 200);                   // after a click on a suggestion has chosen it
$('trace-label-q').onkeydown = (ev) => { if (ev.key === 'Enter' && suggestions.length) { ev.preventDefault(); chooseLabel(suggestions[0].label); } else if (ev.key === 'Escape') { $('trace-label-q').value = ''; renderSuggestions([]); $('trace-label-q').blur(); } };
$('trace-label-ont').onchange = updateSuggestions;
$('trace-label-reset').onclick = () => { dropPicked(); showLabel(); syncTrace(); };
showLabel();
// Annotate's settings in a project file (issue #253): the label set, class and stroke as the tracing controls hold them, fill,
// simplification, smoothing, edit tolerance, the label for new shapes, the ontologies searched, and the shapes hidden in the list of
// annotations (not the tool: Annotate always opens with Select). Loading checks them (project.js, readAnnotateSettings) and applies
// what this page accepts.
function annotateSettings() {
  const t = traceApi(), hidden = t && t.regions ? [...t.regions(), ...t.groups()].filter((r) => r.hidden).map((r) => r.id) : [];
  return { task: $('trace-task').value, cls: +$('trace-cls').value, stroke: $('trace-mode').value, fill: $('trace-fill').checked,
    simplify: +$('trace-simplify').value, smooth: +$('trace-smooth').value, edit_tol: +$('trace-edit-tol').value, label: picked ? { ...picked } : null,
    ontologies: $('trace-label-ont').value, hidden };
}
/** a project file's `ui`: a link's, plus Annotate's settings (links never carry or apply those: applyUi runs for links too) */
const projectUi = () => { const u = uiState(); return { ...u, annotate: { ...(u.annotate || {}), ...annotateSettings() } }; };
function applyAnnotateSettings(raw) {
  const an = readAnnotateSettings(raw).settings;
  const pick = (id, v) => { if (v === undefined || ![...$(id).options].some((o) => o.value === String(v))) return false; $(id).value = String(v); return true; };
  if (!Object.keys(an).length) return;
  if (pick('trace-task', an.task)) fillTraceCls();
  for (const [id, k] of [['trace-cls', 'cls'], ['trace-mode', 'stroke'], ['trace-simplify', 'simplify'], ['trace-smooth', 'smooth'], ['trace-edit-tol', 'edit_tol'], ['trace-label-ont', 'ontologies']]) pick(id, an[k]);
  if (an.fill !== undefined) $('trace-fill').checked = an.fill;
  if (an.label !== undefined) { picked = an.label ? { ...an.label } : null; if (picked) delete picked.class; }   // its class is the selected one
  if (window.__modes && window.__modes.restoreAnnotate) window.__modes.restoreAnnotate(raw);
  showLabel(); syncTrace();
}

// ---- the list of annotations (issue #149) is the right panel of Annotate (packages/app/src/modes/annotate-panel.ts); this is what it asks of the page
/** the stain a shape was drawn on: of its image in a stack, else of the slab on screen */
const stainOf = (r) => { const im = current && current.image; return im ? (r.axis === 'z' && im.planes && im.planes[r.plane] && im.planes[r.plane].contrast) || '' : (current && current.at.stain) || ''; };
const goToShape = (r) => traceDo(async (tt) => {
  const sets = hook().sets, now = r.on && tt.regions().find((q) => q.id === r.id); if (now && !now.here && sets && sets.on && !tt.hold('')) { const role = r.view, i = sets.info().set.views.findIndex((v) => v.show.includes(role)); if (i >= 0) sets.setActive(i); else if (sets.info().set.views.length < 4) sets.add([role]); }   // the view with that picture, where it is closed or one is shown at a time
  if (tt.hold()) return;                                                         // a shape is being drawn: the plane stays
  if (window.__modes) window.__modes.lookAlong(r.axis); tt.goTo(r.id); tt.choose(r.id);
});
function listNow() { const m = window.__modes; if (m && m.panel) m.panel(); }
setInterval(listNow, 500);
// buttons for a shape that is placed point by point with a finger or a pen: there is no Enter, Backspace or Esc
function draftBar(t) { const i = t.info(); $('draft').hidden = !(i.placing && i.byHand); $('draft').classList.toggle('up', i.low); $('draft-finish').disabled = !i.ready; }
for (const [id, key] of [['draft-finish', 'Enter'], ['draft-back', 'Backspace'], ['draft-cancel', 'Escape']]) $(id).onclick = () => { const t = traceApi(); if (t) { t.draftPress(key); draftBar(t); } };
let traceHook = null, renewed = 0;                                               // renewed: up to where the view that this tab keeps is new enough (trace.renew)
// ---- unsaved work stays in this browser (#492): a page that goes without a question, as on a tablet, loses nothing. After a reload it is back at
// once. Any other time the person is asked, in Annotate, as the image may be open for something else, or by somebody else
const draftOf = (t) => { const d = t && current && t.draft(); return d ? { ...d, state: { ...d.state, sets: project.otherSets(hook()) }, name: nameOf(current.at), ...(isLocal(current.image) ? {} : { open: current.image ? { image: specOf(current.image) } : { at: current.at } }) } : null; };
const drafts = new Drafts({
  same: madeHere,
  mark: () => { const t = frameAgain || traceApi(); return t ? t.draftMark : ''; }, now: () => { const t = traceApi(), f = frameAgain; return f ? { ...f.draftNow, making: f.draftNow.making || goesOn(t) } : t ? t.draftNow : { asset: null, unsaved: false, making: false }; }, take: () => (frameAgain ? frameAgain.draft : draftOf(traceApi())), kept: keepView,
  failed: () => tell('This browser has no room to keep your unsaved work. Save the project before you leave the page.', 'error', '', 15000),
  touched: () => { const t = traceApi(); return !!t && t.touched; },
  unsure: () => { if (!unsure) tell('This browser keeps more unsaved work on this image, and does not say whether it is open in another tab. So the page does not offer it.', 'error', '', 15000); unsure = true; },
});
let unsure = false;
forgetDeleted();                                                                 // in every open page: deleted work goes after its 10 minutes
for (const e of ['beforeunload', 'pagehide']) window.addEventListener(e, () => void drafts.leave());   // while the browser asks there is time to write
for (const e of ['pagehide', 'pageshow']) window.addEventListener(e, () => { drafts.gone = e === 'pagehide'; });   // after the last leave()
document.addEventListener('visibilitychange', () => { if (document.hidden) void drafts.leave(); });
// What a tab keeps, and who writes it: (1) the note in sessionStorage, at each change: which entry has its unsaved work, and up to which change;
// (2) that entry in IndexedDB, 0.4 s after a change and when the page goes; (3) the view with what was last saved (keepView), after a save, with
// each entry and when the page goes. After a reload the page starts from (3), and (2) takes its place. None is replaced before it was brought back.
let offer = null;                                                                // the view that may get a draft: { t, at: `opens`, first: the page started with it, own, asks: it is looked for, or done,
//                                                                                  part: the draft whose last change may be missing, lost: a change went with the viewer's page, waits: the draft that comes once the image has answered, late: that, or
//                                                                                  the browser's answer, takes long, and the page says so, older: the draft of this tab that did not come back and is not asked about yet }
const hasShapes = (o) => o.t.info().edits > 0 || (hook().core.state().layers || []).some((l) => l.type === 'annotation' && (l.annotations || []).some((a) => /^trace-/.test(a.id || '')));
/** a shape is being drawn or made */
const goesOn = (t) => !!t && (t.draftNow.making || t.info().drawing);
/** the image of the view, once it can take unsaved work */
const readyFor = (o) => { const h = hook(); return h && h.ready && current && !(window.__project && window.__project.busy && !fileWaits && !(frameAgain && frameAgain.asked)) && window.__modes && window.__modes.mode && startOver && h.core.layerSourceUrls().length ? o.t.asset : null; };
/** says `text` when that takes longer than 10 seconds, until it is over */
async function slowly(o, text, wait) {
  o.late = false; const timer = setTimeout(() => { o.late = true; if (traceApi() === o.t) tell(text, 'error', '', -1); }, 10000);
  try { return await wait; } finally { clearTimeout(timer); if (traceApi() === o.t && $('told').textContent.startsWith(text)) tell(''); }
}
/** Brings it back, once the image has answered. What the person does until then goes first: null, and the draft is still kept. False: it was not possible */
async function bringBack(o, d, own) {
  const did = o.t.did, may = () => { const ok = traceApi() === o.t && (own ? !o.t.touched : o.t.did === did); if (ok) drafts.hold(); return ok; }; o.waits = d;
  try { if (!(await slowly(o, `Your unsaved work from ${draftTime(d.at)} is not back yet: it waits for the image. It is still kept in this browser.`, o.t.takeDraft(d.state, own, may, d.asset)))) return null; drafts.adopt(d, !own); notHere = null; return true; }
  catch (e) { if (traceApi() !== o.t) return null; drafts.settle(); banner.log('draft: ' + (e.message || e), 'error'); tell(`The unsaved work from ${draftTime(d.at)} could not be brought back: ${e.message || e}. It is still kept in this browser.`, 'error'); return false; }
  finally { o.waits = null; }
}
const LOST = 'The last change before the reload was not saved, and could not be brought back.';
const backText = (o, d) => `Your unsaved work from ${draftTime(d.at)} is back${o.part === d.id ? ', but the last change before the reload may be missing. Check the shapes before you save' : ''}.`;
const NO_ANSWER = 'This browser has not said yet whether it has unsaved work of yours. Save the project before you leave the page.';
/** the work of this tab from before the reload. The page writes nothing until this is through, or the person has changed something */
async function ownDraft(o) {
  drafts.changed(); const asset = readyFor(o); if (drafts.looked || o.asks || !asset) return; o.asks = true;
  const k = o.first ? await slowly(o, NO_ANSWER, drafts.own(asset)) : null, d = k && k.draft;
  if (traceApi() !== o.t) return;                                                // another image: the next view settles it
  let back = false; if (d && !drafts.settled && o.t.asLoaded && (from.again ? opens === firstView : !hasShapes(o))) back = await bringBack(o, d, true);
  if (traceApi() !== o.t) return;
  if (d && (!k.whole || (back && o.lost))) o.part = d.id;                         // also when it is asked about later
  o.own = back; o.older = back ? null : d; if (back) tell(backText(o, d), 'back');
  else { drafts.settle(); if (k && k.deleted) tell('Your unsaved work on this image was deleted in another tab.', 'error', '', -1); else if (k && !d) tell(k.elsewhere ? 'Your unsaved work on this image is open in another tab.' : LOST, 'error', '', k.elsewhere ? 15000 : -1); }
  o.asks = false;
}
// ---- saved shapes come back when their image opens again on this page (#539): packages/app/src/saved-shapes.ts
/** the view goes: keeps the shapes of its image as they were last saved */
function parkSaved() {
  try {
    if (failure && failure.away) { failure = null; tell(''); }                    // of the image that goes
    const t = current && traceApi(); if (t && offer && offer.t === t && offer.back) savedShapes.park(hook());   // else what waited for this view was not brought back yet: it stays
  } catch (e) { banner.log('saved shapes: ' + (e.message || e), 'quiet'); }
}
/** The view that the tab kept did not come up at the start, as without a network (#527), and now its image is open: it is opened with that view */
let startUp = false;
function openKept(o, asset) {
  if (opens === firstView) startUp = true;
  if (startUp || !from.again || !shared || !shared.ng || plainView !== opens || hasShapes(o) || !talkBack || (talkBack.asset !== asset && !madeHere(talkBack.asset, asset))) return false;
  startUp = true; offer = null; const shown = ui.image ? openSpec(ui.image, shared.ng, 'link', ui.views) : open(rebase(shared.ng)); firstView = opens;
  shown.then(() => { if (current && current.image && firstView === opens) { current.corrected = !!from.again.corrected; current.aligned = !!from.again.aligned; } }, () => {}); return true;
}
async function backSaved(o) {
  const asset = readyFor(o), f = frameAgain; if (o.asks || !asset || (f && (infoHook !== hook() || o.t.info().drawing))) return; o.asks = true; let why = '';
  const again = f && { now: f.draft && f.draft.asset === asset ? { ...f.draft.state, sets: 0 } : null };   // sets: this page has them yet
  const did = o.t.did, how = await savedShapes.back(hook(), asset, { again, plain: plainView === opens && !o.own, empty: f ? o.t.untouched : !hasShapes(o), still: () => traceApi() === o.t, may: f ? undefined : () => o.t.did === did, kept: keepView, failed: (e) => { why = `: ${e.message || e}`; banner.log('saved shapes' + why, 'error'); } });   // own: the unsaved work of this tab came back, and the saved shapes with it
  const left = f && f.draft && how !== 'back' && traceApi() === o.t, kept = left && (await drafts.setAside());
  if (traceApi() !== o.t) return;
  if (f) { frameAgain = null; if (/^The image is not back yet/.test($('told').textContent)) tell(''); savedNotes = { hook: hook(), has: f.notes || savedNotes.has }; if (how !== 'missing' && shutAway === f.t) shutAway = o.t; notHere = left ? { t: o.t, kept } : null; if (how === 'back' && f.draft) drafts.same(); else drafts.changed(); keepView(); }
  if (left) tell(`The unsaved work on this image could not be brought back${why}.${kept ? ' It is still kept in this browser.' : ''}`, 'error'); else if ((f && f.lost) || (o.lost && !o.own)) tell(LOST, 'error', '', -1);
  if (how === 'missing') sayAway(o.t);
  o.back = true; o.asks = o.lost = false;
}
/** The viewer's page goes, and its view stays: it is loaded again. What waited for it still waits. trace-ui.js calls this from there, also before
 *  this page has met it (meet) */
window.__frameGoes = (e, t) => {
  if (e.persisted || pageGoes || !current || t !== traceApi()) return;
  meet(t); if (offer.at !== opens) return; const h = hook(); drafts.changed();
  if (frameAgain) { frameAgain.lost = frameAgain.lost || goesOn(t); return; }       // once more, before the shapes were back: what waits is the same
  try {
    const draft = draftOf(t); if (!offer.back && !(draft && drafts.settled)) { offer.lost = offer.lost || goesOn(t); return; }
    const u = t.unsaved(), had = { t, from: Date.now(), shapes: t.info().edits > 0, talk: JSON.parse(JSON.stringify(t.savedTalk())), draftMark: t.draftMark, draftNow: t.draftNow, draft, unsaved: u && { ...u, away: false }, away: t.awayKinds(), notes: savedNotes.hook === h ? savedNotes.has : null, numbers: t.numbers(), lost: goesOn(t) };
    keepView(); if (offer.back) savedShapes.park(h); frameAgain = had; void drafts.flush();
  } catch (err) { banner.log('saved shapes: ' + (err.message || err), 'error'); }
};
/** What other tabs left: each is asked about, in Annotate, the latest first, until one is brought back. Not while a shape is drawn, and not about work
 *  whose page may only be loading (#575): the page looks again later, and when that tab is back while the question is open, it closes */
async function offerDrafts(o) {
  const asset = readyFor(o), busy = () => window.__modes.mode !== 'annotate' || !!document.querySelector('dialog[open]') || o.t.info().drawing;
  if (o.asks || !asset || busy() || (o.more && !drafts.waits.now)) return; o.asks = true;
  if (!o.apart) { o.apart = true; for (const d of await drafts.waiting()) { const m = madeOn(d.asset, asset); if (m && m.filled.length) tell(`Unsaved work from ${draftTime(d.at)} was made on this image before, but ${filledText(m.filled)}. So its places do not hold, and it cannot be shown. It is still kept in this browser.`, 'error', '', -1); } }
  const no = (o.no ||= new Set()), d = (await drafts.find(asset)).find((x) => !no.has(x.id)); if (traceApi() !== o.t) return;   // no: "Not now"
  if (!d) { o.more = drafts.waits.more; o.asks = !o.more; return; }
  await drafts.flush(); if (traceApi() !== o.t) return; if (busy()) { o.asks = false; return; }   // so the page knows whether the work here is kept
  const here = hasShapes(o), when = draftTime(d.at), { unsaved: mine, making } = o.t.draftNow, full = mine && drafts.failing; if (o.older && o.older.id === d.id) o.older = null;
  let open = false, of = ''; const unwatch = drafts.watch(d.id, () => { open = true; document.getElementById('draft-dialog')?.close(); });
  const r = await askChoice({ doc: document, id: 'draft-dialog', title: 'Unsaved work on this image', intro: `This browser kept ${mine ? 'other ' : ''}work that was not saved to a file, from ${when}:`, lines: [`${d.count} changed shape${d.count === 1 ? '' : 's'} on ${d.name}`, ...(o.part === d.id ? ['The last change before the reload may be missing in it.'] : []), ...(here ? [`If you bring it back, it takes the place of the shapes that are here now.${mine && !full ? ' Your unsaved work here stays in this browser, and the page asks about it next time.' : ''}`] : []), ...(making ? ['A shape here is still being filled. It is lost if you bring this back now.'] : []), ...(full ? ['This browser has no room for your unsaved work here. It is lost if you bring this back before you save the project.'] : [])],
    buttons: [...(full ? [{ id: 'save', label: 'Save the project first', primary: true }] : []), { id: 'take', label: 'Bring it back', primary: !full }, { id: 'later', label: 'Not now' }, { id: 'delete', label: 'Delete it' }], focus: full ? 'save' : here || making ? 'later' : 'take', note: '"Not now" keeps it, and the page asks again next time.' });
  unwatch(); if (traceApi() !== o.t) return;
  if (open) tell('That unsaved work is open in its own tab again.');
  else if (r.button === 'save') await window.__project.save();                    // then it is asked about again
  else if (!['take', 'delete'].includes(r.button)) no.add(d.id);
  else if ((of = await drafts.claim(d)) !== 'ours') tell(of === 'open' ? 'This work is open in another tab now.' : 'This work is not there any more. It was brought back or deleted in another tab.', 'error');
  else if (r.button === 'delete') { if (await drafts.remove(d)) { notHere = null; await sayDeleted(d); } else { no.add(d.id); tell('The unsaved work could not be deleted. It is still kept in this browser.', 'error'); } }
  else { await drafts.flush(); const back = traceApi() === o.t ? await bringBack(o, d, false) : null; if (!back) drafts.release(d.id); if (back) tell(backText(o, d), '', '', o.part === d.id ? 15000 : undefined); if (back !== null) return; }   // null: the person did something here meanwhile, and is asked again
  o.asks = false;
}
/** "Delete it" was pressed: the page says what the browser still has, and for how long, and can remove that at once. It goes away by itself */
async function sayDeleted(d) {
  if (!(await drafts.stillKept(d))) { tell('The unsaved work was deleted.'); return; }
  tell(`Deleted. For ${Math.round(Drafts.deletedFor / 60000)} minutes, only the tab that it came from can bring it back.`, '', '', 12000);
  const b = document.createElement('button'); b.type = 'button'; b.id = 'told-forgood'; b.textContent = 'Delete for good now'; $('told').append(b);
  b.onclick = async () => {
    b.disabled = true; const r = await drafts.removeNow(d);
    tell({ gone: 'The unsaved work is deleted for good.', open: 'It was not deleted: the tab that it came from is open again and has it.', kept: 'The browser refused. The unsaved work is still kept for that time.' }[r], r === 'gone' ? '' : 'error');
  };
}
/** the same work while no image is open: what waits, and how its image opens. Annotate then asks about it, as above */
async function keptWork() {
  const waiting = await drafts.waiting();
  if (waiting.some((d) => !d.open)) await needStrips().catch(() => {});           // only work without its own way to open needs the list of strips
  return waiting.map(({ id, name, at, count, asset, open: how }) => {
    const slab = how ? how.at : assets.find((a) => a.zarr === asset.split('+')[0]), image = how && how.image;
    return { id, name, at, count, ...(image || slab ? { open: async () => { window.__modes.setMode('annotate'); if (image) return openSpec(image, null, 'link'); if (!subjects.length) await needStrips(); setPickers({ mode: 'slab', ...slab }); choose(); } } : {}) };
  });
}
/** a new Neuroglancer frame (another sample, a link): push the controls into it */
function meet(t) {
  if (t && t !== traceHook) { traceHook = t; syncTrace(); toldN = t.told.n; tell(''); t.fingers = () => !!window.__modes && ['annotate', 'review'].includes(window.__modes.mode); t.listen(() => { hear(t); listNow(); if (t.renew !== renewed && startOver) { renewed = t.renew; keepView(); } draftBar(t); drafts.changed(); }); renewed = t.renew;
    const same = offer && offer.at === opens ? offer : null; offer = { t, at: opens, first: offer === null || (!!same && same.first), asks: false, part: same && same.part, older: same && same.older, lost: !!same && same.lost }; }
}
setInterval(() => {
  const t = traceApi(); meet(t);
  if (t && !frameAgain) sayAway(t);
  const f = frameAgain; if (f && !f.said && Date.now() - f.from > 20000) void stillOut().then((text) => { if (frameAgain === f) tell(text.replace(/^t/, 'T'), 'error', '', -1); });
  if (t && offer && offer.t === t) { const ready = readyFor(offer);
    if (ready && openKept(offer, ready)) { /* it opens again */ } else if (!drafts.looked) ownDraft(offer); else { drafts.changed(); if (offer.back) offerDrafts(offer); else backSaved(offer); } }
  if (t) { $('trace-status').textContent = t.status.replace(/^trace: ./, (c) => c.slice(-1).toUpperCase()); $('trace-undo').disabled = !t.canUndo; $('trace-redo').disabled = !t.canRedo;
    const s = t.selection && t.selection(), sh = s && t.shapes().find((x) => x.id === s.id), at = sh && t.regions().find((r) => r.id === s.id);
    $('trace-selection').textContent = sh ? `${sh.vertices.length} points${s.vertex === null ? '' : `, point ${s.vertex + 1} chosen`}` : ''; }
}, 500);

// ---- Python the person did not type (issue #67): code that came with the view (a link's or a project file's Python layers, a project
// file's editor code) never runs or enters the editor by itself. A banner says it is there; the review panel (packages/app/site/review.js) shows it
// in full with the data it reads, and the person allows it on that data until reload, ignores it, or (editor code) puts it in the editor.
// Refused while the page is framed by another site. Layers of the view with data from other sites, custom shaders or more to compute than
// a view starts by itself wait in the same panel (issue #119, state-guard.js).
let viewSource = 'This view (a link or a project file)';                   // what carries the code, as main's prompt named it
/** origins of the pages framing this one (review.js), or 'another site' when only csp.js's check (FRAMED) sees one: approval is refused */
const framedBy = () => { const f = foreignAncestors(window); return f.length || !FRAMED ? f : ['another site']; };
const editorOffers = new Map();                                                   // sha256 -> { code, source, decision } offered for the Python editor
const review = installReviewPanel({
  doc: document, barBefore: $('app'), source: () => viewSource, framedBy: () => framedBy(),
  entries: () => {
    const h = hook(); let items = []; try { items = h && h.pyReview ? h.pyReview() : []; } catch (e) { /* the frame is starting */ }
    return [...items.map((it) => ({ key: it.key, sha256: it.sha256, code: it.code, scope: it.scope, decision: it.decision, kind: 'layers', layers: it.layers.map((l) => l.name) })),
      ...[...editorOffers].map(([sha256, o]) => ({ key: sha256, sha256, code: o.code, decision: o.decision, kind: 'editor', layers: [] }))];
  },
  run: async (keys) => {
    const h = hook(); if (!h || !h.approvePyCode) return 0;
    try { const n = await h.approvePyCode(keys); banner.log(`Python approved on its data until reload: regenerating ${n} layer(s)`); return n; } catch (e) { banner.log('Python not approved: ' + (e.message || e), 'error'); return 0; }
  },
  ignore: (keys) => { const h = hook(); const n = h && h.declinePyCode ? h.declinePyCode(keys) : 0; banner.log(`Python not approved: ${n} layer(s) stay empty and are left out of copied links`); },
  toEditor: (sha) => {
    const o = editorOffers.get(sha); if (!o || framedBy().length) return;
    o.decision = 'approved'; $('pycode').value = o.code; $('pycode').dataset.from = o.source; $('pypanel').open = true;
    delete $('pycode').dataset.demo; if (window.__modes) window.__modes.showCode();   // the drawer of Run in Annotate (#450)
    $('pyout').textContent = `Code from ${o.source}, put in the editor after your review (SHA-256 ${sha.slice(0, 16)}...). It has not been run.`;
  },
  discard: (sha) => { editorOffers.delete(sha); },
  consents: guard.entries, consent: guard.decide,
});
setInterval(() => review.refresh(), 1000);
/** code for the Python editor from a file (a project, later a peer): waits in the review panel; `source` reads "the project file x" */
function offerEditorCode(code, source) {
  editorOffers.set(sha256Hex(code), { code, source, decision: 'pending' }); viewSource = source[0].toUpperCase() + source.slice(1); review.refresh();
}

// deep link: #s=<shared view>, ?stain=YO&sample=98  (or #id=<zarr id>); a project file (packages/app/site/project-ui.js) is restored the same way
const from = window.__hwStart || location, otherLink = otherAddress(from.at ?? location.hash);                                        // the address; after a reload, what was on screen (#483, packages/app/src/again.ts)
const q = new URLSearchParams(from.search), hashS = hashValue(from.hash, 's'), hashId = hashValue(from.hash, 'id');   // each from its own part: a long link is read quickly (#369)
const linked = from.unread ? { view: null, problems: [from.unread] } : hashS !== null ? readLinkedView(hashS, from.again ? Infinity : undefined) : { view: null, problems: [] }, shared = linked.view;   // what of it can be read (issue #356)
// The comments of the shapes, after a reload (#506): an outline has none. A view that was kept before that cannot say whether there were any
const talkBack = !from.again ? null : from.again.talk !== undefined ? from.again.talk : ((shared && shared.ng && shared.ng.layers) || []).some((l) => l && Array.isArray(l.annotations) && l.annotations.some((a) => /^trace-/.test((a && a.id) || ''))) ? { away: { unknown: true } } : null;
const savedShapes = new SavedShapes(() => project, (() => { try { return sessionStorage; } catch (e) { return null; } })(), madeHere);
window.__replaced = anew;                                                    // the images stored anew that this page knows (zarr.js), for the copy of that file in the viewer's page (ng-hook.js)
savedShapes.start(talkBack, ((shared && shared.ng && shared.ng.layers) || []).flatMap((l) => (l && Array.isArray(l.annotations) ? l.annotations : [])).map((a) => (a && a.id) || '').filter((id) => /^trace-/.test(id)).map((id) => id.slice(6)));
window.__shapesOut = () => !!frameAgain;                                         // read by trace-ui.js, as is the next one
window.__talkAgain = () => (frameAgain ? frameAgain.talk : firstView === null || opens === firstView ? talkBack : null);   // read by the viewer's page (trace-ui.js)
const rebase = (ng) => onThisSite(ng, new URL('.', location.href).href);         // the link may come from another host: point our virtual volumes at this site
/** says what of a link or file could not be read: in the log, and over the view that opens in its place */
const sayUnread = (read, what) => { const t = problemsText(read, what); if (t) { banner.log(t, 'error'); nameNote = [t, nameNote].filter(Boolean).join(' '); } };
/** set the sidebar from a link's (or project's) `ui`; returns the notice about its model, if any */
function applyUi(ui, pick = {}) {
  numbersBack = ui.numbers ? { of: ui.numbers, at: opens + 1 } : null;
  const start = files.find(pick.id) || assets.find((a) => a.stain === (ui.stain || pick.stain || 'YO') && a.sub === (ui.sub || pick.sub || 'MITU01') && a.sample === (ui.sample || pick.sample || '98')) || assets.find((a) => a.stain === 'YO' && a.sub === 'MITU01') || assets[0];
  // a link may name a model that is now experimental or retired (issue #6): show it, never switch silently
  const linkModel = ui.model && registry ? registry.models.find((m) => m.id === ui.model) : null;
  if (start && subjects.length) { $('stain').value = start.stain; $('sub').value = start.sub; fillSamples(); $('sample').value = start.sample; fillSessions(); $('session').value = ui.session && [...$('session').options].some((o) => o.value === ui.session) ? ui.session : start.session; fillStrips(); }
  fillModels();
  if (ui.mode && ui.mode !== 'image') { $('mode').value = ui.mode; $('strip').hidden = $('striplab').hidden = ui.mode !== 'strip'; }
  oldStrip = null; linkStrip = ui.mode === 'strip' && typeof ui.strip === 'string' && ui.strip ? ui.strip : null;   // open() finds it, also after the list is renewed
  if (ui.strip && [...$('strip').options].some((o) => o.value === ui.strip)) $('strip').value = ui.strip;
  { const even = pick.even ?? !!ui.even, files = pick.even === undefined && (ui.strips === 'files' || ui.strips === 'page') ? ui.strips === 'files' : !even; showPlaces(files, even); }   // a link of before has `even` alone: off meant the places in the files, too
  linkPlaces = typeof ui.places === 'string' ? ui.places.slice(0, 20) : ''; evenAsked = false; askedSeams = !!ui.seams && !ui.even;           // a link with ui.seams and a view still shows it
  let notice = '';
  if (ui.model && linkModel && linkModel.status === 'retired') {           // keep the link's model, labelled, and do not re-run it automatically
    if (!MODELS.some((m) => m.key === linkModel.id))                        // once, however many links or project files name it
      MODELS.splice(MODELS.length - 1, 0, { key: linkModel.id, label: linkModel.label + ' [retired]', stains: linkModel.input.stains, note: linkModel.status_reason, status: 'retired' });
    if (![...$('model').options].some((o) => o.value === linkModel.id)) $('model').add(new Option(linkModel.label + ' [retired]', linkModel.id), $('model').options.length - 1);
    notice = `This link or project file uses the retired model "${linkModel.label}" (${linkModel.status_reason}). It is no longer offered, and does not run by itself.`;
  }
  if (ui.model !== undefined && [...$('model').options].some((o) => o.value === ui.model && !o.disabled)) $('model').value = ui.model;
  else if (ui.model) notice ||= linkModel ? `The link's model "${ui.model}" is not available for this stain; showing "${$('model').selectedOptions[0]?.textContent || 'none'}" instead.`
    : `This link or project file names the model "${String(ui.model).slice(0, 60)}", which this page does not have (any more). The image opens without it.`;
  if (notice) banner.log(notice, 'error');
  regions.restore(ui.regions); fill.restore(ui.fill, ui.alpha);
  if (ui.alpha) { $('segalpha').value = ui.alpha; $('segalpha-v').textContent = ui.alpha + '%'; } if (ui.depth) $('depth').value = ui.depth;
  showModelNote();   // ui.auto and ui.exp of an older link do nothing: a run takes a click, and Run lists every model (#450)
  return notice;
}
/**
 * Open a saved view ({ ui, ng }, as links and project files store it) in a new Neuroglancer frame. Python in it goes through the review
 * panel again, never a native prompt: `source` names what carries it, for the panel's banner ("The project file x.allineate.zip").
 * It does not ask about unsaved work: loading a project file asks before it comes here (project-ui.js).
 */
async function restore(saved, source = 'This view (a link or a project file)') {
  const read = readableView(saved); saved = read.view || { ui: {} };
  if (!(saved.ui && saved.ui.image) && !subjects.length) await needStrips();
  viewSource = source; nameNote = ''; editorOffers.clear(); applyUi(named(saved)); sayUnread(read, 'view'); viewSet = readViewSet(saved.ui && saved.ui.views); viewLooks = viewSet ? viewSet.looks : readLooks(saved.ui && saved.ui.looks); seenRef = null; if (saved.ui && saved.ui.image) return openSpec(saved.ui.image, saved.ng, 'project file', saved.ui.views, nameNote);
  return open(saved.ng ? rebase(saved.ng) : null, [], [], 'project file');
}
/**
 * The choices of a saved view, with the slab its image layer reads. The names and the layers are stored side by side; a file or
 * link made while two slabs were being opened (before #247) can name one and hold the other. The image decides, and the page says so.
 */
function named(saved) {
  const u = saved.ui || {}, im = saved.ng && (saved.ng.layers || []).find((l) => l.type === 'image'); if (!im) return u;
  const id = ((JSON.stringify(im.source) || '').match(/(?:virtual\/(?:[0-9a-f]{32}\/)?slab|dandiarchive\.s3\.amazonaws\.com\/zarr)\/([0-9a-f-]{36})/) || [])[1], a = files.find(id);
  if (!a) return u;
  const at = { sub: a.sub, stain: a.stain, sample: a.sample, session: a.session };
  if (u.mode === 'strip') at.strip = a.zarr;                                    // one strip: which one is part of its name
  const off = Object.keys(at).filter((k) => u[k] !== undefined && u[k] !== '' && String(u[k]) !== at[k]), named_ = files.find(u.strip), strip = (q) => (off.includes('strip') && q ? `, strip ${q.chunk}` : ''), cut = (v) => String(v).replace(/^(.{40}).+$/su, '$1…');
  if (off.length) { nameNote = `The link or file names ${cut(u.sub ?? at.sub)} ${cut(u.stain ?? at.stain)} sample ${cut(u.sample ?? at.sample)}${strip(named_)}${off.includes('session') ? ` (${cut(u.session)})` : ''}, but its image is ${nameOf(at)}${strip(a)} (${at.session}). The image is shown under its own name.`; banner.log(nameNote, 'error'); }
  return { ...u, ...at };
}
const ui = shared && shared.ui || {}; viewSet = readViewSet(ui.views) || (shared ? null : readViewSet({ v: 2, set: q.get('views'), views: [{ show: ['stains'] }] })); viewLooks = viewSet ? viewSet.looks : readLooks(ui.looks);   // ?views=mri: a set by its name, as it is for this slab
if (ui.image) imageEven();                                                        // a link to an image says so from the start: the top bar keeps its rows (#426)
// Even illumination is on, also for an address that names a sample, unless it says ?even=0 (#273, #306). A full link keeps what it says.
const namesView = shared || hashId || ['stain', 'sub', 'sample', 'channels'].some((k) => q.get(k));
// What the address asks of the sidebar. A slab's names are set once more when the list of strips is read, at the end of the start: the page does not wait for it
const picks = () => applyUi(named(shared || { ui: q.get('regions') ? { ...ui, regions: { on: true, set: q.get('regions') } } : ui }), { id: hashId, stain: q.get('stain'), sub: q.get('sub'), sample: q.get('sample'), even: shared ? undefined : q.get('even') !== '0' });
// An address that names a slab: its list is read before the rest of the start, as long as it comes within this time. Later, the start goes on without it
const STRIPS_WAIT = 8000;
if (namesView && !ui.image && await Promise.race([files.load().then(() => true, () => true), sleep(STRIPS_WAIT).then(() => false)])) await wantStrips();
const slabPicked = subjects.length > 0;
channels.restore(ui.ch, q.get('channels'));                                     // channel state of a link; ?channels=NN,LEC adds stains as channels
const linkNotice = picks();
sayUnread(linked, 'link');
if (from.lost) { const t = 'What was on screen was too large to come back after the reload. Open your project file again.'; banner.log(t, 'error'); nameNote = [t, nameNote].filter(Boolean).join(' '); }   // #366
if (shared && shared.ng) viewSource = from.again ? 'This view' : 'This link';
// Explore (issue #150): select a slab by (subject, stain, sample[, session]) as the pickers would, then open it whole, with
// the other stains of its acquisition as channels. One open, not one per picker change.
async function openSample(o) {
  // With no list of strips yet, the screen says at once that a slab is on its way: the first image of a list would take its place (#379)
  const waits = !current && !assets.length, before = opens;
  if (waits) { delete document.body.dataset.hwNone; $('openwait').textContent = 'Opening a slab…'; $('openwait').hidden = false; }
  try { return await openNamed(o); } finally { if (waits && opens === before) $('openwait').hidden = true; }
}
async function openNamed(o) {
  if (!subjects.length) await needStrips();                                      // no wait when the list is there: a question about unsaved work comes up at once
  // checked before any picker changes, so that a sample that is not there leaves the page as it is
  if (!assets.some((a) => a.stain === o.stain)) throw new Error(`unknown stain ${o.stain}`);
  if (!assets.some((a) => a.stain === o.stain && a.sub === o.sub)) throw new Error(`no ${o.stain} slabs for subject ${o.sub}`);
  if (!assets.some((a) => a.stain === o.stain && a.sub === o.sub && a.sample === o.sample)) throw new Error(`no ${o.stain} slab ${o.sample} for subject ${o.sub}`);
  const all = [...new Set(assets.filter((a) => a.stain === o.stain && a.sub === o.sub && a.sample === o.sample).map((a) => a.session))].sort(), skip = (o.skip || []).filter((z) => typeof z === 'string');
  const at = { sub: o.sub, stain: o.stain, sample: o.sample, session: all.includes(o.session) ? o.session : all[0], mode: 'slab' };
  if (o.strip) { const one = assets.find((a) => a.zarr === o.strip && a.sub === o.sub && a.stain === o.stain && a.sample === o.sample); if (!one) throw new Error('no such strip'); Object.assign(at, { session: one.session, mode: 'strip', strip: one.zarr }); }
  if (keepsWork({ ...at, skip }) && (o.channels || []).every((st) => typeof st !== 'string' || current.channels.some((c) => c.stain === st))) { if (o.opening) o.opening(); return current; }
  return leave({ ...at, skip }, () => {                                          // null when the person stays
    if (o.opening) o.opening();
    setPickers(at); nameNote = ''; fillModels(); return open(null, (o.channels || []).filter((st) => typeof st === 'string'), skip);
  });
}
/** open an image of Explore's list by its assets in the archive (packages/app/src/entries.ts); `facts`: what is known about each; `same`: it is of the sample on screen, and keeps the place if both have the same voxels; `say`: said over it; `view`: that of the card of its dataset */
const toldOf = new Map();                                                        // what a list said about an image, by its asset: of images on each other only the first one keeps it
async function openEntry({ assets: files, facts, how = '', opening, same = false, say = '', view, arrive, dress }) {       // arrive: changes the image before it is shown; dress: its layers, true when that counts as set by a person
  files.forEach((f, i) => { if (facts && facts[i] && facts[i].section !== undefined) toldOf.set(f.asset, facts[i]); }); const mine = listed = { files, opening, same, say, arrive, dress }, spec = view && view.ui && view.ui.image;
  try { const p = await dataPanel(); if (!spec) await p.openAssets(files, facts, how); else { const im = await p.fromSpec(spec, 'link', view.ng); if (im && listed === mine) await showImage(im, view.ng); } } finally { if (listed === mine) listed = null; }
}
/** what a card of "Open an image" stands for: as Explore opens it (`how`), and its list is then that of the dataset, with the filters of the person when it was that already. When the person stays with the image on screen, the list stays too */
async function openCard(how, { dataset, opening, keep = false, ...what }) {
  let goes = false; await how({ ...what, opening: () => { goes = true; opening(); } });
  if (goes && window.__modes) window.__modes.follow(dataset, { keep: keep || window.__modes.session.explore.filter.dataset === dataset });
}
/** the files of the image on screen, as a project lists its sources */
const fileSource = (f) => ({ asset: f.dandi ? f.dandi.path : f.local ? f.local.path : f.name, ...(f.local ? { computer: true, folder: f.local.folder } : {}), ...(f.dandi ? { asset_id: f.dandi.asset, dandiset: f.dandi.dandiset, version: f.dandi.version } : {}), ...(f.url ? { url: f.url } : {}), size: f.size, digest: f.digest });
const imageSources = (h, labeled) => {
  if (!current?.image) return [];
  const sources = filesIn(current.image).slice(0, 5000).map((f) => ({ ...fileSource(f), layers: [current.channels[0].layer] }));
  // A section panel is temporary. Its document identifies the image even when no viewer layer remains.
  for (const asset of new Set(labeled)) {
    const image = asset && h.trace?.sectionFile(asset);
    if (image) for (const f of filesIn(image)) sources.push({ ...fileSource(f), image_id: asset });
  }
  return sources;
};
/** the slab on screen as a review set names one (#288, structures/set.ts): the strips of each stain as they were joined, and those of the archive that were left out */
function openedSlab() {
  const h = hook(), c = current; if (!c || !h || !h.ready || c.at.mode !== 'slab') return null;
  const layers = h.core.layers(), { sub, sample, session } = c.at, strips = {}, leftOut = [];
  for (const { stain, layer } of c.channels) { const l = layers.find((q) => q.name === layer); if (l) strips[stain] = [...new Set(JSON.stringify(l.source).match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g) || [])]; }
  for (const a of assets) if (a.sub === sub && a.sample === sample && a.session === session && !(strips[a.stain] || []).includes(a.zarr)) leftOut.push(a.zarr);
  return { dandiset: '000108', subject: sub, sample, session, strips, leftOut, voxel: c.sp, replaced: Object.fromEntries(anew) };
}
// Python in the Run tab (#450). The code that drafted shapes, for the project file; and what is not saved goes to the browser before code runs, which can hold the
// page for good. False: the browser did not keep all of it
const runCodes = new RunCodes((() => { try { return localStorage; } catch (e) { return null; } })());
async function keepNow() { const t = traceApi(), n = t && t.draftNow, ok = !n || !(n.unsaved || n.making) || (await drafts.whole()); keepView(); return ok; }
window.__shell = { openers, keptWork, align: alignRun, loadProject: (f) => window.__project.load(f), warnings, runCodes, keepNow, regions, toggleFill: () => fill.toggle(), middle: slabMiddle, middleText: () => $('slabdepth').textContent, chooseLabel, dropPicked, currentLabel, classLabel, stainOf, goToShape, openImage: (spec) => openSpec(spec, null, Array.isArray(spec.files) && spec.files[0] && !('asset' in spec.files[0]) ? 'project file' : 'link'), get openedSlab() { return openedSlab(); }, toggleEven, toggleFilesPlaces, tell, stainButtons: () => setBar.stains() || (layersNow && current && current.image && layersNow.buttons()) || null, showStain: (s) => { if (!setBar.stains() && layersNow && layersNow.buttons()) layersNow.press(s); else setBar.showStain(s); }, get unsavedCount() { return unsavedCount(); }, get ownsLayout() { return !!(current && current.image && isStack(current.image)) || setsOn() || !!laying() || !!(autoViews() && autoViews().on); }, showBeside, get viewSetOn() { return setsOn(); }, beforeMode(to) { const h = hook(); if (setsOn() && !SET_MODES.includes(to)) h.sets.stop(); }, modeViews, get stripPlaces() { const h = hook(); return h && h.placesOnScreen ? h.placesOnScreen() : null; }, get imageShown() { const h = hook(); return h && h.imageOnScreen ? h.imageOnScreen() : null; }, open, openSample, openEntry, showImage, dataPanel, hook, shareUrl, shareInfo, sharedView: (choice) => JSON.parse(shareView(choice).text), uiState, restore, linkNotice, askReview, askShape, review, offerEditorCode, refreshInfo: updateInfo, channels, get current() { return current; }, get lastCopied() { return lastCopied; } };
// the project file (issue #22): save / load / drop one; the modes UI shows its controls under the top bar's "Project" button
const project = installProject({ $, images: (files, folder) => void dataPanel().then((p) => p.drop(files, folder)).catch((e) => tell(`The files cannot be opened: ${e.message}`, 'error')), codes: runCodes, imageName, shapesDone, shapesHere, askName, sayNames, askAway: (also, inFile) => askAway([also, backWaits() && `The file would hold only these two images, and not what you aligned or corrected on the images before. To save all of it, press "${cameFrom.text}" first`].filter(Boolean).join('. '), inFile), failed: (text, close) => { failure = text ? { text, close } : null; if (text || $('told').dataset.kind === 'error') tell(''); }, sources: imageSources, hook, uiState: projectUi, applyAnnotate: applyAnnotateSettings, restore, onScreen: () => current, unsaved, savePoint, banner, assets, offerEditorCode, modes: () => window.__modes || null, marking, tell: (t, ms) => tell(t, '', '', ms) });
window.__shell.takeFile = (f) => project.takes(f);                             // a label or project file dropped in Review (#357)
// a project file that comes while the page starts waits until the start's own view has begun (that view gives way to the file's),
// or until the start is over: a review set and a list open images one after the other (#387)
let started; waitForStart(new Promise((r) => { started = r; }));
try {                                                                            // the start: also when it stops with an error, a file that waits goes on
// UI modes (issues #19, #176), the page's only layout: packages/app/site/modes.js lays the page out in three modes and
// takes some of the controls above. A link opens the mode it names (ui.app or ?app=), else Explore; start.js drew the page in it (#367). Should the module
// fail to load, the controls go back to the sidebar, with the error in the status line.
{ try { window.__modes = await (await import('./modes.js')).installModes({ shell: window.__shell, ui, search: from.search, hash: from.hash, again: from.again && from.again.explore, log: (m) => banner.log(m, 'error'), css: new URL('modes.css', location.href).href }); } catch (e) { banner.log('UI modes unavailable: ' + (e.message || e), 'error'); document.body.classList.remove('hw-modes'); for (const k of Object.keys(document.body.dataset)) if (/^hw[A-Z]/.test(k)) delete document.body.dataset[k]; } }
const startNote = nameNote;                                                       // for what opens no view of the link: clearView forgets it
if (window.__modes && window.__modes.structures.pending && !shared) { const n = opens, set = window.__modes.structures; await set.start(); if (n === opens || set.open) sayOver(startNote); }   // a review set (#288): it opens its own images. Without a set, what the person opened meanwhile stays as it is
else if (ui.image) { const shown = openSpec(ui.image, shared.ng, 'link', ui.views, nameNote); firstView = opens; started(); const c = await shown; if (from.again && c && c === current) { startUp = true;   /* the kept view is up: it does not come again (openKept) */ current.corrected = !!from.again.corrected; current.aligned = !!from.again.aligned; } } else if (q.get('data')) {
  // ?data=<dandiset>[/<version>][/<path>], a link or an asset (docs/user/SHARING.md), or what the front page's field gives (front/index.ts): a dandiset is listed, one image opens. A plus in a name is a plus. Nothing else is loaded for it, also when the person closes the dialog without an image
  let text = q.get('data'); try { text = decodeURIComponent(/[?&]data=([^&]*)/.exec(from.search)[1]); } catch (e) { /* as the browser reads it */ }
  const empty = clearView('', 'Open data'); unsaid = () => (empty === opens ? startNote : ''); const p = await dataPanel(); p.dialog.addEventListener('close', () => { const n = opens; setTimeout(() => { if (n === opens && !current && $('openwait').hidden) noImage((/(?:^|dandiset\/)(\d{6})(?!\d)/.exec(text) || [])[1] || null), sayOver(startNote); }, 1000); }, { once: true }); p.open(text);
  sayOver(startNote);
}
else if (window.__modes && window.__modes.startsEmpty(from.search, from.hash)) { noImage(null, true); sayOver(startNote); if (q.get('open') === 'image') (await dataPanel()).open(); }   // the address names nothing to open: no image data is read. ?open=image, from the front page: the dialog with the pictures
else if (!namesView && window.__modes && window.__modes.listOf) await openList(window.__modes.listOf, startNote);
else {                                                                           // a slab: it needs the list of strips
  const n = opens; if (!files.stripsRead) { $('openwait').textContent = 'Reading DANDI’s list of files…'; $('openwait').hidden = false; firstView = n; started(); }   // marked before a waiting file may open: a reload must not take the file's view for this one
  if (await wantStrips() && n === opens && assets.length) {
    if (!slabPicked) { channels.restore(ui.ch, q.get('channels')); picks(); }
    // an address whose subject, stain, or sample no strip has: the pickers hold another slab, and the page says so (samples of U01hm15x were renamed, "X_STAIN" to "X")
    const said = (t) => { banner.log(t, 'error'); nameNote = [t, nameNote].filter(Boolean).join(' '); };
    if (!shared && !hashId && ['sub', 'stain', 'sample'].some((k) => q.get(k) && $(k).value !== q.get(k))) said(`The slab that the address names (${['sub', 'stain', 'sample'].map((k) => q.get(k)).filter(Boolean).join(' ').slice(0, 80)}) was not found. Another slab is shown.`);
    if (hashId && !files.find(hashId)) said(`No list of this site holds the image that the address names (id=${hashId.slice(0, 40)}). Another image is shown.`);
    const shown = open(shared && shared.ng ? rebase(shared.ng) : null); firstView = opens; started(); await shown;
  }
}
} finally { firstView ??= opens; startOver = true; started(); }   // a review set, a list, ?data=: what is open at the end

// Content Security Policy, framing protection and referrer policy (issue #71), end to end:
//   1. the site runs under its policy with no violation; on a repeat visit the service worker's responses carry the
//      policy with frame-ancestors 'self', Cross-Origin-Opener-Policy, Referrer-Policy and nosniff (both documents), and
//      worker scripts carry the worker policy, which grants no 'unsafe-eval' (#94): Neuroglancer's workers still decode and
//      show image chunks, and transcode segmentation chunks to compressed segmentation (no-eval.patch's encoder), and the
//      Neuroglancer page makes an annotation layer with properties of every type (the patched serializers);
//   2. an injected inline script, a script from another host and a request to a host not in connect-src are refused,
//      in the shell and in the Neuroglancer frame, and the watcher (csp_watch.mjs) sees each refusal;
//   3. a page of another origin of the same site, framing the shell once the service worker is installed, is refused by
//      frame-ancestors;
//   4. a page of another site framing the shell, with no service worker (only the <meta> policy, no frame-ancestors), gets
//      the warning, and code from a link does not run: no native prompt, and refused when approved anyway (the review
//      panel's own framed state, approval turned off, is checked by review_panel_test, issue #67);
//   5. a link carrying Python code waits for review (the review banner, no native prompt) when opened in its own tab, and when framed by another site it
//      does not run (the frame is refused by frame-ancestors, or the frame check refuses the code);
//   6. markup that a link puts in the view state (the name, shader and shaderControls of a layer) is shown as text or not at all, never as elements.
// Env: SITE (assembled tree), PORT, SHOT_DIR
import { chromium } from 'playwright';
import http from 'http'; import fs from 'fs'; import path from 'path';
import { watchCsp } from './csp_watch.mjs';
import { headerPolicy, NG, serialize, SHELL, WORKER } from '../../packages/app/site/csp.js';
import { checkNgIndex } from '../../scripts/check_ng_index.mjs';
import { viewIn } from './link.mjs';
const ROOT = process.env.SITE, OUT = process.env.SHOT_DIR || '.', PORT = +(process.env.PORT || 8441), t0 = Date.now();
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm', '.py': 'text/plain' };
const srv = http.createServer((q, r) => { let f = path.join(ROOT, q.url.split('?')[0].split('#')[0]); if (f.endsWith('/')) f += 'index.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); }).listen(PORT);
// the other origin: a page that frames ?src= (reached as localhost:<port>, same site, or 127.0.0.1:<port>, another site)
const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const other = http.createServer((q, r) => { const src = new URL(q.url, 'http://x').searchParams.get('src') || '';
  r.writeHead(200, { 'content-type': 'text/html' }); r.end(`<!doctype html><title>another site</title><p>another site</p><iframe id="f" src="${esc(src)}" style="width:1400px;height:820px"></iframe>`); });
await new Promise((ok) => other.listen(0, ok));
const OP = other.address().port, A = `http://localhost:${PORT}/`;
const sameSite = (src) => `http://localhost:${OP}/frame.html?src=${encodeURIComponent(src)}`, crossSite = (src) => `http://127.0.0.1:${OP}/frame.html?src=${encodeURIComponent(src)}`;

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-webgpu', '--enable-features=Vulkan,UnsafeWebGPU', '--disable-vulkan-surface', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader', '--use-angle=swiftshader'] });
const csp = watchCsp(browser);
const checks = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + String(detail).slice(0, 400) : '')); };
const done = async () => { await browser.close(); srv.close(); other.close();
  const bad = checks.filter((c) => !c.ok).length; console.log(`csp: ${checks.length - bad}/${checks.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`); process.exit(bad ? 1 : 0); };
const hookReady = (p, timeout = 150000) => p.waitForFunction(() => { const h = window.__shell && window.__shell.hook(); return !!(h && h.ready); }, null, { timeout }).then(() => true, () => false);
const shellFrame = (p) => p.frames().find((f) => f.url().startsWith(A + 'index.html'));
const ngFrame = (p) => p.frames().find((f) => f.url().startsWith(A + 'ng/index.html'));
const watchPage = (p) => { const log = { console: [], dialogs: [], errors: [] };
  p.on('console', (m) => log.console.push(m.text())); p.on('pageerror', (e) => log.errors.push(e.message.slice(0, 200)));
  p.on('dialog', (d) => { log.dialogs.push(d.message().slice(0, 120)); d.dismiss().catch(() => {}); }); return log; };
const CODE = `import numpy as np
v = await ng.read(depth=1)
lab = (v.valid & (v.filled() > np.percentile(v.data[v.valid], 99.5))).astype(np.uint32)
print("bright voxels", int(lab.sum()))
await ng.segmentation(lab, view=v, name="framed")
`;

// ---- 0. the generated ng/index.html in the site: policy and referrer <meta> before every script, early scripts once before
// Neuroglancer's, one hook (scripts/check_ng_index.mjs, which the assembly also runs)
const NG_HTML = fs.readFileSync(path.join(ROOT, 'ng/index.html'), 'utf8'), ngOrder = checkNgIndex(NG_HTML);
check("site's ng/index.html: policy and referrer first, early scripts once before Neuroglancer's, one hook", !ngOrder.length, ngOrder.join(' ; '));

// ---- 1. top level, then a repeat visit through the service worker
const ctx1 = await browser.newContext({ viewport: { width: 1500, height: 900 } }), page = await ctx1.newPage(), log1 = watchPage(page);
let responses = [];
page.on('response', (r) => responses.push({ url: r.url(), sw: r.fromServiceWorker(), h: r.headers(), type: r.request().resourceType() }));
await page.goto(A + '?app=explore&sub=MITU01');
if (!(await hookReady(page))) { check('page loads and the Neuroglancer hook is ready', false, log1.errors.join(' ; ')); await done(); }
await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 30000 }).catch(() => {});
const first = responses.find((r) => r.url === A + '?app=explore&sub=MITU01');
check('first visit: the document comes from the network, so only its <meta> policy applies', !!first && !first.sw && !first.h['content-security-policy'], JSON.stringify(first && { sw: first.sw }));

responses = [];
await page.reload();
check('repeat visit: page and hook ready', await hookReady(page));
await page.waitForTimeout(5000);
const py = await page.evaluate((c) => window.__shell.hook().runPython(c), CODE);
const layers = (p) => ngFrame(p).evaluate(() => (window.viewer.state.toJSON().layers || []).map((l) => l.name));
check('Python (numpy) runs and adds its layer under the policy', py.ok && (await layers(page)).includes('py: framed'), (py.out || '').slice(-160).replace(/\n/g, ' '));
const link = await page.evaluate(() => window.__shell.shareUrl());
const doc = responses.find((r) => r.url === A + '?app=explore&sub=MITU01'), ngDoc = responses.find((r) => r.url.startsWith(A + 'ng/index.html'));
const hdrs = (r) => r && { sw: r.sw, csp: r.h['content-security-policy'], coop: r.h['cross-origin-opener-policy'], ref: r.h['referrer-policy'], nosniff: r.h['x-content-type-options'] };
const docOk = (r, policy) => !!r && r.sw && r.h['content-security-policy'] === headerPolicy(policy) && r.h['cross-origin-opener-policy'] === 'same-origin' &&
  r.h['referrer-policy'] === 'strict-origin-when-cross-origin' && r.h['x-content-type-options'] === 'nosniff';
check("repeat visit: the shell comes from the service worker with the policy, frame-ancestors 'self', COOP, Referrer-Policy and nosniff",
  docOk(doc, SHELL) && /frame-ancestors 'self'/.test(doc.h['content-security-policy']), JSON.stringify(hdrs(doc)));
check('repeat visit: the Neuroglancer page likewise, with its own policy', docOk(ngDoc, NG), JSON.stringify(hdrs(ngDoc)));
const viaSw = await ngFrame(page).evaluate(() => fetch(location.href).then((r) => r.text()));
check('repeat visit: the service worker serves the same ng/index.html, elements in the same order',
  viaSw === NG_HTML && !checkNgIndex(viaSw).length, viaSw.slice(0, 200));
const workers = responses.filter((r) => r.h['content-security-policy'] === serialize(WORKER));
check('worker scripts come with the worker policy', workers.length > 0 && workers.every((r) => r.sw && /\.js$/.test(new URL(r.url).pathname)),
  workers.map((r) => new URL(r.url).pathname).join(', ') || JSON.stringify(responses.filter((r) => r.type !== 'fetch' && /\.js$/.test(r.url)).slice(0, 4).map((r) => [r.url.slice(-40), r.type])));
const noEval = (policy) => !policy.includes("'unsafe-eval'");
check("the worker policy grants no 'unsafe-eval' (#94)", noEval(serialize(WORKER)) && workers.every((r) => noEval(r.h['content-security-policy'])), serialize(WORKER));
// under that policy Neuroglancer's workers must still decode and show chunks: its build makes no code from strings (#94,
// scripts/neuroglancer/no-eval.patch); without the patch the computation worker fails as it starts and nothing is shown
const shown = await ngFrame(page).waitForFunction(() => {
  const v = window.viewer, pos = v.navigationState.position.value, val = (x) => (x != null && typeof x === 'object' && 'value' in x ? x.value : x);
  const at = (name) => { const m = v.layerManager.getLayerByName(name); return m && m.layer ? val(m.layer.getValueAt(pos, { pickedRenderLayer: null })) : undefined; };
  const layers = v.state.toJSON().layers || [], img = layers.find((l) => l.type === 'image');
  return img && at(img.name) != null && at('py: framed') != null;
}, null, { timeout: 90000 }).then(() => true, () => false);
check('repeat visit: Neuroglancer shows image and segmentation chunks under the worker policy', shown);
// a uint32 segmentation served raw is transcoded to compressed segmentation by the computation worker (the encoder the
// patch rewrote); the value read above came from such a chunk, and here the transcoded chunks are in the viewer's memory
const cseg = await ngFrame(page).evaluate(() => {
  const out = { sources: 0, chunks: 0 };
  for (const s of window.viewer.chunkManager.memoize.map.values()) {
    if (!s || !s.spec || s.spec.compressedSegmentationBlockSize === undefined || !s.chunks) continue;
    out.sources++;
    for (const c of s.chunks.values()) if (c.data && c.data.length) out.chunks++;
  }
  return out;
});
check('repeat visit: segmentation chunks transcoded to compressed segmentation in the worker reach the viewer',
  cseg.sources > 0 && cseg.chunks > 0, JSON.stringify(cseg));
// an annotation layer with properties: Neuroglancer builds its property serializers when the layer is made, and used to
// generate them from strings, which the Neuroglancer page's own policy refuses; now they run, and read back what they wrote.
// The layer is made in a task of the page's own (setTimeout): code Playwright evaluates may make code from strings until
// its first await (DevTools' evaluation is exempt from the policy), so a layer made there passed with the unpatched build
const ann = await ngFrame(page).evaluate(async () => {
  // as ng-hook.js does: rebuild the layer list only, mouse state off. The layer names its own dimensions (the viewer's):
  // while the list is rebuilt the global coordinate space is empty for a moment, and a local source made then has rank 0
  const v = window.viewer, st = v.state.toJSON(), point = Array.from(v.navigationState.position.value);
  const types = ['float32', 'rgb', 'rgba', 'uint32', 'int32', 'uint16', 'int16', 'uint8', 'int8', 'bool'];
  try { v.mouseState.setActive(false); } catch (e) { /* older builds */ }
  const made = await new Promise((ok) => setTimeout(() => {
    try {
      v.layerSpecification.restoreState([...(st.layers || []), { type: 'annotation', name: 'csp: properties',
        source: { url: 'local://annotations', transform: { outputDimensions: st.dimensions } },
        annotationProperties: types.map((type, i) => ({ id: `p${i}`, type })),
        annotations: [{ type: 'point', id: 'a1', point, props: [0.5, '#336699', '#33669980', 4000000000, -7, 65535, -300, 200, -100, true] }] }]);
      ok('made');
    } catch (e) { ok(`${e && e.name}: ${e && e.message}`); }
  }, 0));
  let info = {};
  for (let i = 0; i < 150; i++, await new Promise((r) => setTimeout(r, 100))) {
    const m = v.layerManager.getLayerByName('csp: properties'), src = m && m.layer && m.layer.localAnnotations, a = src && src.get('a1');
    info = { made, layer: !!m, userLayer: !!(m && m.layer), local: !!src, rank: src && src.rank, count: src ? [...src].length : 0, dims: Object.keys(st.dimensions || {}) };
    if (!a) continue;
    const ser = src.annotationPropertySerializers[0], dv = new DataView(new ArrayBuffer(ser.serializedBytes)), out = {};
    for (const le of [true, false]) {
      const back = [];
      ser.serialize(dv, 0, 0, 1, le, a.properties);
      ser.deserialize(dv, 0, 0, 1, le, back);
      out[le ? 'little' : 'big'] = back;
    }
    return { props: a.properties, ...out };
  }
  return { failed: info };
});
const sameProps = (back) => !!back && back.length === ann.props.length && back.every((x, i) => (typeof x === 'boolean' ? x === !!ann.props[i] : x === ann.props[i]));
check('an annotation layer with every property type: its serializers run under the policy and read back what they wrote',
  !!ann.props && sameProps(ann.little) && sameProps(ann.big), JSON.stringify(ann));
check('the referrer policy is in force in both documents', await page.evaluate(() => document.querySelector('meta[name=referrer]').content) === 'strict-origin-when-cross-origin' &&
  await ngFrame(page).evaluate(() => document.querySelector('meta[name=referrer]').content) === 'strict-origin-when-cross-origin');
check('no Content Security Policy violation while the site runs (first and repeat visit, Python, workers)', csp.ok(), csp.summary());
await page.screenshot({ path: path.join(OUT, 'csp_repeat.png') });

// ---- 2. what the policy refuses (each refusal must also reach the watcher)
const before = csp.violations.length;
const inject = (frame) => frame.evaluate(async () => {
  const out = {};
  const s = document.createElement('script'); s.textContent = 'window.__injected = 1;'; document.head.append(s); out.inline = window.__injected === 1;
  out.remote = await new Promise((ok) => { const r = document.createElement('script'); r.src = 'https://cdn.jsdelivr.net/npm/fzstd@0.1.1/umd/index.js'; r.onload = () => ok(true); r.onerror = () => ok(false); document.head.append(r); });
  out.connect = await fetch('https://example.com/').then(() => true, () => false);
  try { out.eval = (0, eval)('1 + 1') === 2; } catch (e) { out.eval = false; }
  return out;
});
const shellInj = await inject(page.mainFrame()), ngInj = await inject(ngFrame(page));
await page.waitForTimeout(1000);
check('shell: an injected inline script, a script from a CDN and a request to another host are refused', !shellInj.inline && !shellInj.remote && !shellInj.connect, JSON.stringify(shellInj));
check('Neuroglancer page (header policy): the same are refused', !ngInj.inline && !ngInj.remote && !ngInj.connect, JSON.stringify(ngInj));
console.log(`info  eval() from evaluated test code: shell ${shellInj.eval ? 'ran' : 'refused'}, Neuroglancer page ${ngInj.eval ? 'ran' : 'refused'} (the policy grants no 'unsafe-eval')`);
const seen = csp.violations.slice(before).join(' ');
check('the watcher saw the refusals', /script-src/.test(seen) && /connect-src/.test(seen) && /jsdelivr/.test(seen), `${csp.violations.length - before} new: ${seen.slice(0, 300)}`);

// ---- 3. another origin of the same site (it shares the service worker) frames the shell: refused by frame-ancestors
const sp = await ctx1.newPage(), slog = watchPage(sp);
await sp.goto(sameSite(A + 'index.html?app=explore&sub=MITU01')); await sp.waitForTimeout(6000);
const sf = shellFrame(sp), sameShell = sf ? await sf.evaluate(() => !!window.__shell).catch(() => false) : false;
check("same site, other origin: the framed shell is refused by frame-ancestors 'self'", !sameShell && slog.console.some((t) => /frame-ancestors/.test(t)),
  slog.console.filter((t) => /frame|Refused/.test(t)).slice(0, 2).join(' ; ') || `shell ran: ${sameShell}`);
await sp.close();
await ctx1.close();

// ---- 4. another site frames the shell and no service worker answers (only the <meta> policy): warning, and no code from a
// link. With a service worker the Neuroglancer frame is refused outright (step 5); here register() fails, as in a browser
// that refuses service workers to third-party frames, so the frame loads and the check in script is what stops the code.
const ctx2 = await browser.newContext({ viewport: { width: 1500, height: 900 } }), p2 = await ctx2.newPage(), log2 = watchPage(p2);
await ctx2.addInitScript(() => { if (navigator.serviceWorker) navigator.serviceWorker.register = () => Promise.reject(new DOMException('refused in a third-party frame', 'SecurityError')); });
await p2.goto(crossSite(A + 'index.html?app=explore&sub=MITU01'));
let s2 = null;
for (let i = 0; i < 60 && !(s2 = shellFrame(p2)); i++) await p2.waitForTimeout(500);
const warned = s2 && await s2.waitForFunction(() => document.documentElement.dataset.framed === 'cross-origin', null, { timeout: 30000 }).then(() => true, () => false);
const bnLog = s2 ? await s2.evaluate(() => { document.getElementById('bn-toggle').click(); return document.getElementById('bn-log').textContent; }) : '';
check('another site frames the shell: it warns', !!warned && /inside a page of another site/.test(bnLog), bnLog.split('\n').filter((l) => /another site/.test(l))[0] || bnLog.slice(-200));
let n2 = null;
for (let i = 0; i < 120 && !(n2 = ngFrame(p2)); i++) await p2.waitForTimeout(500);
const hook2 = n2 && await n2.waitForFunction(() => window.__hwNg && window.__hwNg.pendingPy, null, { timeout: 150000 }).then(() => true, () => false);
if (!hook2) check('another site frames the shell: the Neuroglancer page loads (to test the refusal)', false, log2.errors.join(' ; '));
else {
  // what a link with Python code does (ng-hook.js queues it for review), then what approving it through the hook would do
  await n2.evaluate(() => window.__hwNg.pendingPy.push({ id: 'framed-test', name: 'framed', code: 'print("this must not run")' }));
  await p2.waitForTimeout(4000);
  check('framed: the code from the link brings up no native prompt', log2.dialogs.length === 0, `dialogs ${JSON.stringify(log2.dialogs)}`);
  const ran = await n2.evaluate(async () => { const runs = window.__hwNg.runs, r = await window.__hwNg.approvePy('framed-test').then((n) => n, (e) => String(e.message));
    return { r, runs: window.__hwNg.runs - runs, status: window.__hwNg.status, framed: window.__hwNg.framed }; });
  check('framed: approving it anyway is refused', ran.framed && /^refused/.test(String(ran.r)) && ran.runs === 0 && /^refused/.test(ran.status), JSON.stringify(ran));
}
await p2.screenshot({ path: path.join(OUT, 'csp_framed.png') });
await ctx2.close();

// ---- 5. a real link with Python code: in its own tab it asks first; framed by another site it does not run
const ctx3 = await browser.newContext({ viewport: { width: 1500, height: 900 } }), p3 = await ctx3.newPage(), log3 = watchPage(p3);
await p3.goto(link);
const bar3 = await p3.waitForFunction(() => { const b = document.getElementById('rv-bar'); return b && !b.hidden && /carries Python/.test(b.textContent) ? b.querySelector('span').textContent : null; },
  null, { timeout: 180000 }).then((h) => h.jsonValue(), () => null);
check('the link opened in its own tab waits for review before running its Python code (the review banner, no native prompt)', !!bar3 && log3.dialogs.length === 0,
  `${bar3} | dialogs ${JSON.stringify(log3.dialogs)}`);
await ctx3.close();
const ctx4 = await browser.newContext({ viewport: { width: 1500, height: 900 } }), p4 = await ctx4.newPage(), log4 = watchPage(p4);
await p4.goto(crossSite(link));
await p4.waitForTimeout(45000);
const s4 = shellFrame(p4), n4 = ngFrame(p4);
const ng4 = n4 ? await n4.evaluate(() => window.__hwNg ? { runs: window.__hwNg.runs, framed: window.__hwNg.framed, layers: (window.viewer.state.toJSON().layers || []).map((l) => l.name) } : null).catch(() => null) : null;
const pyout4 = s4 ? await s4.evaluate(() => document.getElementById('pyout').textContent).catch(() => '') : '';
const refusedFrame = log4.console.some((t) => /frame-ancestors/.test(t)), refusedCode = /will not run while this page is inside a page of another site/.test(pyout4);
check('the link framed by another site: its Python code does not run', log4.dialogs.length === 0 && !(ng4 && ng4.runs) && (refusedFrame || refusedCode || !ng4),
  `dialogs ${log4.dialogs.length}; Neuroglancer frame ${refusedFrame ? "refused by frame-ancestors 'self'" : ng4 ? JSON.stringify(ng4) : 'absent'}; shell: ${pyout4.slice(0, 120)}`);
await p4.screenshot({ path: path.join(OUT, 'csp_framed_link.png') });

// ---- 6. what a link puts in the view state is shown as text: markup in the name, the shader and the shaderControls of a layer. The
// review panel shows the name and the shader, Neuroglancer's list of layers the name. The values of shaderControls are shown as
// numbers in the Display panel only, and those that are no numbers are dropped, so for them: nothing of the markup reaches the page
{
  const st = viewIn(link), mark = (k) => `<img src=x data-hostile="${k}"><b data-hostile="${k}">bold</b>`, NAME = mark('name');
  const im = (st.ng.layers || []).find((l) => l.type === 'image');
  const bad = { lo: mark('controls'), hi: mark('controls'), gamma: mark('controls') };
  if (im) {
    im.shaderControls = { ...(im.shaderControls || {}), ...bad };
    st.ng.layers.push({ ...im, name: NAME, shader: `void main() { emitGrayscale(0.5); } // ${mark('shader')}`, shaderControls: bad });
  }
  delete st.ng.allineatePython; delete st.py;
  const ctx5 = await browser.newContext({ viewport: { width: 1500, height: 900 } }), p5 = await ctx5.newPage(); watchPage(p5);
  await p5.goto(A + 'index.html#s=' + encodeURIComponent(JSON.stringify(st))); const ok5 = await hookReady(p5), ng5 = ngFrame(p5);
  // the elements made from the markup, and whether any text, attribute or field holds that of shaderControls (the frame's address holds the state)
  const look = (f) => f.evaluate(() => { const all = [...document.querySelectorAll('*')].filter((e) => !/^(SCRIPT|IFRAME)$/.test(e.tagName));
    const said = (e) => [...[...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data), ...[...e.attributes].map((a) => a.value), typeof e.value === 'string' ? e.value : ''];
    return { made: document.querySelectorAll('[data-hostile]').length, controls: all.filter((e) => said(e).some((t) => t.includes('data-hostile="controls"'))).map((e) => e.tagName + '#' + e.id) }; });
  const clean = (l) => l.every((x) => x.made === 0 && x.controls.length === 0), both = async () => [await look(p5.mainFrame()), ...(ng5 ? [await look(ng5)] : [])];
  const list = ng5 ? await ng5.waitForFunction((m) => [...document.querySelectorAll('.neuroglancer-layer-item-label')].some((e) => e.textContent === m), NAME, { timeout: 30000 }).then(() => true, () => false) : false;
  check("a link with markup in the name of a layer: Neuroglancer's list of layers shows it as text", ok5 && !!im && list);
  await p5.click('#rv-bar button', { timeout: 30000 }).catch(() => {});
  const review = await p5.waitForFunction(() => { const d = document.getElementById('rv-dialog'); return d && d.open ? d.textContent : null; }, null, { timeout: 20000 }).then((h) => h.jsonValue(), () => '');
  check('the review panel shows the name and the shader of that layer as text', review.includes(NAME) && review.includes(mark('shader')), review.slice(0, 200));
  const opened = await both();
  check('no element is made from the markup of a link, and that of shaderControls is nowhere in the page', opened.length === 2 && clean(opened), JSON.stringify(opened));
  await p5.keyboard.press('Escape');
  // the page drops these values as it reads the link; a view that has them all the same (another viewer version) must not show them as elements
  const forced = ng5 && await ng5.evaluate((c) => { const core = window.__hwNg.core, was = core.layers.bind(core); core.layers = () => was().map((l) => (l.type === 'image' ? { ...l, shaderControls: { ...(l.shaderControls || {}), ...c } } : l));
    return core.layers().some((l) => l.shaderControls && l.shaderControls.lo === c.lo); }, bad);
  await p5.getByRole('button', { name: 'Display' }).click({ timeout: 20000 }).catch(() => {}); await p5.waitForTimeout(1500);
  const panel = await p5.evaluate(() => { window.__shell.refreshInfo(); const e = document.getElementById('chanpanel'); return !!e && e.getClientRects().length > 0; }), after = await both();
  check('a view that holds markup in shaderControls all the same: no element is made from it, with the Display panel open', !!forced && panel && after.length === 2 && after.every((x) => x.made === 0), JSON.stringify({ forced, panel, after }));
  // the search itself: it finds such an element when there is one
  const found = await p5.evaluate((m) => { const d = document.createElement('div'); d.innerHTML = m.replace(/<img[^>]*>/, ''); document.body.append(d); const n = document.querySelectorAll('[data-hostile]').length; d.remove(); return n; }, NAME);
  check('(the search finds an element made from the markup)', found === 1, String(found));
  await p5.screenshot({ path: path.join(OUT, 'csp_markup.png') });
  await ctx5.close();
}
await done();

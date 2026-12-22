/* global window, performance, requestAnimationFrame */
// Time to load a Neuroglancer state in a headless browser with graphics in software (docs/models/STACK.md).
//   NODE_DEPS=<folder of node_modules>/ CHROME=<headless shell> node bench_viewer.mjs BASE STATE_URL OUT.png [LIMIT_S]
// Prints load time, requests, memory, and the time to redraw after a jump.
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import process from 'node:process';

const require = createRequire(process.env.NODE_DEPS);
const { chromium } = require('playwright');
const [base, url, out, limit = '240'] = process.argv.slice(2);

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME,
  args: [
    '--no-sandbox',
    '--use-angle=swiftshader',
    '--use-gl=angle',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--enable-precise-memory-info',
    '--js-flags=--max-old-space-size=8192',
  ],
});
const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
const errors = [];
let requests = 0;
let bytes = 0;
let failed = 0;
page.on('pageerror', (e) => errors.push(e.message.slice(0, 120)));
page.on('crash', () => errors.push('PAGE CRASHED'));
page.on('response', (r) => {
  if (r.request().method() === 'HEAD') return;
  requests++;
  bytes += Number(r.headers()['content-length'] || 0);
  if (r.status() >= 400) failed++;
});

/** Memory of all processes of the headless browser, MB. */
function residentMB() {
  try {
    const lines = execSync('ps -o rss=,args= -u "$USER"').toString().split('\n');
    const kb = lines.filter((l) => l.includes('chrome-headless-shell')).map((l) => parseInt(l, 10));
    return Math.round(kb.reduce((a, b) => a + b, 0) / 1024);
  } catch {
    return null;
  }
}

/** Seconds from `since` until the viewer has drawn everything; null when it does not within the limit. */
async function ready(since) {
  for (let i = 0; i < Number(limit) * 4; i++) {
    await page.waitForTimeout(250);
    const done = await page
      .evaluate(() => {
        const v = window.viewer;
        return Boolean(v) && v.layerManager.managedLayers.length > 0 && v.isReady();
      })
      .catch(() => false);
    if (done) return (Date.now() - since) / 1000;
  }
  return null;
}

const start = Date.now();
await page.goto(`${base}#!${url}`, { waitUntil: 'load' });
const loadSeconds = await ready(start);
const atLoad = { requests, bytes, rss: residentMB() };
const heap = await page.evaluate(() => Math.round(performance.memory.usedJSHeapSize / 1e6)).catch(() => null);
await page.screenshot({ path: out }).catch(() => {});

const jump = Date.now();
await page
  .evaluate(() => {
    const p = window.viewer.position;
    const v = p.value;
    v[0] += 4000;
    v[1] -= 12000;
    v[2] += 9000;
    p.value = v;
    p.changed.dispatch();
  })
  .catch(() => {});
const jumpSeconds = await ready(jump);

const framesPerSecond = await page
  .evaluate(
    () =>
      new Promise((resolve) => {
        const frames = 12;
        const t = performance.now();
        let k = 0;
        const step = () => {
          const p = window.viewer.position;
          p.value[1] += 30;
          p.changed.dispatch();
          if (++k < frames) requestAnimationFrame(step);
          else resolve(Number(((frames * 1000) / (performance.now() - t)).toFixed(1)));
        };
        requestAnimationFrame(step);
      }),
  )
  .catch(() => null);

console.log(
  JSON.stringify({
    load_s: loadSeconds,
    requests: atLoad.requests,
    http4xx: failed,
    MB: Math.round(atLoad.bytes / 1e6),
    heapMB: heap,
    rssMB: atLoad.rss,
    jump_s: jumpSeconds,
    jump_MB: Math.round((bytes - atLoad.bytes) / 1e6),
    fps_software: framesPerSecond,
    err: errors.slice(0, 2),
  }),
);
await browser.close();

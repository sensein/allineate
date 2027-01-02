/* global document, fetch, setTimeout, Worker, createImageBitmap */
// The small pictures of the slabs of DANDI:000108 for Explore's list, so that the list reads nothing from the archive:
// datasets/collections/000108/slabs/<subject>_<sample>_<stain>.webp, and slabs.json, the list of them. They are made by the page's own worker
// (packages/readers/src/slab-picture.ts) from the coarsest level of each slab. Held-out samples get none. What is there is kept: delete a
// file to make it anew. A slab without one gets its picture from the archive once an image is open.
//   python3 scripts/build_asset_index.py strips.json
//   STRIPS=strips.json NODE_DEPS=<folder of node_modules>/ CHROME=<browser> node scripts/build_slab_pictures.mjs [how many at a time]
import fs from 'node:fs';
import { Buffer } from 'node:buffer';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';

const { chromium } = createRequire(process.env.NODE_DEPS ?? import.meta.url)('playwright');
const root = path.resolve(import.meta.dirname, '../packages/app/site');
const out = path.resolve(import.meta.dirname, '../datasets/collections/000108/slabs');
const heldOut = (s) => s.sub === 'SChmi53' || (s.sub === 'MITU01' && /^15[567]$/.test(s.sample));
const WIDTH = 240;

const read = (f) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
if (!process.env.STRIPS) throw new Error('STRIPS: the list of strips that scripts/build_asset_index.py writes');
const assets = JSON.parse(fs.readFileSync(process.env.STRIPS, 'utf8'));
const jobs = read('catalog.json')
  .slabs.filter((s) => !heldOut(s))
  .map((s) => ({
    name: `${s.sub}_${s.sample}_${s.stain}`,
    strips: assets
      .filter((a) => a.sub === s.sub && a.sample === s.sample && a.stain === s.stain && a.session === s.sessions[0] && !s.broken?.includes(a.zarr))
      .sort((a, b) => a.chunk - b.chunk)
      .map((a) => a.zarr),
  }))
  .filter((j) => j.strips.length && !fs.existsSync(path.join(out, `${j.name}.webp`)));

const types = { '.js': 'text/javascript', '.json': 'application/json', '.html': 'text/html', '.wasm': 'application/wasm' };
const server = http.createServer((q, r) => {
  const file = path.join(root, new URL(q.url, 'http://x').pathname);
  if (q.url === '/blank') return r.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>');
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return r.writeHead(404).end();
  r.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' }).end(fs.readFileSync(file));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] });
const failed = [];

async function work() {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/blank`);
  for (let j = jobs.shift(); j; j = jobs.shift()) {
    let got = null;
    for (let tries = 0; tries < 3 && !got?.url; tries++)
      got = await page
        .evaluate(
          async ([strips, width]) => {
            const w = new Worker('/reader-worker.js', { type: 'module' });
            try {
              const small = await new Promise((ok, no) => {
                w.onmessage = ({ data }) => (data.ok ? ok(data.value) : no(new Error(data.message)));
                w.onerror = () => no(new Error('the worker does not start'));
                setTimeout(() => no(new Error('no answer in 5 minutes')), 300_000);
                w.postMessage({ op: 'slab', strips, n: 1 });
              });
              if (typeof small !== 'string') return { why: 'no picture' };
              const i = await createImageBitmap(await (await fetch(small)).blob());
              const c = document.createElement('canvas');
              c.width = Math.min(width, i.width);
              c.height = Math.max(1, Math.round((i.height * c.width) / i.width));
              const pen = c.getContext('2d');
              pen.imageSmoothingQuality = 'high';
              pen.drawImage(i, 0, 0, c.width, c.height);
              return { url: c.toDataURL('image/webp', 0.7) };
            } catch (e) {
              return { why: e.message };
            } finally {
              w.terminate();
            }
          },
          [j.strips, WIDTH],
        )
        .catch((e) => ({ why: e.message }));
    if (got.url?.startsWith('data:image/webp')) fs.writeFileSync(path.join(out, `${j.name}.webp`), Buffer.from(got.url.split(',')[1], 'base64'));
    else failed.push(`${j.name}: ${got.why}`);
  }
  await page.close();
}
await Promise.all(Array.from({ length: Number(process.argv[2] ?? 6) }, work));
await browser.close();
server.close();

const names = fs
  .readdirSync(out)
  .filter((f) => f.endsWith('.webp'))
  .map((f) => f.slice(0, -5))
  .sort();
fs.writeFileSync(`${out}.json`, `${JSON.stringify({ v: 1, slabs: names })}\n`);
console.log(`${names.length} pictures; without one: ${failed.length ? failed.join('; ') : 'none'}`);

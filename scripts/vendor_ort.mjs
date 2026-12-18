// Copy ONNX Runtime Web into an assembled site (issue #15): the two files the runtime loads (packages/runtime/src/backends/ort.ts),
// from the npm package that package-lock.json pins (npm ci first), checked against packages/runtime/src/ort-pin.json. The runtime
// checks the same sha256 sums again in the browser before it runs them.
//   node scripts/vendor_ort.mjs OUT_DIR      -> OUT_DIR/vendor/onnxruntime-web/<version>/
// Exit 2 when the package is not installed, 1 when its version or a file does not match the pin; scripts/assemble_pages.sh
// stops on either, so no site is assembled (or deployed) whose 'onnx' models cannot run.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2];
if (!out) {
  console.error('usage: node scripts/vendor_ort.mjs OUT_DIR');
  process.exit(1);
}
const pin = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages/runtime/src/ort-pin.json'), 'utf8'));
const pkgDir = path.join(ROOT, 'node_modules', pin.package);
if (!fs.existsSync(path.join(pkgDir, 'package.json'))) {
  console.error(`${pin.package} is not installed (run npm ci): the site will not serve ONNX Runtime Web`);
  process.exit(2);
}
const version = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version;
if (version !== pin.version) {
  console.error(`${pin.package} ${version} is installed, ort-pin.json pins ${pin.version}: update one of them`);
  process.exit(1);
}
const dest = path.join(out, 'vendor', pin.package, pin.version);
fs.mkdirSync(dest, { recursive: true });
for (const f of Object.values(pin.files)) {
  const buf = fs.readFileSync(path.join(pkgDir, 'dist', f.name));
  const h = crypto.createHash('sha256').update(buf).digest('hex');
  if (h !== f.sha256 || buf.length !== f.bytes) {
    console.error(`${f.name}: sha256 ${h} (${buf.length} bytes) does not match ort-pin.json`);
    process.exit(1);
  }
  fs.writeFileSync(path.join(dest, f.name), buf);
}
console.log(`vendored ${pin.package} ${pin.version} into ${path.relative(out, dest)}/ (${Object.values(pin.files).map((f) => f.name).join(', ')})`);

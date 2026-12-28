// Build the migrated TypeScript modules (packages/*) into the plain ES modules the demo pages load (demo/*.js), and bundle the
// third-party modules the pages run (npm dependencies) into demo/vendor/*.js. Joins the dataset files (datasets/*.json) into the list
// the pages read, demo/collections/index.json (scripts/datasets.mjs).
//   npm run build          write demo/<module>.js, demo/vendor/* and demo/collections/index.json
//   npm run build:check    fail if a committed output differs from a fresh build (CI runs this)
// While the migration is incremental the outputs are committed, so demo/ stays servable as-is (python -m http.server,
// assemble_pages.sh, the Playwright tests) and the deployed site is byte-for-byte what was reviewed.
// Imports of '@legacy/<file>.js' (pilot modules not migrated yet) stay imports of demo/<file>.js, written relative to
// each output file (./<file>.js for outputs in demo/).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { joinDatasets, LIST, readDatasets } from './datasets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** source module -> generated demo module (ES module; `{ out, format: 'iife' }` for a classic script) */
const MODULES = {
  'packages/models/src/registry.ts': 'demo/registry.js',
  'packages/runtime/src/plan.ts': 'demo/plan.js',
  'packages/runtime/src/browser.ts': 'demo/runtime.js',
  'packages/runtime/src/worker.ts': 'demo/runtime-worker.js',
  'packages/annotate/src/trace.ts': 'demo/trace.js',
  'packages/annotate/src/labels.ts': 'demo/labels.js',
  'packages/annotate/src/proposals.ts': 'demo/proposals.js',
  'packages/annotate/src/python-run.ts': 'demo/python-run.js',
  'packages/annotate/src/comments.ts': 'demo/comments.js',
  'packages/annotate/src/project.ts': 'demo/project.js',
  'packages/app/src/review-panel.ts': 'demo/review.js',
  'packages/app/src/share-dialog.ts': 'demo/share.js',
  'packages/core/src/ng-state.ts': 'demo/ng-state.js',
  'packages/core/src/index.ts': 'demo/core.js',
  'packages/core/src/sw.ts': 'demo/sw.js',
  'packages/core/src/illumination.ts': 'demo/illumination.js',
  'packages/core/src/csp.ts': 'demo/csp.js',
  'packages/app/src/modes/index.ts': 'demo/modes.js',
  'packages/core/src/page-token.ts': { out: 'demo/ng-token.js', format: 'iife' },
  'packages/core/src/ng-early.ts': { out: 'demo/ng-early.js', format: 'iife' },
  'packages/app/src/front/start.ts': { out: 'demo/start.js', format: 'iife' },
  'packages/app/src/front/index.ts': 'demo/front.js',
  'packages/app/src/channels.ts': 'demo/channels.js',
  'packages/readers/src/index.ts': 'demo/readers.js',
  'packages/app/src/image.ts': 'demo/image.js',
  'packages/app/src/open-data.ts': 'demo/open-data.js',
  'packages/readers/src/worker.ts': 'demo/reader-worker.js',
  'packages/app/src/regions/index.ts': 'demo/regions.js',
  'packages/app/src/warnings.ts': 'demo/warnings.js',
  'packages/app/src/compare/index.ts': 'demo/views.js',
  'packages/app/src/compare/piece-map.ts': 'demo/piece-map.js',
  'packages/app/src/compare/set-bar.ts': 'demo/view-sets.js',
};

// Third-party code the pages run, bundled from npm (issue #70, docs/security/REVIEW.md M4). `npm ci` checks each package
// against its integrity hash in package-lock.json, and build:check fails unless the committed bundle is what that package builds
// to, so the site serves exactly the reviewed bytes and never loads these from a CDN. Each bundle keeps the package's own
// license header; `license` is copied next to it from the package (or, when the package ships none, committed by hand).
/** generated vendor module -> npm package, the ES module entry that re-exports it, and its license file */
const VENDOR = {
  'demo/vendor/fzstd.js': { pkg: 'fzstd', entry: "export * from 'fzstd';", license: 'LICENSE' },
  'demo/vendor/clipper.js': {
    pkg: 'clipper-lib', // CommonJS: esbuild wraps it, so it runs as a module instead of through new Function
    entry: "import ClipperLib from 'clipper-lib';\nexport default ClipperLib;",
    header: 'clipper.js', // the copyright and license notices at the top of this file
    license: null, // the package has no license file: demo/vendor/LICENSE-clipper-lib (Boost 1.0, and JSBN's) is committed
  },
  // image formats (issue #269): the reader worker imports each when a file needs it (vendorExternal). `includes`: packages bundled with
  // it; their licenses are appended to its own
  'demo/vendor/geotiff.js': {
    pkg: 'geotiff',
    entry: "export { GeoTIFF, getDecoder } from 'geotiff';",
    license: 'LICENSE',
    includes: ['@petamoriken/float16', 'lerc', 'pako', 'parse-headers', 'quick-lru', 'web-worker', 'xml-utils', 'zstddec'],
  },
  'demo/vendor/fflate.js': { pkg: 'fflate', entry: "export { Unzlib } from 'fflate';", license: 'LICENSE' },
  'demo/vendor/jpeg-js.js': {
    pkg: 'jpeg-js',
    entry: "import jpeg from 'jpeg-js';\nexport const decode = jpeg.decode;",
    license: 'LICENSE',
  },
};

const DEMO = path.join(ROOT, 'demo');

/** '@legacy/<file>' -> the pilot module demo/<file>, as a relative import from the output's own directory */
const legacyExternal = (outAbs) => ({
  name: 'legacy-external',
  setup(b) {
    b.onResolve({ filter: /^@legacy\// }, (args) => {
      const target = path.join(DEMO, args.path.slice('@legacy/'.length));
      if (!target.startsWith(DEMO + path.sep)) throw new Error(`${args.path}: outside demo/`);
      const rel = path.relative(path.dirname(outAbs), target).split(path.sep).join('/');
      return { path: rel.startsWith('../') ? rel : './' + rel, external: true };
    });
  },
});

/** npm packages that VENDOR bundles stay imports of demo/vendor/<name>.js: loaded by the browser when they are needed */
const vendorExternal = (outAbs) => ({
  name: 'vendor-external',
  setup(b) {
    b.onResolve({ filter: /^(geotiff|fflate|fzstd|jpeg-js)$/ }, (args) => {
      const rel = path
        .relative(path.dirname(outAbs), path.join(DEMO, 'vendor', `${args.path}.js`))
        .split(path.sep)
        .join('/');
      return { path: rel.startsWith('../') ? rel : './' + rel, external: true };
    });
  },
});

async function bundle(src, out, format = 'esm') {
  const banner = `// GENERATED by scripts/build.mjs from ${src}; do not edit (change the source, then run \`npm run build\`).`;
  const outAbs = path.join(ROOT, out);
  const r = await build({
    entryPoints: [path.join(ROOT, src)],
    outfile: outAbs,
    bundle: true,
    format,
    platform: 'neutral',
    target: 'es2022',
    charset: 'utf8',
    legalComments: 'none',
    banner: { js: banner },
    plugins: [legacyExternal(outAbs), vendorExternal(outAbs)],
    write: false,
    logLevel: 'warning',
  });
  const files = r.outputFiles ?? [];
  if (files.length !== 1) throw new Error(`${src}: expected one output, got ${files.length}`);
  return files[0].text;
}

/** the leading block comments of a file (a package's copyright and license notices) */
const leadingComments = (text) => (/^(?:\s*\/\*[\s\S]*?\*\/)+/.exec(text) ?? [''])[0].trim();

/** the license of a package that is bundled inside another, for that one's license file */
function licenseOf(pkg) {
  const dir = path.join(ROOT, 'node_modules', pkg);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const file = fs.readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  const text = file
    ? fs.readFileSync(path.join(dir, file), 'utf8').trim()
    : `(the package has no license file; its license is ${meta.license})`;
  return `\n\n---- ${pkg} ${meta.version} (${meta.license}), bundled with it ----\n\n${text}\n`;
}

/** bundle one npm package into a browser ES module; returns the module text and the package's license file, if any */
async function vendor(out, { pkg, entry, header, license, includes = [] }) {
  const dir = path.join(ROOT, 'node_modules', pkg);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const licenseName = `LICENSE-${pkg}`;
  const notice = header ? leadingComments(fs.readFileSync(path.join(dir, header), 'utf8')) : '';
  const banner = [
    `// GENERATED by scripts/build.mjs from the npm package ${pkg}@${meta.version} (${meta.license}, see ${licenseName}); do not edit.`,
    '// package-lock.json pins the package by its integrity hash; change the version there, then run `npm run build`.',
    ...(notice ? [notice] : []),
  ].join('\n');
  const r = await build({
    stdin: { contents: entry, resolveDir: ROOT, sourcefile: `vendor:${pkg}`, loader: 'js' },
    absWorkingDir: ROOT,
    preserveSymlinks: true, // node_modules may be a link to an install elsewhere: name files by their path in the checkout
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    charset: 'utf8',
    legalComments: 'none',
    banner: { js: banner },
    write: false,
    logLevel: 'warning',
  });
  const files = r.outputFiles ?? [];
  if (files.length !== 1) throw new Error(`${pkg}: expected one output, got ${files.length}`);
  const outputs = [[out, files[0].text, `npm ${pkg}@${meta.version}`]];
  if (license)
    outputs.push([
      path.posix.join(path.posix.dirname(out), licenseName),
      fs.readFileSync(path.join(dir, license), 'utf8') + includes.map(licenseOf).join(''),
      `npm ${pkg}`,
    ]);
  else if (!fs.existsSync(path.join(ROOT, path.dirname(out), licenseName)))
    throw new Error(`${pkg}: ${licenseName} is missing next to ${out}`);
  return outputs;
}

const outputs = [];
for (const [src, m] of Object.entries(MODULES)) {
  const { out, format } = typeof m === 'string' ? { out: m, format: 'esm' } : m;
  outputs.push([out, await bundle(src, out, format), src]);
}
for (const [out, spec] of Object.entries(VENDOR)) outputs.push(...(await vendor(out, spec)));
outputs.push([LIST, joinDatasets(readDatasets(path.join(ROOT, 'datasets'))), 'datasets/*.json']);

const check = process.argv.includes('--check');
let stale = 0;
for (const [out, text, src] of outputs) {
  const dest = path.join(ROOT, out);
  const old = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
  if (check) {
    if (old !== text) {
      stale++;
      console.error(`${out} is out of date with ${src}: run \`npm run build\` and commit the result`);
    } else console.log(`${out} up to date`);
  } else {
    if (old !== text) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, text);
    }
    console.log(`${out} <- ${src}${old === text ? ' (unchanged)' : ''}`);
  }
}
if (stale) process.exit(1);

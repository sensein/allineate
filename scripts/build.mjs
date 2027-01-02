// Build the migrated TypeScript modules (packages/*) into the plain ES modules the demo pages load (packages/app/site/*.js), and bundle the
// third-party modules the pages run (npm dependencies) into packages/app/site/vendor/*.js. Joins the dataset files (datasets/*.json) into the list
// the pages read, datasets/collections/index.json (scripts/datasets.mjs).
//   npm run build          write packages/app/site/<module>.js, packages/app/site/vendor/* and datasets/collections/index.json
// The outputs are not in the repository (.gitignore): scripts/assemble_pages.sh builds them for the site, and the tests that load
// them need a build first. A file whose text is the same is not written again.
// Imports of '@legacy/<file>.js' (pilot modules not migrated yet) stay imports of packages/app/site/<file>.js, written relative to
// each output file (./<file>.js for outputs in packages/app/site/).
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { joinDatasets, LIST, readDatasets } from './datasets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** source module -> generated demo module (ES module; `{ out, format: 'iife' }` for a classic script) */
const MODULES = {
  'packages/models/src/registry.ts': 'packages/app/site/registry.js',
  'packages/runtime/src/browser.ts': 'packages/app/site/runtime.js',
  'packages/runtime/src/worker.ts': 'packages/app/site/runtime-worker.js',
  'packages/annotate/src/trace.ts': 'packages/app/site/trace.js',
  'packages/annotate/src/tags.ts': 'packages/app/site/tags.js',
  'packages/annotate/src/labels.ts': 'packages/app/site/labels.js',
  'packages/annotate/src/proposals.ts': 'packages/app/site/proposals.js',
  'packages/annotate/src/python-run.ts': 'packages/app/site/python-run.js',
  'packages/annotate/src/comments.ts': 'packages/app/site/comments.js',
  'packages/annotate/src/project.ts': 'packages/app/site/project.js',
  'packages/app/src/review-panel.ts': 'packages/app/site/review.js',
  'packages/app/src/share-dialog.ts': 'packages/app/site/share.js',
  'packages/core/src/ng-state.ts': 'packages/app/site/ng-state.js',
  'packages/core/src/index.ts': 'packages/app/site/core.js',
  'packages/core/src/sw.ts': 'packages/app/site/sw.js',
  'packages/core/src/illumination.ts': 'packages/app/site/illumination.js',
  'packages/core/src/csp.ts': 'packages/app/site/csp.js',
  'packages/app/src/modes/index.ts': 'packages/app/site/modes.js',
  'packages/core/src/page-token.ts': { out: 'packages/app/site/ng-token.js', format: 'iife' },
  'packages/core/src/ng-early.ts': { out: 'packages/app/site/ng-early.js', format: 'iife' },
  'packages/app/src/front/start.ts': { out: 'packages/app/site/start.js', format: 'iife' },
  'packages/app/src/front/index.ts': 'packages/app/site/front.js',
  'packages/app/src/channels.ts': 'packages/app/site/channels.js',
  'packages/app/src/dandi-files.ts': 'packages/app/site/dandi-files.js',
  'packages/readers/src/index.ts': 'packages/app/site/readers.js',
  'packages/app/src/image.ts': 'packages/app/site/image.js',
  'packages/app/src/open-data.ts': 'packages/app/site/open-data.js',
  'packages/readers/src/worker.ts': 'packages/app/site/reader-worker.js',
  'packages/core/src/register/worker.ts': 'packages/app/site/register-worker.js',
  'packages/app/src/regions/index.ts': 'packages/app/site/regions.js',
  'packages/app/src/warnings.ts': 'packages/app/site/warnings.js',
  'packages/app/src/compare/index.ts': 'packages/app/site/views.js',
  'packages/app/src/compare/piece-map.ts': 'packages/app/site/piece-map.js',
  'packages/app/src/compare/set-bar.ts': 'packages/app/site/view-sets.js',
};

// Third-party code the pages run, bundled from npm (issue #70, docs/security/REVIEW.md M4). `npm ci` checks each package
// against its integrity hash in package-lock.json, so the bundle holds exactly the pinned version, and the site never loads these
// from a CDN. `license` is copied next to it from the package.
/** generated vendor module -> npm package, the ES module entry that re-exports it, and its license file */
const VENDOR = {
  'packages/app/site/vendor/fzstd.js': { pkg: 'fzstd', entry: "export * from 'fzstd';", license: 'LICENSE' },
  // image formats (issue #269): the reader worker imports each when a file needs it (vendorExternal). `includes`: packages bundled with
  // it; their licenses are appended to its own
  'packages/app/site/vendor/geotiff.js': {
    pkg: 'geotiff',
    entry: "export { GeoTIFF, getDecoder } from 'geotiff';",
    license: 'LICENSE',
    includes: ['@petamoriken/float16', 'lerc', 'pako', 'parse-headers', 'quick-lru', 'web-worker', 'xml-utils', 'zstddec'],
  },
  'packages/app/site/vendor/fflate.js': { pkg: 'fflate', entry: "export { Unzlib } from 'fflate';", license: 'LICENSE' },
  'packages/app/site/vendor/jpeg-js.js': {
    pkg: 'jpeg-js',
    entry: "import jpeg from 'jpeg-js';\nexport const decode = jpeg.decode;",
    license: 'LICENSE',
  },
};

const DEMO = path.join(ROOT, 'packages/app/site');

/** '@legacy/<file>' -> the pilot module packages/app/site/<file>, as a relative import from the output's own directory */
const legacyExternal = (outAbs) => ({
  name: 'legacy-external',
  setup(b) {
    b.onResolve({ filter: /^@legacy\// }, (args) => {
      const target = path.join(DEMO, args.path.slice('@legacy/'.length));
      if (!target.startsWith(DEMO + path.sep)) throw new Error(`${args.path}: outside packages/app/site/`);
      const rel = path.relative(path.dirname(outAbs), target).split(path.sep).join('/');
      return { path: rel.startsWith('../') ? rel : './' + rel, external: true };
    });
  },
});

/** npm packages that VENDOR bundles stay imports of packages/app/site/vendor/<name>.js: loaded by the browser when they are needed */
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

/** bundle one npm package into a browser ES module; returns the module text and the package's license file */
async function vendor(out, { pkg, entry, license, includes = [] }) {
  const dir = path.join(ROOT, 'node_modules', pkg);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const licenseName = `LICENSE-${pkg}`;
  const banner = [
    `// GENERATED by scripts/build.mjs from the npm package ${pkg}@${meta.version} (${meta.license}, see ${licenseName}); do not edit.`,
    '// package-lock.json pins the package by its integrity hash; change the version there, then run `npm run build`.',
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
  outputs.push([
    path.posix.join(path.posix.dirname(out), licenseName),
    fs.readFileSync(path.join(dir, license), 'utf8') + includes.map(licenseOf).join(''),
    `npm ${pkg}`,
  ]);
  return outputs;
}

const outputs = [];
for (const [src, m] of Object.entries(MODULES)) {
  const { out, format } = typeof m === 'string' ? { out: m, format: 'esm' } : m;
  outputs.push([out, await bundle(src, out, format), src]);
}
for (const [out, spec] of Object.entries(VENDOR)) outputs.push(...(await vendor(out, spec)));
outputs.push([LIST, joinDatasets(readDatasets(path.join(ROOT, 'datasets'))), 'datasets/*.json']);

for (const [out, text, src] of outputs) {
  const dest = path.join(ROOT, out);
  const old = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
  if (old !== text) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  }
  console.log(`${out} <- ${src}${old === text ? ' (unchanged)' : ''}`);
}

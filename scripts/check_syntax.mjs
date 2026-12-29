// Syntax check of the scripts in packages/app/site/ (issue #404): `node --check` on each .js and .mjs file, a few at a time. Such a file is
// served as it is written, so an error in it (a name declared twice, a missing bracket) stops the page from starting, and
// ESLint, the types and the unit tests do not see every such error. `npm run lint` starts with this check, on one's own
// computer and in the JavaScript checks in CI.
//   node scripts/check_syntax.mjs [dir ...]   prints the file, the line and the error of each file Node cannot read; exits 1 if
//   there is one, or no file at all. Left out: vendor/ (bundles of other projects) and ng/ (the Neuroglancer build).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const given = process.argv.slice(2).map((d) => path.resolve(d));
const dirs = given.length ? given : ['../packages/app/site', '../tests/browser'].map((d) => fileURLToPath(new URL(d, import.meta.url)));
const files = dirs.flatMap((dir) =>
  fs
    .readdirSync(dir, { recursive: true })
    .map((f) => String(f).split(path.sep).join('/'))
    .filter((f) => /\.m?js$/.test(f) && !/^(vendor|ng)\//.test(f))
    .sort()
    .map((f) => path.join(dir, f)),
);
/** a file or a folder as the report names it: from the folder above the ones checked */
const named = (f) => path.relative(path.dirname(dirs.find((d) => f === d || f.startsWith(d + path.sep))), f);

/** What `node --check` says about a file, or null when Node can read it. */
const check = (file) =>
  new Promise((resolve) =>
    execFile(process.execPath, ['--check', file], (err, _out, text) => resolve(err ? text.trim() || err.message : null)),
  );

const todo = [...files],
  errors = new Map();
await Promise.all(
  Array.from({ length: os.availableParallelism() }, async () => {
    for (let f = todo.shift(); f; f = todo.shift()) {
      const error = await check(f);
      if (error) errors.set(f, error);
    }
  }),
);
for (const f of files) if (errors.has(f)) console.error(`${named(f)}: Node cannot read this file\n${errors.get(f)}\n`);
console.log(`syntax check: ${files.length} files in ${dirs.map((d) => `${named(d)}/`).join(' and ')}, ${errors.size} with an error`);
if (errors.size || !files.length) process.exitCode = 1;

// scripts/check_syntax.mjs (issue #404): `npm run lint` fails when Node cannot read a script in packages/app/site/, and names the file.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
let dir: string;
beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'syntax-'))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
/** runs the check on a folder with these files */
const check = (files: Record<string, string>) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/check_syntax.mjs'), dir], { encoding: 'utf8' });
  return { status: r.status, errors: r.stderr, summary: r.stdout };
};
const GOOD = "import { b } from './b.js';\nexport const a = b;\n";

describe('the syntax check of packages/app/site/', () => {
  it('fails on a name declared twice and on a missing bracket, in any folder, and names the files', () => {
    const r = check({ 'good.js': GOOD, 'twice.js': 'const x = 1;\nconst x = 2;\n', 'nd/open.js': 'f(1;\n', 'test/open.mjs': 'if (1) {\n' });
    expect(r.status).toBe(1);
    expect(r.errors).toContain("Identifier 'x' has already been declared");
    for (const f of ['twice.js', 'nd/open.js', 'test/open.mjs']) expect(r.errors).toContain(`/${f}: Node cannot read this file`);
    expect(r.errors).not.toContain('good.js');
    expect(r.summary).toMatch(/4 files in .*, 3 with an error/);
  });
  it('passes when Node can read every file; the bundles of other projects and other kinds of file are left out', () => {
    const r = check({ 'good.js': GOOD, 'nd/good.mjs': GOOD, 'vendor/x.js': 'f(', 'ng/x.js': 'f(', 'x.json': '{', 'x.html': '<' });
    expect(r.errors).toBe('');
    expect(r.summary).toMatch(/2 files in .*, 0 with an error/);
    expect(r.status).toBe(0);
  });
  it('fails when it finds no file to check', () => {
    expect(check({ 'x.json': '{}' }).status).toBe(1);
  });
  it('npm run lint starts with it, and CI runs npm run lint', () => {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(scripts.lint).toMatch(/^node scripts\/check_syntax\.mjs && /);
    expect(fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')).toMatch(/^ +run: npm run lint$/m);
  });
});

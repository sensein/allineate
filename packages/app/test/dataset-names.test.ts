// The app is not tied to one dataset (issue #375): what belongs to one stands in its file in datasets/, not in the code. This test looks
// for the names of the datasets of the site, and of their subjects and stains, in the code of the app: the packages, and the scripts,
// pages and styles of packages/app/site/ that the build does not write. Comments may name them. Not looked at: tests, docs, data (JSON), code of others
// (packages/app/site/vendor), the tools in scripts/, and Python (packages/app/site/py, src/), where the examples and the studies of single datasets are.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { readDatasets } from '../../../scripts/datasets.mjs';

vi.setConfig({ testTimeout: 60_000 }); // reads every source file: seconds, more on a busy machine

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const read = (f: string): string => fs.readFileSync(path.join(ROOT, f), 'utf8');

/**
 * The places that are left, and how often each name stands there. This list may only get shorter: do not add to it, and do not raise a
 * number. A name that you need belongs in the file of its dataset (docs/dev/GUIDE.md, "Adding a dataset"). When you take one out of the
 * code, take it out here.
 */
const KNOWN: Record<string, Record<string, number>> = {
  // Explore has 000108 built in (#375, step 3)
  'packages/app/src/modes/catalog.ts': { '000108': 6, MITU01: 1, YO: 2, NN: 2, LEC: 2 },
  'packages/app/src/modes/explore.ts': { '000108': 1 },
  'packages/app/src/modes/state.ts': { '000108': 1 },
  // names and colors of stains (step 4)
  'packages/app/src/stains.ts': { YO: 1, NN: 1, LEC: 1 },
  'packages/app/src/structures/panel.ts': { YO: 1, NN: 1, LEC: 1, NPY: 2, SST: 2, CR: 1, calretinin: 1 },
  // labels, projects and links that do not ask the image for its dataset (step 5)
  'packages/app/site/trace-ui.js': { '000108': 1 },
  'packages/app/site/project-ui.js': { '000108': 1 },
  // the start, the texts and the pickers (steps 5 and 6); MITU01 also: only its slabs have places in the MRI (#376)
  'packages/app/site/shell.js': { '000108': 4, MITU01: 8, YO: 4, NN: 2, LEC: 2 },
  'packages/app/site/index.html': { '000108': 1 },
  'packages/app/src/front/cards.ts': { '000108': 1 },
  // what only some datasets have (#376)
  'packages/app/src/compare/slab-near.ts': { MITU01: 2 },
};
/** contrasts that are words of the field: the code may know them for every dataset. A new dataset can bring one that belongs here */
const GENERAL = ['MRI', 'Nissl', 'BF', 'DF'];
/** the same letters, another thing */
const OTHER: Record<string, string[]> = { 'packages/app/src/review.ts': ['CR'] }; // carriage return

/** what to look for: a short subject name, or a number, is anything in code, and counts as `sub-01` only */
const ofSubject = (name: string): string => (name.length < 3 || /^\d+$/.test(name) ? `sub-${name}` : name);

/** dataset, subject and stain names, from the dataset files and the lists of images they name -> what each is */
function namesOf(): Map<string, string> {
  const names = new Map<string, string>();
  const add = (name: unknown, what: string) => {
    if (typeof name === 'string' && name && !GENERAL.includes(name)) names.set(name, what);
  };
  for (const [id, d] of Object.entries(readDatasets(path.join(ROOT, 'datasets')).datasets)) {
    const { entries, listing, contrasts } = d as { entries?: string; listing?: { snapshot?: string }; contrasts?: { id: string }[] };
    add(id, 'dataset');
    for (const c of contrasts ?? []) add(c.id, 'stain');
    if (entries) {
      const list = JSON.parse(read(`datasets/collections/${entries}`)) as {
        entries: { props: { subject: string }; facts: { contrast?: string } }[];
      };
      for (const e of list.entries) {
        add(ofSubject(e.props.subject), 'subject');
        add(e.facts.contrast, 'stain');
      }
    }
    if (listing?.snapshot) {
      const list = JSON.parse(read(`packages/app/site/${listing.snapshot}`)) as { slabs: { sub: string; stain: string }[] };
      for (const s of list.slabs) {
        add(ofSubject(s.sub), 'subject');
        add(s.stain, 'stain');
      }
    }
  }
  return names;
}

interface Hit {
  name: string;
  line: number;
}
/** The names in a file, outside its comments: each with no letter or digit beside it, so also between - and _ (sub-X_stain-Y). */
function find(file: string, text: string, names: ReadonlyMap<string, string>): Hit[] {
  const hits: Hit[] = [];
  const word = [...names.keys()].sort((x, y) => y.length - x.length).map((n) => n.replace(/[$()*+.?[\\\]^{|}]/g, '\\$&'));
  const any = new RegExp(`(?<![\\p{L}\\p{N}])(?:${word.join('|')})(?![\\p{L}\\p{N}])`, 'gu');
  const see = (s: string, line: number) => {
    const plain = s.replace(/\\[\\a-zA-Z]/g, '  '); // the letter of \n or \b does not belong to the name after it
    for (const [name] of plain.matchAll(any)) hits.push({ name, line });
  };
  if (/\.(html|css)$/.test(file)) {
    const shown = text.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
    shown.split('\n').forEach((l, i) => see(l, i + 1));
    return hits;
  }
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const walk = (n: ts.Node): void => {
    if (ts.isJSDoc(n)) return;
    const parts = n.getChildren(src);
    if (parts.length) parts.forEach(walk);
    else see(n.getText(src), src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1);
  };
  walk(src);
  return hits;
}

/** the code of the app, without what the build writes */
const sources = (): string[] =>
  ['packages/*/**/*.{ts,js,mjs}', 'packages/app/site/**/*.{html,css}']
    .flatMap((g) => fs.globSync(g, { cwd: ROOT }))
    .map((f) => f.split(path.sep).join('/'))
    .filter((f) => !/(^|\/)(test|node_modules)\/|^packages\/app\/site\/(vendor|py)\//.test(f))
    .filter((f) => !read(f).startsWith('// GENERATED by scripts/build.mjs'))
    .sort();

describe('names of datasets, subjects and stains', () => {
  const names = namesOf();
  it('come from the dataset files and their lists of images', () => {
    expect([...names]).toEqual(
      expect.arrayContaining([
        ['000108', 'dataset'],
        ['001372', 'dataset'],
        ['MITU01', 'subject'],
        ['MR243', 'subject'],
        ['YO', 'stain'],
        ['GFAP', 'stain'],
        ['HiP-CT', 'stain'],
      ]),
    );
    for (const x of GENERAL) expect(names.has(x), x).toBe(false);
  });
  it('are found in code, and not in comments', () => {
    const at = (text: string, file = 'a.ts') => find(file, text, names).map((h) => `${h.name}:${h.line}`);
    expect(at("const a = 'MITU01';\nconst b = { YO: 1, x: `sub-MITU01_stain-NN ${a} LEC` };")).toEqual([
      'MITU01:1',
      'YO:2',
      'MITU01:2',
      'NN:2',
      'LEC:2',
    ]);
    expect(at("const a = 'sub-X_stain-HiP-CT_y'; /\\bMITU01\\b/; 'x\\nYO'; 'x\\\\NN'")).toEqual(['HiP-CT:1', 'MITU01:1', 'YO:1', 'NN:1']);
    expect(at('const r = /^MITU01$/; r.test("dandisets/000108/versions")')).toEqual(['MITU01:1', '000108:1']);
    expect(at('// MITU01\n/** YO of `000108` */\nconst a = 1; // NN\n/* LEC */')).toEqual([]);
    expect(at("const a = ['YOYO', 'MITU01x', '1000108', 'yo', ANNO];")).toEqual([]);
    expect(at('<!-- 000108 -->\n<p title="MITU01">DANDI 000108</p>', 'a.html')).toEqual(['MITU01:2', '000108:2']);
    expect(at('/* YO */\n[data-stain="YO"] { color: red }', 'a.css')).toEqual(['YO:2']);
  });
  it('that are short or numbers count for a subject only after sub-: a new dataset does not find them all over the code', () => {
    const subjects = new Map(['01', '7', 'M1', 'MR243'].map((s) => [ofSubject(s), 'subject']));
    const code = "const a = ['01', 7, 'M1', x[7]]; const b = ['sub-01', 'sub-M1_x', 'sub-7', 'sub-M12', 'MR243'];";
    expect(find('a.ts', code, subjects).map((h) => h.name)).toEqual(['sub-01', 'sub-M1', 'sub-7', 'MR243']);
  });
  it('do not stand in the code of the app, except where they are known to', () => {
    const files = sources();
    expect(files).toEqual(
      expect.arrayContaining([
        'packages/app/site/shell.js',
        'packages/app/site/index.html',
        'packages/app/site/modes.css',
        'packages/app/src/entries.ts',
      ]),
    );
    expect(files.filter((f) => /(^|\/)test\/|^packages\/app\/site\/(modes|core)\.js$/.test(f))).toEqual([]);
    const more: string[] = [];
    const fewer: string[] = [];
    for (const f of new Set([...files, ...Object.keys(KNOWN)])) {
      const hits = files.includes(f) ? find(f, read(f), names).filter((h) => !OTHER[f]?.includes(h.name)) : [];
      const known = KNOWN[f] ?? {};
      for (const name of new Set([...hits.map((h) => h.name), ...Object.keys(known)])) {
        const lines = hits.filter((h) => h.name === name).map((h) => h.line);
        const was = known[name] ?? 0;
        if (lines.length > was)
          more.push(
            `${f}: the ${names.get(name)} ${name} is there ${lines.length}x (line ${lines.join(', ')}), known: ${was}x. Read it from datasets/`,
          );
        if (lines.length < was) fewer.push(`${f}: ${name} is there ${lines.length}x, known: ${was}x. Make KNOWN in this test shorter`);
      }
    }
    expect(more).toEqual([]);
    expect(fewer).toEqual([]);
  });
});

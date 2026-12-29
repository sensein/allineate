// About in five categories (issue #444): every part and every entry of packages/app/site/credits.json is shown in one category, the search
// counts what each category has, and the address names the category without touching the rest of it.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  aboutIn,
  CATEGORIES,
  counts,
  entryText,
  grouped,
  PLACES,
  siteCommit,
  unplaced,
  withAbout,
  words,
  type Category,
  type Entry,
} from '@legacy/about.js';

type Credits = Record<string, unknown> & { software_build: Record<string, unknown>[]; software_page: { commit?: string }[] };
const read = (): Credits =>
  JSON.parse(fs.readFileSync(new URL('../../../packages/app/site/credits.json', import.meta.url), 'utf8')) as Credits;
const credits = read();

/** every entry, with the category it is in */
function entries(cats: Category[]): { cat: string; e: Entry }[] {
  const out: { cat: string; e: Entry }[] = [];
  const add = (cat: string, e: Entry) => {
    out.push({ cat, e });
    for (const s of e.sub ?? []) add(cat, s);
  };
  for (const k of cats) for (const s of k.sections) for (const e of s.entries) add(k.key, e);
  return out;
}
/** the lists of each part: the part itself, or the lists in it (people, ai) */
const lists = (v: unknown): unknown[][] =>
  Array.isArray(v) ? [v] : v && typeof v === 'object' ? Object.values(v).filter((x): x is unknown[] => Array.isArray(x)) : [];

/**
 * The texts of credits.json `c` that About does not show, in an entry or as the address of a link. Ids, and the ids by which an entry
 * names others (its papers, the software of a model), are not texts; a commit shows its first 12 characters
 */
function unshown(c: Credits): string[] {
  const texts: string[] = [];
  const hrefs = new Set<string>();
  const walk = (e: Entry): void => {
    texts.push(entryText(e));
    for (const l of [e.parts, ...e.lines]) for (const p of l) if (typeof p === 'object' && 'href' in p) hrefs.add(p.href);
    for (const s of e.sub ?? []) walk(s);
  };
  for (const k of grouped(c, { commit: 'a'.repeat(40) })) for (const s of k.sections) s.entries.forEach(walk);
  const shown = texts.join('\n');
  const missing: string[] = [];
  const leaf = (v: unknown, at: string, key: string): void => {
    if (v === null || key === 'id' || /\.(cites|software)\[\d+\]$/.test(at)) return;
    if (Array.isArray(v)) v.forEach((x, i) => leaf(x, `${at}[${i}]`, key));
    else if (typeof v === 'object') for (const [k, x] of Object.entries(v as object)) leaf(x, `${at}.${k}`, k);
    else {
      const s = key === 'commit' ? String(v).slice(0, 12) : String(v);
      if (!shown.includes(s) && !hrefs.has(s)) missing.push(`${at}: ${s.slice(0, 60)}`);
    }
  };
  for (const [part, v] of Object.entries(c)) if (part !== 'about') leaf(v, part, part);
  return missing;
}

describe('the categories of About', () => {
  it('are the five of the sketch, in its order', () => {
    expect(CATEGORIES.map((k) => k.name)).toEqual(['About', 'Data', 'Models and papers', 'Software', 'AI use']);
    expect(new Set(Object.values(PLACES))).toEqual(new Set(CATEGORIES.map((k) => k.key)));
  });

  it('every part of credits.json has a place; a new part is named, so that it cannot vanish', () => {
    expect(unplaced(credits)).toEqual([]);
    expect(unplaced({ ...credits, workshops: [] })).toEqual(['workshops']);
  });

  it('every entry of credits.json is in exactly one category: the one of its part', () => {
    const all = entries(grouped(credits));
    let n = 0;
    for (const [part, cat] of Object.entries(PLACES))
      for (const list of lists(credits[part])) {
        if (all.some((x) => x.e.src === list)) continue; // a list in one entry: the names of the contributors
        for (const item of list) {
          const in_ = all.filter((x) => x.e.src === item);
          expect(in_.length, `${part}: ${JSON.stringify(item).slice(0, 80)}`).toBe(1);
          expect(in_[0]!.cat, part).toBe(cat);
          n++;
        }
      }
    expect(n).toBeGreaterThan(90);
  });

  it('every text of credits.json is shown: in an entry, or as the address of a link', () => {
    expect(unshown(credits)).toEqual([]);
    const c = read(); // one that is not shown is found
    (c.software_build[0] as Record<string, unknown>).hidden_note = 'nobody reads this';
    expect(unshown(c)).toEqual(['software_build[0].hidden_note: nobody reads this']);
  });

  it('a new entry shows up in the category of its part, by its name, purpose and license', () => {
    const c = read();
    const tool = {
      id: 'new-tool',
      name: 'New tool',
      version: '1.0',
      licence: 'MIT',
      url: 'https://example.org',
      used_for: 'Checks the About panel',
    };
    c.software_build.push(tool);
    const it_ = entries(grouped(c)).filter((x) => x.e.src === tool);
    expect(it_.map((x) => x.cat)).toEqual(['software']);
    expect(entryText(it_[0]!.e)).toMatch(/^New tool 1\.0 Checks the About panel license MIT/);
  });

  it('About begins with the sentence of the front page, then the license, the source and the date of the credits', () => {
    const about = grouped(credits, { commit: 'a'.repeat(40) })[0]!;
    const [lead, open, site] = about.sections[0]!.entries.map(entryText);
    expect(lead).toBe((credits.project as { summary: string }).summary);
    expect(open).toMatch(/^allineate is open source \(license Apache-2\.0\)\. Source code · how to cite/);
    expect(site).toBe(`This site: commit aaaaaaa · credits updated ${String(credits.updated)}`);
    expect(entryText(grouped(credits)[0]!.sections[0]!.entries[2]!)).toBe(`credits updated ${String(credits.updated)}`);
  });

  it('what people read is in American English: license, labeling', () => {
    const texts: string[] = [];
    for (const k of grouped(credits)) {
      texts.push(k.name);
      for (const s of k.sections) texts.push(s.title ?? '', s.intro ?? '', ...s.entries.map(entryText));
    }
    const british = texts.filter((t) => /licence|labelling/i.test(t));
    expect(british).toEqual([]);
  });
});

describe('the search', () => {
  const cats = grouped(credits);
  it('takes words, in any case', () => {
    expect(words('  ONNX   Runtime ')).toEqual(['onnx', 'runtime']);
    expect(words('')).toEqual([]);
  });

  it('counts the entries of each category that have every word', () => {
    const n = counts(cats, words('U-Net'));
    expect(n.about).toBe(0);
    expect(n.data).toBe(0);
    expect(n.models).toBeGreaterThanOrEqual(3); // the model and the papers
    expect(n.software).toBeGreaterThanOrEqual(2);
    const both = counts(cats, words('onnx runtime web'));
    const one = counts(cats, words('onnx'));
    for (const k of CATEGORIES) expect(both[k.key]!).toBeLessThanOrEqual(one[k.key]!);
    expect(Object.values(counts(cats, words('nothing-has-this')))).toEqual([0, 0, 0, 0, 0]);
  });

  it('finds the notes of credits.json too: the one on ontologies, the summary and the last line of AI use', () => {
    expect(counts(cats, words('Cell Ontology')).data).toBe(1);
    const ai = credits.ai as { summary: string; record: string };
    expect(counts(cats, words(ai.summary.slice(0, 40))).ai).toBe(1);
    expect(counts(cats, words(ai.record.slice(0, 40))).ai).toBe(1);
  });

  it('looks into the part of an entry that is closed', () => {
    const commit = credits.software_page[0]!.commit!.slice(0, 12); // Neuroglancer's commit, shown once the entry is open
    expect(counts(cats, words(commit))).toEqual({ about: 0, data: 0, models: 0, software: 1, ai: 0 });
  });
});

describe('the address of a category', () => {
  it('?about=<category>; another value opens the first', () => {
    expect(aboutIn('?about=data')).toBe('data');
    expect(aboutIn('?app=explore&about=models')).toBe('models');
    expect(aboutIn('?about=nonsense')).toBe('about');
    expect(aboutIn('?about')).toBe('about');
    expect(aboutIn('?app=explore')).toBeNull();
    expect(aboutIn('')).toBeNull();
  });

  it('is added, changed and taken out; the rest of the address stays as it was', () => {
    const at = 'https://example.org/allineate/?app=explore&q=a+b&x=%2F&explore#s=%7B%7D';
    const data = withAbout(at, 'data');
    expect(data).toBe('https://example.org/allineate/?app=explore&q=a+b&x=%2F&explore&about=data#s=%7B%7D');
    expect(withAbout(data, 'ai')).toBe('https://example.org/allineate/?app=explore&q=a+b&x=%2F&explore&about=ai#s=%7B%7D');
    expect(withAbout(data, null)).toBe(at);
    expect(withAbout('https://example.org/allineate/?about=data', null)).toBe('https://example.org/allineate/');
    expect(withAbout('https://example.org/allineate/', 'software')).toBe('https://example.org/allineate/?about=software');
  });

  it('the version of the site is named by its commit, but not in the preview of a pull request', () => {
    const v = { commit: '0123456789abcdef0123456789abcdef01234567' };
    expect(siteCommit(v, '/allineate/')).toBe(v.commit);
    expect(siteCommit(v, '/allineate/pr-529/')).toBe('');
    expect(siteCommit({ commit: 'unknown' }, '/allineate/')).toBe('');
    expect(siteCommit(null, '/allineate/')).toBe('');
  });
});

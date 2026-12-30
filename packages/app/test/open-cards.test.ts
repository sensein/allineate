import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseEntries } from '../src/entries.js';
import { samplesOf, slabsOfEntries, parseCatalog } from '../src/modes/catalog.js';
import { alongTheCut, canJoin, findSamples, meaningsIn, partsInWords, wordsOf } from '../src/open-cards.js';

const read = (f: string): unknown => JSON.parse(fs.readFileSync(new URL(`../../../datasets/${f}`, import.meta.url), 'utf8'));
const row = (sub: string, sample: string, stain: string) => ({ sub, sample, stain, sessions: ['s1'], strips: 2, bytes: 1 });
const slabs = samplesOf(parseCatalog({ slabs: ['133', '33', '3'].flatMap((n) => [row('A', n, 'YO'), row('A', n, 'NN')]) }).slabs);

describe('the cards of "Open an image"', () => {
  it('a slab is one card with its stains', () => {
    expect(slabs.map(wordsOf)).toEqual(['3', '33', '133'].map((n) => ({ name: `Slab ${n}`, has: 'YO · NN' })));
  });
  it('sections and photos can be chosen together, a slab and a volume with others cannot', () => {
    const rows = (f: string, id: string) => slabsOfEntries(parseEntries(read(`collections/${f}.json`), id).entries);
    expect(rows('001762', '001762').every(canJoin)).toBe(true);
    expect(rows('000108', '000108').every(canJoin)).toBe(true);
    expect(slabs.flatMap((s) => s.stains).some(canJoin)).toBe(false);
    expect(rows('000108-mri', '000108-mri').some(canJoin)).toBe(false);
  });
  it('finds a number, the exact one first, and every word', () => {
    expect(findSamples(slabs, '33').map((s) => s.sample)).toEqual(['33', '133']);
    expect(findSamples(slabs, ' slab  33 ').map((s) => s.sample)[0]).toBe('33');
    expect(findSamples(slabs, 'nn 133').map((s) => s.sample)).toEqual(['133']);
    expect(findSamples(slabs, 'lec')).toEqual([]);
    expect(findSamples(slabs, '')).toHaveLength(3);
  });
  it('the sections of the site stand along the cut, and their contrasts have words', () => {
    const { entries } = parseEntries(read('collections/001762.json'), '001762');
    const l = alongTheCut(samplesOf(slabsOfEntries(entries)));
    expect(l.slice(0, 4).map((s) => wordsOf(s).name)).toEqual(['Section c09s01', 'Section c19s01', 'Section c09s02', 'Section c19s02']);
    const m = meaningsIn(read('collections/index.json'), '001762');
    expect(m.get('DF')).toBe('dark field');
    expect(findSamples(l, 'dark field', m).every((s) => s.stains.some((x) => x.stain === 'DF'))).toBe(true);
    expect(meaningsIn({ datasets: [null, { id: 'x', contrasts: [null, { id: 1 }] }] }, 'x').size).toBe(0);
  });
  it('images of one section and contrast are told apart, and no two boxes of a card have the same words', () => {
    const { entries } = parseEntries(read('collections/001762.json'), '001762');
    const m = meaningsIn(read('collections/index.json'), '001762');
    const all = new Map(
      samplesOf(slabsOfEntries(entries)).map((s) => [wordsOf(s).name, s.stains.map((x) => partsInWords(x, s.stains, m))]),
    );
    expect(all.get('Section c19s73')).toContain('dark field, chunk 2');
    expect(all.get('Section c19s24')).toContain('bright field, run 1');
    expect(all.get('Section c19s10')).toEqual(['bright field', 'dark field']);
    for (const words of all.values()) expect(new Set(words).size).toBe(words.length);
  });
  it('samples without a stated place keep their order', () => {
    expect(alongTheCut(slabs).map((s) => s.sample)).toEqual(['3', '33', '133']);
  });
});

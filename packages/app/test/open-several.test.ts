import { describe, expect, it } from 'vitest';
import { namesOf, waysToSee } from '../src/open-several.js';

const zarr = (section?: string) => ({ zarr: true, section });
describe('several images chosen under "Open"', () => {
  it('sections of different numbers can be a stack, on each other, or side by side', () => {
    expect(waysToSee([zarr('20'), zarr('21')])).toEqual({
      asStack: 'One after the other, as a stack',
      opens: 'stack',
      notOn: '',
      notBeside: '',
    });
  });
  it('when it is not known that they are different sections, the files decide', () => {
    expect(waysToSee([zarr('20'), zarr('20')])).toMatchObject({ asStack: 'Together, as their files say', opens: '' });
    expect(waysToSee([zarr('20'), zarr()]).asStack).toBe('Together, as their files say');
  });
  it('names a few of them', () => {
    const l = ['a', 'b', 'c'].map((name) => ({ ...zarr(), name }));
    expect(namesOf(l)).toBe('a · b · c');
    expect(namesOf(l, 2)).toBe('a · b · and 1 more');
    expect(namesOf([zarr()])).toBe('');
  });
  it('says why a way is not there', () => {
    expect(waysToSee([zarr('1'), { zarr: false, section: '2' }]).notOn).toMatch(/Only OME-Zarr/);
    const many = Array.from({ length: 25 }, (_, i) => zarr(String(i)));
    expect(waysToSee(many)).toMatchObject({
      notOn: 'Up to 24 images can lie on each other.',
      notBeside: 'Up to 4 images can stand side by side.',
    });
  });
});

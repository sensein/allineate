import { describe, expect, it } from 'vitest';
import { member, parseJsonText, setMember, stringifyJsonText, toJsonNode, JsonTextError } from '../src/index.js';

describe('JSON with its number literals kept', () => {
  it('round-trips numbers exactly as written, and everything else as JSON.parse reads it', () => {
    const text =
      '{"a": 26.0, "b": [1, -2.50, 1e-06, 3E+2, 0], "s": "x\\"y\\\\z\\u00e9\\n", "u": "ü→", "t": true, "f": false, "n": null, "o": {}, "e": []}';
    const back = stringifyJsonText(parseJsonText(text));
    expect(back).toBe('{"a":26.0,"b":[1,-2.50,1e-06,3E+2,0],"s":"x\\"y\\\\zé\\n","u":"ü→","t":true,"f":false,"n":null,"o":{},"e":[]}');
    expect(JSON.parse(back)).toEqual(JSON.parse(text));
  });
  it('edits members in place, keeping their order', () => {
    const n = parseJsonText('{"x": 1.0, "y": {"z": 2.0}}');
    setMember(member(n, 'y')!, 'z', toJsonNode({ file: 'a/b' }));
    setMember(n, 'w', { t: 'str', v: 'new' });
    expect(stringifyJsonText(n)).toBe('{"x":1.0,"y":{"z":{"file":"a/b"}},"w":"new"}');
    expect(member(n, 'missing')).toBeUndefined();
  });
  it('refuses what is not strict JSON', () => {
    for (const bad of ['{"a": 1,}', '[1 2]', '{"a" 1}', '"open', '01', '{"a": NaN}', '[1] x', '{a: 1}', '"\\q"', '"\t"'])
      expect(() => parseJsonText(bad), bad).toThrow(JsonTextError);
    expect(() => parseJsonText('['.repeat(300) + ']'.repeat(300))).toThrow(/nested too deeply/);
  });
});

import { describe, expect, it } from 'vitest';
import { codeLines, PYTHON_EXAMPLE, RunCodes, pythonSettings, pythonValues, withValues } from '../src/python-run.js';
import { runProvenance } from '../src/proposals.js';
import { madeText } from '../src/history.js';

describe('settings that Python code names in its comments', () => {
  it('reads name, value, range and unit', () => {
    expect(pythonSettings(PYTHON_EXAMPLE)).toEqual({
      settings: [{ name: 'smooth', label: 'Smooth', type: 'number', default: 300, range: [0, 2000], unit: 'µm' }],
      problems: [],
    });
    expect(pythonSettings('#setting: min_size 0.5, -1 to 1').settings[0]).toEqual({
      name: 'min_size',
      label: 'Min size',
      type: 'number',
      default: 0.5,
      range: [-1, 1],
    });
  });
  it('says which line cannot be read, and leaves other comments alone', () => {
    const at = (line: string) => pythonSettings(`# a comment\n${line}`);
    expect(at('x = "# setting: a 1, 0 to 2"')).toEqual({ settings: [], problems: [] });
    for (const line of [
      '# setting: smooth',
      '# setting: __import__("js") 1, 0 to 2',
      '# setting: a 1e3, 0 to 2',
      '# setting: a 5, 0 to 2',
      '# setting: a 1, 2 to 0',
      '# setting: ng 1, 0 to 2',
      '# setting: a 1, 0 to 2 <img onerror=1>',
    ]) {
      const r = at(line);
      expect(r.settings, line).toEqual([]);
      expect(r.problems, line).toHaveLength(1);
      expect(r.problems[0]).toMatch(/^Line 2 of the code: /);
    }
    expect(pythonSettings('# setting: a 1, 0 to 2\n# setting: a 1, 0 to 2').problems[0]).toMatch(/taken/);
    expect(pythonSettings(Array.from({ length: 9 }, (_, i) => `# setting: a${i} 1, 0 to 2`).join('\n')).problems).toHaveLength(1);
  });
  it('gives the values: only named settings, only numbers in range', () => {
    expect(pythonValues(PYTHON_EXAMPLE)).toEqual({ smooth: 300 });
    expect(pythonValues(PYTHON_EXAMPLE, { smooth: 5, ng: 1 })).toEqual({ smooth: 5 });
    for (const smooth of [-1, 2001, NaN, '5', null]) expect(() => pythonValues(PYTHON_EXAMPLE, { smooth })).toThrow('Smooth: a number');
    expect(codeLines('a\nb\n\n')).toBe(2);
  });
  it('a kept shape names the code, not a model', () => {
    const p = runProvenance({ run: { model: 'python', code_sha256: 'ab'.repeat(32), settings: { smooth: 300 } } })!;
    expect(p).toMatchObject({ source: 'pseudo', tool: 'allineate.run', tool_version: 'python@abababababab' });
    expect(p.notes).toMatch(/^Python code/);
    expect(madeText({ source: 'pseudo', tool: 'allineate.run', tool_version: 'python@abababababab' } as never)).toBe(
      'Python code (allineate.run python@abababababab)',
    );
  });
});

describe('the code that drafted shapes', () => {
  const memory = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };
  it('stays through a reload, and the oldest goes first', () => {
    const s = memory();
    const a = new RunCodes(s, 2);
    for (const k of ['a', 'b', 'a', 'c']) a.put(k, `code ${k}`);
    const b = new RunCodes(s, 2);
    expect([b.get('a'), b.get('b'), b.get('c')]).toEqual(['code a', null, 'code c']);
  });
  it('works without storage, and with a broken one', () => {
    const full = {
      getItem: () => '{"no":1}',
      setItem: () => {
        throw new Error('full');
      },
    };
    for (const s of [null, full]) {
      const a = new RunCodes(s);
      a.put('a', 'x');
      expect(a.get('a')).toBe('x');
    }
  });
});

describe('withValues', () => {
  it('writes the settings of the run into the code, so that a layer is computed again with them', () => {
    const code = '# setting: cut 4, 0 to 9 um\r\nx = 1  # setting: cut 4\n# setting: low -1.5, -2 to 0\nprint(cut)';
    const got = withValues(code, { cut: 5.25, low: -0.0000001, no: 3 });
    expect(got).toBe('# setting: cut 5.25, 0 to 9 um\r\nx = 1  # setting: cut 4\n# setting: low -0.0000001, -2 to 0\nprint(cut)');
    expect(pythonValues(got)).toEqual({ cut: 5.25, low: -0.0000001 });
    expect(withValues('print(1)', { cut: 2 })).toBe('print(1)');
    expect(pythonValues(withValues('# setting: n 1, 0 to 1000', { n: 100 }))).toEqual({ n: 100 });
  });
});

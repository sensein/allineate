// Python in the Run tab (issue #450). Pure: the settings that a code names in its comments, and the example of this site. A comment is only
// read, never run: it gives a name, a number and a range, and the page draws a box for it.
import type { RunSetting } from '../../models/src/registry.js';

/** what the page offers before a person writes code of their own */
export const PYTHON_EXAMPLE = `# Tissue: the bright side of the smoothed image.
# A line like the next one makes a box in the Run tab.
# setting: smooth 300, 0 to 2000 um
v = await ng.read(depth=1)
# How far it is, from 0 to 1. The page draws only during an "await": put one in long loops.
await ng.progress(0.2, "Smoothing")
s = ng.util.sigma_vox(v, smooth)
g = ng.util.gaussian(v.data, s)
await ng.progress(0.8, "Finding the threshold")
t = ng.util.otsu(g[v.plane], mask=v.valid[v.plane])
print("bright side of", round(t, 2))
await ng.segmentation(g > t, view=v)
`;
/** more settings than this are not read */
export const PYTHON_SETTINGS = 8;
/** longer code is not run from the tab */
export const PYTHON_MAX = 200_000;

const NUM = String.raw`(-?\d{1,12}(?:\.\d{1,12})?)`;
const LINE = new RegExp(String.raw`^([A-Za-z][A-Za-z0-9_]{0,30})\s+${NUM}\s*,\s*${NUM}\s+to\s+${NUM}(?:\s+(\S{1,8}))?$`);

/** `# setting: smooth 300, 0 to 2000 um` gives a number named `smooth`; a line that cannot be read is a problem, in words */
export function pythonSettings(code: string): { settings: RunSetting[]; problems: string[] } {
  const settings: RunSetting[] = [];
  const problems: string[] = [];
  for (const [i, raw] of code.split(/\r?\n/).entries()) {
    const head = /^#\s*setting:/.exec(raw);
    if (!head) continue;
    const m = LINE.exec(raw.slice(head[0].length, 300).trim());
    const [name = '', v, lo, hi] = [m?.[1], Number(m?.[2]), Number(m?.[3]), Number(m?.[4])];
    const bad = (why: string) => problems.push(`Line ${i + 1} of the code: ${why}`);
    if (!m) bad('write a setting like "# setting: smooth 300, 0 to 2000 um".');
    else if (name === 'ng' || settings.some((s) => s.name === name)) bad(`the name ${name} is taken.`);
    else if (!(lo <= v && v <= hi)) bad(`${name}: ${v} is not from ${lo} to ${hi}.`);
    else if (settings.length >= PYTHON_SETTINGS) bad(`more than ${PYTHON_SETTINGS} settings.`);
    else {
      const text = name.replace(/_/g, ' ').trim();
      settings.push({
        name,
        label: text[0]!.toUpperCase() + text.slice(1),
        type: 'number',
        default: v,
        range: [lo, hi],
        ...(m[5] ? { unit: m[5].replace(/^um$/, 'µm') } : {}),
      });
    }
  }
  return { settings, problems };
}
/** the settings with what the person chose; a value that does not fit is refused */
export function pythonValues(code: string, chosen: Record<string, unknown> = {}): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of pythonSettings(code).settings) {
    const v = Object.hasOwn(chosen, s.name) ? chosen[s.name] : s.default;
    if (typeof v !== 'number' || !(v >= s.range![0] && v <= s.range![1]))
      throw new RangeError(`${s.label}: a number from ${s.range![0]} to ${s.range![1]}.`);
    out[s.name] = v;
  }
  return out;
}
/** the code with what the person chose in its setting lines: a layer keeps its code and is computed from it again, so the values must stand there */
export function withValues(code: string, values: Record<string, number>): string {
  return code
    .split(/(\r?\n)/)
    .map((raw) => {
      const head = /^#\s*setting:/.exec(raw);
      const name = head && LINE.exec(raw.slice(head[0].length, 300).trim())?.[1];
      if (!name || !Object.hasOwn(values, name)) return raw;
      const v = values[name]!.toFixed(12).replace(/\.?0+$/, ''); // the line takes no exponent
      return raw.replace(new RegExp(`(\\b${name}\\s+)-?[\\d.]+`), (_, a: string) => a + v);
    })
    .join('');
}
export const codeLines = (code: string): number => code.replace(/\s+$/, '').split('\n').length;

const CODES_KEY = 'hw-run-codes';
/** The code that drafted shapes, by its SHA-256: kept in this browser until the shapes are saved with it, also through a reload. The oldest go first */
export class RunCodes {
  private codes = new Map<string, string>();
  constructor(
    private store: Pick<Storage, 'getItem' | 'setItem'> | null,
    private most = 50,
    private chars = 1_000_000,
  ) {
    try {
      const all: unknown = JSON.parse(store?.getItem(CODES_KEY) ?? '[]');
      if (Array.isArray(all))
        for (const e of all) if (Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string') this.codes.set(e[0], e[1]);
    } catch {
      /* storage that is turned off, or of another form */
    }
  }
  get(sha256: string): string | null {
    return this.codes.get(sha256) ?? null;
  }
  put(sha256: string, code: string): void {
    this.codes.delete(sha256);
    this.codes.set(sha256, code);
    const size = () => [...this.codes.values()].reduce((n, c) => n + c.length, 0);
    while (this.codes.size > 1 && (this.codes.size > this.most || size() > this.chars)) this.codes.delete([...this.codes.keys()][0]!);
    try {
      this.store?.setItem(CODES_KEY, JSON.stringify([...this.codes]));
    } catch {
      /* no room: it is here until the page goes */
    }
  }
}

// Python in the Run tab (issue #450). Pure: the settings that a code names in its comments, and the example of this site. A comment is only
// read, never run: it gives a name, a number and a range, and the page draws a box for it.
import type { RunSetting } from '../../models/src/registry.js';

/** what the page offers before a person writes code of their own */
export const PYTHON_EXAMPLE = `# Tissue: the bright side of the smoothed image.
# A line like the next one makes a box in the Run tab.
# setting: smooth 300, 0 to 2000 um
v = await ng.read(depth=1)
s = ng.util.sigma_vox(v, smooth)
g = ng.util.gaussian(v.data, s)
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
export const codeLines = (code: string): number => code.replace(/\s+$/, '').split('\n').length;

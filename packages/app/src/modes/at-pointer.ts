// The label at the pointer: the brain region there (#419), then the shapes of people whose area holds the point. One label for both, in the
// page of the viewer. Names come from people's files: they are put in as text, and cut.
import { shownText } from '@allineate/annotate';
import { labelName } from './annotate-bars.js';

/** a shape under the pointer, as `at()` of packages/app/site/trace-ui.js gives it, the smallest first */
export interface ShapeAt {
  id: string;
  color: string;
  label: { text: string; source?: string };
  /** it cuts out of the others */
  cut: boolean;
  /** it was drawn on another image than the one of this view, and is dashed here: which, and how sure its place is */
  from?: string;
}
/** the region under the pointer, in lines, its name first */
export interface RegionAt {
  lines: string[];
  /** the same beside shapes: its name, what warns, and its atlas */
  brief: string[];
}
export interface AtPointer {
  /** null takes the mark of the region away */
  region(e: PointerAt | null): RegionAt | null;
  /** null: the person draws or drags, and nothing is said */
  shapes(x: number, y: number): readonly ShapeAt[] | null;
  nameOf(id: string): string | undefined;
  /** another text after each change of the shapes: their names can be other ones then */
  did(): string;
}
export type PointerAt = Pick<PointerEvent, 'clientX' | 'clientY' | 'target'>;
export interface NameLine {
  text: string;
  color?: string;
}

/** a region and shapes together */
const MOST = 4;
const NAME = 60;

/** the lines for the shapes; `room`: how many of them fit */
export function shapeLines(all: readonly ShapeAt[], room: number, nameOf: (id: string) => string | undefined): NameLine[] {
  const out = all.slice(0, room).map(({ id, color, label, cut, from }): NameLine => {
    const of = shownText(labelName(label), NAME);
    const name = shownText(nameOf(id) ?? of, NAME);
    // "Cortex 2" says its label already
    const own = name.replace(/ \d+$/, '').toLowerCase() !== of.toLowerCase() && name.toLowerCase() !== of.toLowerCase();
    return { color, text: `${name}${own && of ? ` (${of})` : ''}${cut ? ', cut out' : ''}${from ? ` · ${from}` : ''}` };
  });
  return all.length > room ? [...out, { text: `and ${all.length - room} more` }] : out;
}

/** Follows the pointer in the page of the viewer; `updated` calls back after each picture of the viewer, since what lies there can change. */
export function labelAtPointer(doc: Document, of: AtPointer, updated?: (f: () => void) => unknown): void {
  const win = doc.defaultView!;
  const tag = doc.createElement('div');
  tag.className = 'hw-region-name';
  tag.style.cssText =
    'position:fixed;z-index:10001;display:none;pointer-events:none;max-width:320px;padding:4px 8px;border-radius:5px;' +
    'background:rgba(0,0,0,.85);color:#fff;font:13px/1.35 system-ui,sans-serif;overflow-wrap:anywhere';
  doc.body.append(tag);
  let last: { clientX: number; clientY: number; target: EventTarget | null; touch: boolean; held: boolean } | null = null;
  let asked = 0;
  let shown = '';
  let names = new Map<string, string | undefined>();
  let did = '';
  const nameOf = (id: string) => {
    if (!names.has(id)) names.set(id, of.nameOf(id));
    return names.get(id);
  };
  const lineOf = ({ text, color }: NameLine, css: string) => {
    const line = doc.createElement('div');
    line.style.cssText = css;
    if (color) {
      const dot = doc.createElement('i');
      dot.style.cssText = 'display:inline-block;width:9px;height:9px;margin-right:6px;border-radius:50%;border:1px solid #fff8';
      dot.style.backgroundColor = color;
      line.append(dot);
    }
    line.append(text);
    return line;
  };
  function show() {
    asked = 0;
    const e = last;
    // a button is held: the person draws, or moves the image or a point
    const free = !!e && (e.touch || !e.held);
    let region: RegionAt | null = null;
    let shapes: readonly ShapeAt[] = [];
    try {
      const found = free ? of.shapes(e.clientX, e.clientY) : null;
      region = of.region(found ? e : null);
      // on touch only the region: a tap has its own work on a shape
      if (found && !e?.touch) shapes = found;
    } catch {
      /* the panels are being rebuilt: the next picture asks again */
    }
    if (!e || !(region || shapes.length)) {
      tag.style.display = 'none';
      return;
    }
    if (shapes.length && did !== of.did()) [did, names] = [of.did(), new Map()];
    const lines = shapeLines(shapes, MOST - (region ? 1 : 0), nameOf);
    const said = region ? (lines.length ? region.brief : region.lines) : [];
    const now = JSON.stringify([said, lines]);
    if (now !== shown) {
      shown = now;
      tag.replaceChildren(
        ...said.map((text, i) => lineOf({ text }, i ? 'font-size:12px;opacity:.85' : 'font-weight:600')),
        ...lines.map((l, i) => lineOf(l, region && !i ? 'margin-top:3px;padding-top:3px;border-top:1px solid #fff5' : '')),
      );
    }
    tag.style.display = 'block';
    tag.style.left = `${Math.max(4, Math.min(e.clientX + 14, win.innerWidth - tag.offsetWidth - 4))}px`;
    tag.style.top = `${e.clientY + 14 + tag.offsetHeight > win.innerHeight ? e.clientY - 14 - tag.offsetHeight : e.clientY + 14}px`;
  }
  const ask = () => {
    asked ||= win.requestAnimationFrame(show);
  };
  const point = (e: PointerEvent) => {
    last = { clientX: e.clientX, clientY: e.clientY, target: e.target, touch: e.pointerType === 'touch', held: !!e.buttons };
    ask();
  };
  for (const type of ['pointermove', 'pointerdown', 'pointerup'] as const) win.addEventListener(type, point, true);
  doc.documentElement.addEventListener('pointerleave', () => {
    if (last?.touch) return; // a finger that is lifted: the name stays until the next touch
    last = null;
    ask();
  });
  updated?.(() => last && !last.touch && ask());
}

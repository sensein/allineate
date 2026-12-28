// The outlines of a review on the panels of the viewer: a canvas over each cross-section, drawn again with each picture of the viewer.
// They are not layers of the view, so switching or hiding them is immediate, and nothing of the image is loaded again. Positions are in
// voxels of level 0 (an outline's plane and points), as the viewer counts them. The geometry is pure (packages/app/test/structures.test.ts).
import { AXES, IN_PLANE, type Axis, type Pair } from './set.js';

export interface DrawnShape {
  structure: string;
  /** shown beside the pointer when it is on the outline */
  name: string;
  color: string;
  axis: Axis;
  /** the plane it was made on, and the range in which it may be shown */
  at: number;
  shown: Pair | null;
  closed: boolean;
  rings: Pair[][];
}
export interface PanelView {
  width: number;
  height: number;
  /** per axis: the place at the middle of the panel, and its change per pixel to the right and down */
  mid: Record<Axis, number>;
  right: Record<Axis, number>;
  down: Record<Axis, number>;
  /** the axis the panel looks along; null when the cut is oblique */
  normal: Axis | null;
}
interface PanelLike {
  element: HTMLElement;
  sliceView?: { projectionParameters: { value: { logicalWidth: number; logicalHeight: number; invViewMatrix: ArrayLike<number> } } };
}
export interface OverlayViewer {
  display: { canvas?: HTMLCanvasElement; panels: Iterable<PanelLike>; updateFinished?: { add(f: () => void): () => unknown } };
  coordinateSpace: { value: { names: readonly string[] } };
  navigationState: {
    position: { value: ArrayLike<number> };
    pose: { displayDimensions: { value: { displayDimensionIndices: ArrayLike<number> } } };
  };
}

export function panelView(
  p: { logicalWidth: number; logicalHeight: number; invViewMatrix: ArrayLike<number> },
  names: readonly string[],
  shown: ArrayLike<number>,
  position: ArrayLike<number>,
): PanelView {
  const m = p.invViewMatrix;
  const v: PanelView = {
    width: p.logicalWidth,
    height: p.logicalHeight,
    mid: { z: 0, y: 0, x: 0 },
    right: { z: 0, y: 0, x: 0 },
    down: { z: 0, y: 0, x: 0 },
    normal: null,
  };
  for (const a of AXES) {
    const g = names.indexOf(a);
    const r = Array.from(shown).indexOf(g);
    if (g < 0) continue;
    if (r < 0 || r > 2) v.mid[a] = position[g] ?? 0;
    else [v.right[a], v.down[a], v.mid[a]] = [m[r]!, m[4 + r]!, m[12 + r]!];
  }
  const step = (a: Axis) => Math.hypot(v.right[a], v.down[a]);
  const flat = AXES.filter((a) => step(a) <= 1e-5 * Math.max(...AXES.map(step)));
  v.normal = flat.length === 1 ? flat[0]! : null;
  return v;
}
/** [a, b, c, d, e, f] of a canvas transform from the points of an outline on the plane of the panel to its pixels; null on another cut */
export function toPixels(v: PanelView, axis: Axis): [number, number, number, number, number, number] | null {
  if (v.normal !== axis) return null;
  const [p, q] = IN_PLANE[axis];
  const det = v.right[p] * v.down[q] - v.down[p] * v.right[q];
  if (!det) return null;
  const [a, b, c, d] = [v.down[q] / det, -v.right[q] / det, -v.down[p] / det, v.right[p] / det];
  return [a, b, c, d, v.width / 2 - a * v.mid[p] - c * v.mid[q], v.height / 2 - b * v.mid[p] - d * v.mid[q]];
}
/** Where a cut at `at` along `cut` crosses the area of an outline: pairs of places along the third axis (an open line: single places twice). */
export function crossings(s: Pick<DrawnShape, 'axis' | 'rings' | 'closed'>, cut: Axis, at: number): Pair[] {
  const k = IN_PLANE[s.axis].indexOf(cut);
  if (k < 0) return [];
  const ts: number[] = [];
  for (const r of s.rings)
    for (let i = 0; i < r.length - (s.closed ? 0 : 1); i++) {
      const p = r[i]!;
      const q = r[(i + 1) % r.length]!;
      const [u, w] = [p[k]! - at, q[k]! - at];
      if (u < 0 !== w < 0) ts.push(p[1 - k]! + ((q[1 - k]! - p[1 - k]!) * u) / (u - w));
    }
  ts.sort((a, b) => a - b);
  if (!s.closed) return ts.map((t) => [t, t]);
  const out: Pair[] = [];
  for (let i = 0; i + 1 < ts.length; i += 2) out.push([ts[i]!, ts[i + 1]!]);
  return out;
}
/** how a shape shows on a plane across its own axis: on it, near it (within its range), or not */
export function onPlane(s: Pick<DrawnShape, 'at' | 'shown'>, now: number): 'on' | 'near' | null {
  if (Math.floor(now) === Math.floor(s.at) || Math.abs(now - s.at) <= 0.5) return 'on';
  return s.shown && now >= s.shown[0] && now <= s.shown[1] ? 'near' : null;
}
export function boxOf(rings: readonly Pair[][]): { min: Pair; max: Pair } {
  const min: Pair = [Infinity, Infinity];
  const max: Pair = [-Infinity, -Infinity];
  for (const r of rings)
    for (const p of r)
      for (const k of [0, 1] as const) {
        if (p[k] < min[k]) min[k] = p[k];
        if (p[k] > max[k]) max[k] = p[k];
      }
  return { min, max };
}

/** How thick a drawn shape is: of a band its width, of a disc its radius; of a line, which has none, a tenth of its extent. */
const within = ([x, y]: Pair, r: readonly Pair[]): boolean => {
  let on = false;
  r.forEach(([ax, ay], i) => {
    const [bx, by] = r[(i + 1) % r.length]!;
    if (ay > y !== by > y && x < ax + ((y - ay) * (bx - ax)) / (by - ay)) on = !on;
  });
  return on;
};
export function thickness(rings: readonly Pair[][], closed: boolean): number {
  if (!closed) {
    const { min, max } = boxOf(rings);
    return Math.max(max[0] - min[0], max[1] - min[1]) / 10;
  }
  let [area, border] = [0, 0];
  for (const r of rings) {
    let sum = 0;
    r.forEach((p, i) => {
      const q = r[(i + 1) % r.length]!;
      sum += p[0] * q[1] - q[0] * p[1];
      border += Math.hypot(q[0] - p[0], q[1] - p[1]);
    });
    // a ring inside another one is a hole in it
    const inside = rings.filter((o) => o !== r && r[0] && within(r[0], o)).length;
    area += ((inside % 2 ? -1 : 1) * Math.abs(sum)) / 2;
  }
  return border ? (2 * area) / border : 0;
}
export interface Overlay {
  /** what to draw; the chosen structure stands out */
  set(shapes: readonly DrawnShape[], chosen: string | null): void;
  show(on: boolean): void;
  /** words for the four sides of a panel (top, right, bottom, left), or null */
  sides(f: ((v: PanelView) => [string, string, string, string] | null) | null): void;
  /** the first cross-section panel */
  view(): PanelView | null;
  redraw(): void;
  dispose(): void;
}
export function createOverlay(viewer: OverlayViewer, doc: Document): Overlay {
  let shapes: { s: DrawnShape; path: Path2D; box: { min: Pair; max: Pair } }[] = [];
  let chosen: string | null = null;
  let on = true;
  let sides: ((v: PanelView) => [string, string, string, string] | null) | null = null;
  const made = new Map<HTMLElement, HTMLCanvasElement>();
  const win = doc.defaultView as (Window & typeof globalThis) | null;
  const panels = () => [...viewer.display.panels].filter((p) => p.sliceView && p.element.getBoundingClientRect().width > 50);
  const viewOf = (p: PanelLike) =>
    panelView(
      p.sliceView!.projectionParameters.value,
      viewer.coordinateSpace.value.names,
      viewer.navigationState.pose.displayDimensions.value.displayDimensionIndices,
      viewer.navigationState.position.value,
    );
  function draw(p: PanelLike) {
    let c = made.get(p.element);
    if (!c) {
      c = doc.createElement('canvas');
      c.className = 'hw-outlines';
      c.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:0';
      p.element.prepend(c); // under the buttons and the scale bar of the panel
      made.set(p.element, c);
    }
    const v = viewOf(p);
    const k = win?.devicePixelRatio || 1;
    const [w, h] = [Math.round(v.width * k), Math.round(v.height * k)];
    if (c.width !== w || c.height !== h) [c.width, c.height] = [w, h];
    const g = c.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    g.setTransform(k, 0, 0, k, 0, 0);
    const words = sides?.(v);
    if (words) {
      g.font = '600 12px system-ui, sans-serif';
      g.lineJoin = 'round';
      g.textBaseline = 'middle';
      const at: [number, number, CanvasTextAlign][] = [
        [v.width / 2, 14, 'center'],
        [v.width - 8, v.height / 2, 'right'],
        [v.width / 2, v.height - 14, 'center'],
        [8, v.height / 2, 'left'],
      ];
      words.forEach((w, i) => {
        g.textAlign = at[i]![2];
        g.lineWidth = 4;
        g.strokeStyle = 'rgba(0,0,0,.75)';
        g.strokeText(w, at[i]![0], at[i]![1]);
        g.fillStyle = '#fff';
        g.fillText(w, at[i]![0], at[i]![1]);
      });
    }
    if (!on || !v.normal) return;
    g.lineJoin = 'round';
    for (const first of [false, true])
      for (const { s, path, box } of shapes) {
        if ((s.structure === chosen) !== first) continue;
        const line = new Path2D();
        let how: 'on' | 'near' | null = 'on';
        const m = toPixels(v, s.axis);
        if (m) {
          how = onPlane(s, v.mid[s.axis]);
          if (!how) continue;
          const xs = [box.min, box.max].flatMap(([a]) => [box.min, box.max].map(([, b]) => m[0] * a + m[2] * b + m[4]));
          const ys = [box.min, box.max].flatMap(([a]) => [box.min, box.max].map(([, b]) => m[1] * a + m[3] * b + m[5]));
          if (Math.max(...xs) < -9 || Math.min(...xs) > v.width + 9 || Math.max(...ys) < -9 || Math.min(...ys) > v.height + 9) continue;
          line.addPath(path, new DOMMatrix(m));
        } else {
          // on a cut across it, an outline is the line where its plane and the cut meet
          const third = IN_PLANE[s.axis].find((a) => a !== v.normal)!;
          const back = toPixels(v, v.normal)!;
          const [pa] = IN_PLANE[v.normal];
          for (const [t0, t1] of crossings(s, v.normal, v.mid[v.normal])) {
            const at = (t: number): Pair => {
              const [a, b] = pa === third ? [t, s.at] : [s.at, t];
              return [back[0] * a + back[2] * b + back[4], back[1] * a + back[3] * b + back[5]];
            };
            const [p0, p1] = [at(t0), at(t1)];
            line.moveTo(...p0);
            line.lineTo(...p1);
            for (const q of [p0, p1]) {
              line.moveTo(q[0] + 2.5, q[1]);
              line.arc(q[0], q[1], 2.5, 0, 2 * Math.PI);
            }
          }
        }
        const many = s.rings.length > 60;
        // from far away a thick line would hide the thing it goes around
        const px = m
          ? Math.max(Math.abs(m[0]), Math.abs(m[1]), Math.abs(m[2]), Math.abs(m[3])) *
            Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1])
          : 999;
        const thin = many || px < 120;
        if (how) drawn.push({ s, line, el: p.element });
        g.setLineDash(how === 'near' ? [7, 5] : []);
        if (first) {
          g.globalAlpha = 0.55;
          g.strokeStyle = '#000';
          g.lineWidth = thin ? 3 : 5;
          g.stroke(line);
        }
        g.globalAlpha = first ? 1 : 0.6;
        g.strokeStyle = s.color;
        g.lineWidth = first ? (thin ? 1.5 : 2.5) : 1.3;
        g.stroke(line);
      }
    g.globalAlpha = 1;
  }
  // the name of an outline beside the pointer
  let drawn: { s: DrawnShape; line: Path2D; el: HTMLElement }[] = [];
  const tag = doc.createElement('div');
  tag.className = 'hw-outline-name';
  tag.style.cssText =
    'position:fixed;z-index:20;display:none;pointer-events:none;padding:2px 7px;border-radius:5px;' +
    'background:rgba(0,0,0,.8);color:#fff;font:13px system-ui,sans-serif';
  doc.body.append(tag);
  let asked = 0;
  const point = (e: MouseEvent) => {
    if (asked) return;
    asked = requestAnimationFrame(() => {
      asked = 0;
      const p = on && !e.buttons ? panels().find((q) => q.element.contains(e.target as Node)) : undefined;
      const g = p && made.get(p.element)?.getContext('2d');
      let hit: DrawnShape | undefined;
      if (p && g) {
        const box = p.element.getBoundingClientRect();
        g.save();
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.lineWidth = 11;
        g.setLineDash([]);
        // the last one drawn lies on top
        for (const d of [...drawn].reverse())
          if (
            d.el === p.element &&
            g.isPointInStroke(d.line, e.clientX - box.left - p.element.clientLeft, e.clientY - box.top - p.element.clientTop)
          ) {
            hit = d.s;
            break;
          }
        g.restore();
      }
      tag.style.display = hit ? 'block' : 'none';
      if (!hit) return;
      tag.textContent = hit.name;
      tag.style.left = `${e.clientX + 14}px`;
      tag.style.top = `${e.clientY + 14}px`;
    });
  };
  win?.addEventListener('mousemove', point, true);
  function redraw() {
    try {
      drawn = [];
      const now = panels();
      for (const [el, c] of made)
        if (!now.some((p) => p.element === el)) {
          c.remove();
          made.delete(el);
        }
      now.forEach(draw);
    } catch {
      /* the panels are being rebuilt: the next picture draws them */
    }
  }
  const off = viewer.display.updateFinished?.add(redraw);
  return {
    set(list, who) {
      chosen = who;
      shapes = list.map((s) => {
        const path = new Path2D();
        for (const r of s.rings) {
          r.forEach((p, i) => (i ? path.lineTo(p[0], p[1]) : path.moveTo(p[0], p[1])));
          if (s.closed) path.closePath();
        }
        return { s, path, box: boxOf(s.rings) };
      });
      redraw();
    },
    show(v) {
      on = v;
      redraw();
    },
    sides(f) {
      sides = f;
      redraw();
    },
    view() {
      try {
        const p = panels()[0];
        return p ? viewOf(p) : null;
      } catch {
        return null;
      }
    },
    redraw,
    dispose() {
      off?.();
      win?.removeEventListener('mousemove', point, true);
      tag.remove();
      for (const c of made.values()) c.remove();
      made.clear();
    },
  };
}

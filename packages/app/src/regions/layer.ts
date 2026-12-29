// The regions on the panels of the viewer (issue #419): a canvas over each cross-section, like the outlines of a review
// (structures/overlay.ts), drawn again with each picture of the viewer. Switching or hiding them loads nothing of the image again.
import type { PointerAt, RegionAt } from '../modes/at-pointer.js';
import { panelView, toPixels, type OverlayViewer, type PanelView } from '../structures/overlay.js';
import { IN_PLANE, type Axis } from '../structures/set.js';

export interface DrawnRegion {
  id: number;
  color: string;
  /** dotted line: the file says not to use it. Dashes are for the shapes of another image (#461) */
  broken: boolean;
  /** in voxels of the viewer: right and down in its plane, x and y of an xy plane */
  path: Path2D;
  /** least right and down, most right and down */
  box: readonly [number, number, number, number];
}
export interface Look {
  /** 0 to 1 */
  alpha: number;
  fill: boolean;
}
export interface RegionLayer {
  /** what to draw at a plane of the viewer; null: nothing there */
  set(at: At | null, look: Look): void;
  redraw(): void;
  /** what is at the pointer, in lines, and its outline is drawn stronger; null: nothing there, or no pointer */
  mark(e: PointerAt | null): RegionAt | null;
  /** the views in which regions can be drawn: the axes that they look along, is one cut at a slant, and which layers of images are on in them */
  seen(): { axes: Axis[]; slanted: boolean; layers: string[] };
  dispose(): void;
}
/** the plane of a view: the axis that it looks along, its place on it, voxels per pixel, and does it show the MRI beside a slab, which has its own regions */
export interface ViewPlane {
  axis: Axis;
  at: number;
  zoom: number;
  mri: boolean;
}
/** the regions at a plane of the viewer */
type At = (p: ViewPlane) => readonly DrawnRegion[];
/** what is at a place of a plane (voxels, right and down): its region, and lines of text, the first of them its name */
export type Tell = (right: number, down: number, p: ViewPlane) => { id: number; lines: string[]; brief: string[] } | null;

/** how much of the opacity an area has, so that the image stays readable below it */
export const FILL = 0.35;
/** pictures of other slabs lie in the same panel space, but these regions are not theirs (compare/set-views.ts names the layers) */
const OTHER = /^view: (next|before|slab:)/;
const MRI = /^view: mri\b/;
type Managed = { name: string; visible: boolean };
type Panel = OverlayViewer['display']['panels'] extends Iterable<infer P> ? P : never;
const layersOf = (p: Panel): Managed[] =>
  (p.sliceView as unknown as { layerManager?: { managedLayers?: Managed[] } })?.layerManager?.managedLayers ?? [];

const isMri = (p: Panel) => layersOf(p).some((l) => l.visible && MRI.test(l.name));

/** dark lines get a light edge, and light ones a dark edge, so that they show on bright and on dark images */
const edgeOf = (color: string): string => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)) as [number, number, number];
  return 0.3 * r + 0.59 * g + 0.11 * b < 90 ? '#fff' : '#000';
};

/** `caption`: what a picture saved from the viewer says of the regions in it */
export function createRegionLayer(viewer: OverlayViewer, doc: Document, tell: Tell, caption: string): RegionLayer {
  let at: At | null = null;
  let look: Look = { alpha: 1, fill: false };
  let over = 0; // the region under the pointer
  const win = doc.defaultView as Window & typeof globalThis;
  const made = new Map<HTMLElement, HTMLCanvasElement>();
  const panels = () =>
    [...viewer.display.panels].filter(
      (p) => p.sliceView && p.element.getBoundingClientRect().width > 50 && !layersOf(p).some((l) => l.visible && OTHER.test(l.name)),
    );
  const viewOf = (p: Panel) =>
    panelView(
      p.sliceView!.projectionParameters.value,
      viewer.coordinateSpace.value.names,
      viewer.navigationState.pose.displayDimensions.value.displayDimensionIndices,
      viewer.navigationState.position.value,
    );
  /** the plane of a panel, and its pixels from voxels (right, down) in it; null on a slanted cut. An image of one plane may have no axis z */
  const pixels = (v: PanelView, mri: boolean): { plane: ViewPlane; m: [number, number, number, number, number, number] } | null => {
    const axis = v.normal ?? (viewer.coordinateSpace.value.names.includes('z') ? null : 'z');
    const m = axis && toPixels({ ...v, normal: axis }, axis); // from (down, right)
    if (!m) return null;
    const zoom = Math.max(...IN_PLANE[axis].map((a) => Math.hypot(v.right[a], v.down[a])));
    return { plane: { axis, at: v.mid[axis], zoom, mri }, m: [m[2], m[3], m[0], m[1], m[4], m[5]] };
  };

  function draw(p: Panel) {
    if (!at) return;
    const v = viewOf(p);
    const on = pixels(v, isMri(p));
    let c = made.get(p.element);
    if (!on) {
      // a canvas that is only cleared can keep its last picture on screen
      c?.remove();
      made.delete(p.element);
      return;
    }
    if (!c) {
      c = doc.createElement('canvas');
      c.className = 'hw-regions';
      c.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:0';
      p.element.prepend(c); // under the buttons and the scale bar of the panel
      made.set(p.element, c);
    }
    const k = win.devicePixelRatio || 1;
    const [w, h] = [Math.round(v.width * k), Math.round(v.height * k)];
    if (c.width !== w || c.height !== h) [c.width, c.height] = [w, h];
    const g = c.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    const { m } = on;
    g.setTransform(k, 0, 0, k, 0, 0);
    g.lineJoin = 'round';
    const seen = at(on.plane).filter(({ box }) => {
      const xs = [box[0], box[2]].flatMap((x) => [box[1], box[3]].map((y) => m[0] * x + m[2] * y + m[4]));
      const ys = [box[0], box[2]].flatMap((x) => [box[1], box[3]].map((y) => m[1] * x + m[3] * y + m[5]));
      return Math.max(...xs) > 0 && Math.min(...xs) < v.width && Math.max(...ys) > 0 && Math.min(...ys) < v.height;
    });
    for (const r of seen) {
      const line = new Path2D();
      line.addPath(r.path, new win.DOMMatrix(m));
      if (look.fill) {
        g.globalAlpha = look.alpha * FILL;
        g.fillStyle = r.color;
        g.fill(line, 'evenodd');
      }
      const wide = r.id === over ? 1.2 : 0;
      g.setLineDash(r.broken ? [0.1, 5.5] : []);
      g.lineCap = r.broken ? 'round' : 'butt';
      g.globalAlpha = look.alpha * 0.5;
      g.strokeStyle = edgeOf(r.color);
      g.lineWidth = 3.4 + wide;
      g.stroke(line);
      g.globalAlpha = look.alpha;
      g.strokeStyle = r.color;
      g.lineWidth = 1.6 + wide;
      g.stroke(line);
    }
  }
  // The camera of the viewer saves what is on its own canvas, which has no outline and none of the page's signs. The copy that it cuts out
  // for the file gets both: the outlines as they are on screen, and the sentence on what they are.
  const cut = win.createImageBitmap;
  const withRegions = async (...a: Parameters<typeof createImageBitmap>): Promise<ImageBitmap> => {
    const own = viewer.display.canvas;
    const plain = await (cut as (...q: unknown[]) => Promise<ImageBitmap>).apply(win, a);
    if (!at || !own || a[0] !== own) return plain;
    const c = doc.createElement('canvas');
    [c.width, c.height] = [plain.width, plain.height];
    const g = c.getContext('2d')!;
    g.drawImage(plain, 0, 0);
    const all = own.getBoundingClientRect();
    const k = own.width / all.width;
    const [x0, y0] = a.length > 3 ? [Number(a[1]), Number(a[2])] : [0, 0];
    for (const [el, drawn] of made) {
      const r = el.getBoundingClientRect();
      const [x, y] = [(r.left + el.clientLeft - all.left) * k - x0, (r.top + el.clientTop - all.top) * k - y0];
      g.drawImage(drawn, x, y, el.clientWidth * k, el.clientHeight * k);
    }
    const size = Math.max(11, Math.round(Math.min(c.height / 45, c.width / 40)));
    g.fillStyle = 'rgba(0,0,0,.75)';
    g.fillRect(0, 0, c.width, size * 1.9);
    g.font = `${size}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#ffd48a';
    g.fillText(caption, c.width / 2, size, c.width - size);
    return (cut as (q: HTMLCanvasElement) => Promise<ImageBitmap>).call(win, c);
  };
  win.createImageBitmap = withRegions as typeof createImageBitmap;
  function redraw() {
    try {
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

  function mark(e: PointerAt | null): RegionAt | null {
    const p = at && e ? panels().find((q) => q.element.contains(e.target as Node)) : undefined;
    let hit: ReturnType<Tell> = null;
    if (p && e) {
      const box = p.element.getBoundingClientRect();
      const on = pixels(viewOf(p), isMri(p));
      const m = on?.m;
      const det = m && m[0] * m[3] - m[1] * m[2];
      if (m && det) {
        const [px, py] = [e.clientX - box.left - p.element.clientLeft - m[4], e.clientY - box.top - p.element.clientTop - m[5]];
        hit = tell((m[3] * px - m[2] * py) / det, (m[0] * py - m[1] * px) / det, on.plane);
      }
    }
    if ((hit?.id ?? 0) !== over) {
      over = hit?.id ?? 0;
      redraw();
    }
    return hit;
  }
  const off = viewer.display.updateFinished?.add(redraw);
  return {
    set(f, l) {
      [at, look] = [f, l];
      if (!f) {
        // the canvases go, not only what is on them: a cleared one can stay on screen until something else is drawn
        over = 0;
        for (const c of made.values()) c.remove();
        made.clear();
      }
      redraw();
    },
    redraw,
    mark,
    seen() {
      try {
        const now = panels();
        const on = now.map((p) => pixels(viewOf(p), false)?.plane.axis);
        return {
          axes: [...new Set(on.flatMap((a) => a ?? []))],
          slanted: on.some((a) => !a),
          layers: [...new Set(now.flatMap((p) => layersOf(p).filter((l) => l.visible).map((l) => l.name)))], // prettier-ignore
        };
      } catch {
        return { axes: ['z'], slanted: false, layers: [] }; // the panels are being rebuilt
      }
    },
    dispose() {
      if (win.createImageBitmap === withRegions) win.createImageBitmap = cut;
      off?.();
      for (const c of made.values()) c.remove();
      made.clear();
    },
  };
}

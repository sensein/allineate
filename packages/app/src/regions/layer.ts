// The regions on the panels of the viewer (issue #419): a canvas over each cross-section, like the outlines of a review
// (structures/overlay.ts), drawn again with each picture of the viewer. Switching or hiding them loads nothing of the image again.
import { panelView, toPixels, type OverlayViewer, type PanelView } from '../structures/overlay.js';

export interface DrawnRegion {
  id: number;
  color: string;
  /** broken line: the file says not to use it */
  broken: boolean;
  /** in voxels of the viewer */
  path: Path2D;
  /** least x and y, most x and y */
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
  /** the views in which regions can be drawn: does one show their plane, and which layers of images are on in them */
  seen(): { flat: boolean; layers: string[] };
  dispose(): void;
}
/** the regions at a plane of the viewer; `mri`: in a view that shows the MRI, which has its own */
type At = (z: number, mri: boolean) => readonly DrawnRegion[];
/** what is at a place of the viewer (voxels): its region, and lines of text, the first of them its name */
export type Tell = (x: number, y: number, z: number, mri: boolean) => { id: number; lines: string[] } | null;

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
  /** the pixels of a panel from voxels (x, y) in the plane of the regions; null on another cut. An image of one plane may have no axis z */
  const pixels = (v: PanelView): [number, number, number, number, number, number] | null => {
    const m = toPixels(v.normal ? v : { ...v, normal: 'z' }, 'z'); // from (y, x)
    return m && [m[2], m[3], m[0], m[1], m[4], m[5]];
  };

  function draw(p: Panel) {
    if (!at) return;
    let c = made.get(p.element);
    if (!c) {
      c = doc.createElement('canvas');
      c.className = 'hw-regions';
      c.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:0';
      p.element.prepend(c); // under the buttons and the scale bar of the panel
      made.set(p.element, c);
    }
    const v = viewOf(p);
    const k = win.devicePixelRatio || 1;
    const [w, h] = [Math.round(v.width * k), Math.round(v.height * k)];
    if (c.width !== w || c.height !== h) [c.width, c.height] = [w, h];
    const g = c.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    const m = pixels(v);
    if (!m) return;
    g.setTransform(k, 0, 0, k, 0, 0);
    g.lineJoin = 'round';
    const seen = at(v.mid.z, isMri(p)).filter(({ box }) => {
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
      g.setLineDash(r.broken ? [6, 5] : []);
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

  // what is under the pointer, or under a finger that touches
  const tag = doc.createElement('div');
  tag.className = 'hw-region-name';
  tag.style.cssText =
    'position:fixed;z-index:20;display:none;pointer-events:none;max-width:320px;padding:4px 8px;border-radius:5px;' +
    'background:rgba(0,0,0,.85);color:#fff;font:13px/1.35 system-ui,sans-serif;overflow-wrap:anywhere';
  doc.body.append(tag);
  let asked = 0;
  function point(e: PointerEvent) {
    if (asked) return;
    asked = win.requestAnimationFrame(() => {
      asked = 0;
      const busy = e.buttons && e.pointerType !== 'touch';
      const p = at && !busy ? panels().find((q) => q.element.contains(e.target as Node)) : undefined;
      let hit: ReturnType<Tell> = null;
      if (p) {
        const box = p.element.getBoundingClientRect();
        const v = viewOf(p);
        const m = pixels(v);
        const det = m && m[0] * m[3] - m[1] * m[2];
        if (m && det) {
          const [px, py] = [e.clientX - box.left - p.element.clientLeft - m[4], e.clientY - box.top - p.element.clientTop - m[5]];
          hit = tell((m[3] * px - m[2] * py) / det, (m[0] * py - m[1] * px) / det, v.mid.z, isMri(p));
        }
      }
      if ((hit?.id ?? 0) !== over) {
        over = hit?.id ?? 0;
        redraw();
      }
      tag.style.display = hit ? 'block' : 'none';
      if (!hit) return;
      tag.replaceChildren(
        ...hit.lines.map((t, i) => {
          const line = doc.createElement('div');
          line.textContent = t;
          line.style.cssText = i ? 'font-size:12px;opacity:.85' : 'font-weight:600';
          return line;
        }),
      );
      tag.style.left = `${Math.max(4, Math.min(e.clientX + 14, win.innerWidth - tag.offsetWidth - 4))}px`;
      tag.style.top = `${e.clientY + 14 + tag.offsetHeight > win.innerHeight ? e.clientY - 14 - tag.offsetHeight : e.clientY + 14}px`;
    });
  }
  const leave = () => {
    tag.style.display = 'none';
    if (over) {
      over = 0;
      redraw();
    }
  };
  win.addEventListener('pointermove', point, true);
  win.addEventListener('pointerdown', point, true);
  doc.documentElement.addEventListener('pointerleave', leave);
  const off = viewer.display.updateFinished?.add(redraw);
  return {
    set(f, l) {
      [at, look] = [f, l];
      if (!f) {
        // the canvases go, not only what is on them: a cleared one can stay on screen until something else is drawn
        leave();
        for (const c of made.values()) c.remove();
        made.clear();
      }
      redraw();
    },
    redraw,
    seen() {
      try {
        const now = panels();
        return {
          flat: now.some((p) => pixels(viewOf(p))),
          layers: [...new Set(now.flatMap((p) => layersOf(p).filter((l) => l.visible).map((l) => l.name)))], // prettier-ignore
        };
      } catch {
        return { flat: true, layers: [] }; // the panels are being rebuilt
      }
    },
    dispose() {
      if (win.createImageBitmap === withRegions) win.createImageBitmap = cut;
      off?.();
      win.removeEventListener('pointermove', point, true);
      win.removeEventListener('pointerdown', point, true);
      doc.documentElement.removeEventListener('pointerleave', leave);
      tag.remove();
      for (const c of made.values()) c.remove();
      made.clear();
    },
  };
}

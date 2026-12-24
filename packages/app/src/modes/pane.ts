// The Python pane beside the viewer (issue #218): its open state and size, kept per browser. Pure, no DOM: unit tested in
// node (packages/app/test/pane.test.ts); ui.ts draws the pane, its divider and the handle.

/** localStorage key of the pane's state */
export const PANE_KEY = 'hw-py-pane';
/** narrowest pane width and lowest pane height (px) */
export const PANE_MIN_W = 300;
export const PANE_MIN_H = 160;
/** what the viewer keeps at least (px) when the pane grows (the grid in demo/modes.css holds it too, also on a window resize) */
export const VIEWER_MIN = 320;
/** an arrow key moves the divider by this much (px); with Shift, by PANE_BIG_STEP */
export const PANE_STEP = 20;
export const PANE_BIG_STEP = 80;

export interface PaneState {
  open: boolean;
  /** width beside the viewer (px); 0 means the default (40% of the window) */
  w: number;
  /** height below the viewer in the one-column layout (px); 0 means the default */
  h: number;
}

export const defaultPane = (): PaneState => ({ open: true, w: 0, h: 0 });

/** a stored size: 0 (the default) when missing or malformed, else at least `min` (a stored 5 px would hide the pane) */
const size = (x: unknown, min: number): number => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.max(min, Math.round(x)) : 0);

/** read the stored state; anything missing or malformed falls back to the default */
export function parsePane(raw: string | null | undefined): PaneState {
  const d = defaultPane();
  if (!raw) return d;
  try {
    const o = JSON.parse(raw) as Record<string, unknown> | null;
    if (!o || typeof o !== 'object') return d;
    return { open: typeof o.open === 'boolean' ? o.open : d.open, w: size(o.w, PANE_MIN_W), h: size(o.h, PANE_MIN_H) };
  } catch {
    return d;
  }
}

export const serializePane = (s: PaneState): string => JSON.stringify({ open: s.open, w: size(s.w, PANE_MIN_W), h: size(s.h, PANE_MIN_H) });

/** a pane size kept between `min` and what leaves the viewer VIEWER_MIN of `avail` (the space the viewer and the pane share) */
export function clampPane(x: number, avail: number, min: number): number {
  const max = Math.max(min, avail - VIEWER_MIN);
  return Math.round(Math.min(max, Math.max(min, x)));
}

/**
 * The new pane size after an arrow key on the handle, or null if the key does not resize in this layout. Beside the viewer
 * (the pane on the right) Left widens the pane and Right narrows it; below the viewer Up makes it taller and Down shorter.
 */
export function nudgePane(cur: number, key: string, shift: boolean, below: boolean): number | null {
  const step = shift ? PANE_BIG_STEP : PANE_STEP;
  const grow = below ? 'ArrowUp' : 'ArrowLeft';
  const shrink = below ? 'ArrowDown' : 'ArrowRight';
  if (key === grow) return cur + step;
  if (key === shrink) return cur - step;
  return null;
}

// The left panel of Explore (issue #272): the full list, thumbnails only, or closed; kept per browser.
export const LIST_KEY = 'hw-explore-panel';
/** from the widest to the narrowest */
export const LIST_WIDTHS = ['list', 'thumbs', 'closed'] as const;
export type ListWidth = (typeof LIST_WIDTHS)[number];
export const parseListWidth = (raw: string | null | undefined): ListWidth => LIST_WIDTHS.find((w) => w === raw) ?? 'list';
/** one step narrower (1) or wider (-1); stays at the ends */
export const stepListWidth = (w: ListWidth, by: 1 | -1): ListWidth => LIST_WIDTHS[LIST_WIDTHS.indexOf(w) + by] ?? w;
/** what the key goes to: list, thumbnails, closed, list, ... */
export const nextListWidth = (w: ListWidth): ListWidth => LIST_WIDTHS[(LIST_WIDTHS.indexOf(w) + 1) % LIST_WIDTHS.length]!;

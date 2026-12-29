// The left panel of Explore (issue #272): the full list, thumbnails only, or closed; kept per browser. Pure, no DOM.
export const LIST_KEY = 'hw-explore-panel';
/** from the widest to the narrowest */
export const LIST_WIDTHS = ['list', 'thumbs', 'closed'] as const;
export type ListWidth = (typeof LIST_WIDTHS)[number];
export const parseListWidth = (raw: string | null | undefined): ListWidth => LIST_WIDTHS.find((w) => w === raw) ?? 'list';
/** one step narrower (1) or wider (-1); stays at the ends */
export const stepListWidth = (w: ListWidth, by: 1 | -1): ListWidth => LIST_WIDTHS[LIST_WIDTHS.indexOf(w) + by] ?? w;
/** what the key goes to: list, thumbnails, closed, list, ... */
export const nextListWidth = (w: ListWidth): ListWidth => LIST_WIDTHS[(LIST_WIDTHS.indexOf(w) + 1) % LIST_WIDTHS.length]!;

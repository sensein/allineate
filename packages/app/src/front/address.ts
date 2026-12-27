// Which addresses show the front page (issue #289). Pure.

/** added by other sites to a link; they say nothing about what to open */
const TRACKING = /^(utm_\w+|fbclid|gclid|mc_[ce]id|ref)$/;
/** About and its category, which open over either page (demo/about.js, #444) */
const OVER = 'about';

/**
 * The bare address shows the front page. Any other one names something to open (a view, a sample, a dandiset, a mode) and goes to the app.
 */
export function wantsFront(at: { search: string; hash: string }): boolean {
  if (at.hash.replace(/^#/, '')) return false;
  return [...new URLSearchParams(at.search).keys()].every((k) => TRACKING.test(k) || k === OVER);
}

/** the heading of the front page, and its title in the browser's tab */
export const FRONT_TITLE = 'Allineate: See, Annotate, Train';

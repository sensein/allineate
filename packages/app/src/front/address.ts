// Which addresses show the front page (issue #289). Pure.

/** added by other sites to a link; they say nothing about what to open */
const TRACKING = /^(utm_\w+|fbclid|gclid|mc_[ce]id|ref)$/;

/**
 * The bare address shows the front page. Any other one names something to open (a view, a sample, a dandiset, a mode) and goes to the
 * app as before, old bookmarks with names we no longer know included.
 */
export function wantsFront(at: { search: string; hash: string }): boolean {
  if (at.hash.replace(/^#/, '')) return false;
  return [...new URLSearchParams(at.search).keys()].every((k) => TRACKING.test(k));
}

/** the heading of the front page, and its title in the browser's tab */
export const FRONT_TITLE = 'Allineate: See, Annotate, Train';

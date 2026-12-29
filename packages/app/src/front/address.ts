// Which addresses show the front page (issue #289), and the way back to it.

/** added by other sites to a link; they say nothing about what to open */
const TRACKING = /^(utm_\w+|fbclid|gclid|mc_[ce]id|ref)$/;
/** About and its category, which open over either page (packages/app/site/about.js, #444) */
const OVER = 'about';

/**
 * The bare address shows the front page. Any other one names something to open (a view, a sample, a dandiset, a mode) and goes to the app.
 */
export function wantsFront(at: { search: string; hash: string }): boolean {
  if (at.hash.replace(/^#/, '')) return false;
  return [...new URLSearchParams(at.search).keys()].every((k) => TRACKING.test(k) || k === OVER);
}

/** "Back" to the front page, from the app on the same page. A person with unsaved work may stay, so the app gets its address back first. */
export function leaveForFront(): void {
  history.pushState(null, '', '?app=explore');
  location.replace('./');
}

/** the heading of the front page, and its title in the browser's tab */
export const FRONT_TITLE = 'Allineate: See, Annotate, Share';

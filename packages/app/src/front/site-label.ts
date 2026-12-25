// The label of a site that is not the live one (issue #377): what it is, which version it shows, that drafts and settings here are
// separate (nested-site.ts in core), and the way to the live site. Above the front page, and below the app in every mode (front.css).
const REPO = 'https://github.com/sensein/allineate';

function link(href: string, text: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = text;
  a.target = '_blank'; // the page with its unsaved work stays open
  a.rel = 'noopener';
  return a;
}

/** @param site `staging` or `pr-<n>`, from `nestedSite` */
export function showSiteLabel(site: string): void {
  const bar = document.createElement('div');
  bar.id = 'site-label';
  bar.setAttribute('role', 'note');
  const what = document.createElement('b');
  const says = document.createElement('span');
  says.textContent = 'Drafts and settings here are separate from the live site.';
  const pr = /^pr-(\d+)$/.exec(site)?.[1];
  if (pr) what.append('Preview of ', link(`${REPO}/pull/${pr}`, `pull request ${pr}`));
  else what.textContent = 'Sandbox';
  bar.append(what, says, link('../', 'Open the live site'));
  document.body.append(bar);
  // a preview is built from a merge that GitHub makes for the test, so its commit would name nothing a person knows
  if (pr) return;
  void fetch('version.json')
    .then((r) => (r.ok ? r.json() : null))
    .then((v: { commit?: unknown } | null) => {
      if (typeof v?.commit === 'string' && /^[0-9a-f]{40}$/.test(v.commit))
        what.append(', commit ', link(`${REPO}/commit/${v.commit}`, v.commit.slice(0, 7)));
    })
    .catch(() => undefined);
}

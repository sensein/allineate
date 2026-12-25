// The app works only at a secure address (issue #405): https, or http on the computer itself. Everywhere else browsers leave out
// `crypto.subtle`, which images and files need, and service workers. start.ts asks here before it does anything else.

/** the computer itself: browsers trust these names without https */
const LOCAL = /^(?:(?:.+\.)?localhost\.?|127(?:\.\d+){3}|\[::1\])$/;

type Address = Pick<Location, 'href' | 'protocol' | 'hostname' | 'port'>;

/**
 * The same address with https, or null when the page stays where it is. The rule: an address with a port stays. It is somebody's own
 * server, and https, if there is any, has another port. Without a port it is a website, also in a preview or the sandbox.
 */
export function httpsAddress(at: Address): string | null {
  const stays = at.protocol !== 'http:' || at.port !== '' || LOCAL.test(at.hostname);
  return stays ? null : at.href.replace('http:', 'https:'); // the first one, so a link further on is kept as it is
}

/** The same page on the computer that serves it. */
export function localAddress(href: string): string {
  return Object.assign(new URL(href), { hostname: 'localhost', username: '', password: '', search: '', hash: '' }).href;
}

/** Says, instead of the page, why it cannot work here. */
function explain(w: Window): void {
  const make = (tag: string, ...kids: (string | Node)[]) => {
    const e = w.document.createElement(tag);
    e.append(...kids);
    return e;
  };
  const { protocol, hostname, href } = w.location;
  const off = 'Without https, the browser turns off parts that the page needs to show images.';
  let title = 'allineate needs a secure address';
  let text: (string | Node)[];
  if (protocol === 'http:' && !LOCAL.test(hostname))
    text = [
      `The address must start with https, not with http. ${off}`,
      `Do you serve the page yourself? On the computer that serves it, ${localAddress(href)} works too.`,
    ];
  else if (w.top !== w && !w.isSecureContext) {
    const own = make('a', 'Open allineate in its own tab');
    Object.assign(own, { href, target: '_blank', rel: 'noopener' });
    text = [`The address of the page around this one must start with https, not with http. ${off}`, own];
  } else {
    title = 'allineate needs a newer browser';
    text = ['This browser is too old for the page. Update it, or use another one.'];
  }
  const box = make('main', make('h1', title), ...text.map((x) => make('p', x)));
  box.id = 'needs-https';
  w.document.title = title;
  w.document.body.replaceChildren(box);
}

/**
 * Goes to the same address with https, or says why the page cannot work. When it does either, it throws: nothing after it runs, so
 * nothing is read or kept, the app does not start, and no error of the app covers the message.
 */
export function needSecureAddress(w: Window): void {
  const https = httpsAddress(w.location);
  if (!https && (w.crypto as Partial<Crypto> | undefined)?.subtle) return;
  if (https)
    w.location.replace(https); // the http address does not stay in the history, so Back does not lead to it
  else
    w.document.addEventListener('DOMContentLoaded', () => {
      try {
        explain(w);
      } catch {
        w.document.body.textContent = 'allineate cannot work here. It needs an address with https and a current browser.';
      }
      w.document.documentElement.hidden = false;
    });
  w.document.documentElement.hidden = true; // the app's page is not shown, not even for a moment
  throw new Error(
    https ? 'going to the same address with https' : 'allineate cannot start: no crypto.subtle (no https, or an old browser)',
  );
}

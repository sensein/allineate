// The app works only at a secure address (issue #405): https, or http on the computer itself. Everywhere else browsers leave out
// `crypto.subtle`, which images and files need, and service workers. start.ts asks here before it does anything else.

/** the computer itself: browsers trust these names without https */
const LOCAL = /^(?:(?:.+\.)?localhost|127(?:\.\d+){3}|\[::1\])$/;

type Address = Pick<Location, 'href' | 'protocol' | 'hostname' | 'port'>;

/**
 * The same address with https, or null when the page stays where it is. The rule: an address with a port stays. It is somebody's own
 * server, and https, if there is any, has another port. Without a port it is a website, also in a preview or the sandbox.
 */
export function httpsAddress(at: Address): string | null {
  const stays = at.protocol !== 'http:' || at.port !== '' || LOCAL.test(at.hostname);
  return stays ? null : at.href.replace('http:', 'https:'); // the first one, so a link further on is kept as it is
}

/** What the page says when it cannot work at its address. */
function message(w: Window): HTMLElement {
  const make = (tag: string, ...kids: (string | Node)[]) => {
    const e = w.document.createElement(tag);
    e.append(...kids);
    return e;
  };
  const { protocol, hostname, pathname, href } = w.location;
  const more = make('p');
  if (protocol === 'http:' && !LOCAL.test(hostname)) {
    const local = new URL(pathname, href);
    local.hostname = 'localhost';
    more.append(`Do you serve the page yourself? On the computer that serves it, ${local.href} works too.`);
  } else if (w.top !== w) {
    const own = make('a', 'Open allineate in its own tab') as HTMLAnchorElement;
    Object.assign(own, { href, target: '_blank', rel: 'noopener' });
    more.append('The page around this one has no secure address. ', own);
  }
  const box = make(
    'main',
    make('h1', 'allineate needs a secure address'),
    make(
      'p',
      'The address must start with https, not with http. Without https, the browser turns off parts that the page needs to show images.',
    ),
    more,
  );
  box.id = 'needs-https';
  return box;
}

/**
 * Goes to the same address with https, or says that the page needs one. When it does either, it throws: nothing after it runs, so
 * nothing is read or kept, the app does not start, and no error of the app covers the message.
 */
export function needSecureAddress(w: Window): void {
  const https = httpsAddress(w.location);
  if (!https && (w.crypto.subtle as SubtleCrypto | undefined)) return;
  const page = w.document.documentElement;
  page.hidden = true; // the app's page is not shown, not even for a moment
  if (https)
    w.location.replace(https); // the http address does not stay in the history, so Back does not lead to it
  else
    w.document.addEventListener('DOMContentLoaded', () => {
      w.document.body.replaceChildren(message(w));
      page.hidden = false;
    });
  throw new Error(https ? 'going to the same address with https' : 'allineate needs a secure address (https)');
}

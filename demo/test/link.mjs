// What a copied link holds (#466): its view, packed as Share writes it or written out.
import zlib from 'zlib';
/** the text of the view in a link */
export function textIn(url) {
  const s = new URLSearchParams(new URL(url).hash.slice(1)).get('s');
  return /^[\w-]+$/.test(s) ? zlib.inflateSync(Buffer.from(s, 'base64url')).toString() : s;
}
export const viewIn = (url) => JSON.parse(textIn(url));
/** the link with `view` in it, written out */
export const withView = (url, view = viewIn(url)) => `${url.replace(/#.*$/s, '')}#s=${encodeURIComponent(JSON.stringify(view))}`;
/** the part after # with `view` packed, as Share writes it */
export const packedHash = (view) => `#s=${zlib.deflateSync(JSON.stringify(view)).toString('base64url')}`;
/** for addInitScript: a browser that lets the page copy only in the click itself, as Safari does; `__asked`: each time the page asked, whether that was in the click, and the answer */
export const copyOnlyInClick = () => {
  if (!window.Clipboard) return;
  let inClick = false; const over = new MessageChannel(), asked = window.__asked = []; over.port1.onmessage = () => { inClick = false; };
  addEventListener('click', () => { inClick = true; over.port2.postMessage(0); }, true);
  for (const how of ['write', 'writeText']) { const real = Clipboard.prototype[how];
    Clipboard.prototype[how] = function (what) { const n = asked.push(`${how} ${inClick ? 'in the click' : 'late'}`) - 1, end = (e) => { asked[n] += e ? ': refused' : ': copied'; if (e) throw e; };
      return (inClick ? real.call(this, what) : Promise.reject(new DOMException('the click is over', 'NotAllowedError'))).then(() => end(), end); }; }
};
/** a browser that refuses to copy from now on, whichever way the page asks */
export const refuseCopy = () => { for (const how of ['write', 'writeText']) navigator.clipboard[how] = () => Promise.reject(new DOMException('refused', 'NotAllowedError')); };

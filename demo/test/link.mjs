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

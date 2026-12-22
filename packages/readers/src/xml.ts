// The start tags of an XML text with their attributes: all that OME-XML needs. A worker has no DOMParser. Entities other than the
// five of XML and numeric ones stay as written; nothing is fetched or expanded.
export interface Tag {
  name: string;
  attrs: Record<string, string>;
}
const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const text = (s: string) =>
  s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|\w+);/g, (m, e: string) => {
    if (e[0] !== '#') return NAMED[e] ?? m;
    const c = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return c <= 0x10ffff ? String.fromCodePoint(c) : m;
  });
/** Start tags in order; a namespace prefix is dropped. */
export function startTags(xml: string): Tag[] {
  const out: Tag[] = [];
  const clean = xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  for (const m of clean.matchAll(/<(?:[\w.-]+:)?([A-Za-z_][\w.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*\/?>/g)) {
    const attrs: Record<string, string> = {};
    for (const a of m[2]!.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]!] = text(a[2] ?? a[3] ?? '');
    out.push({ name: m[1]!, attrs });
  }
  return out;
}

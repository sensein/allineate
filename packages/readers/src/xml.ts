// The start tags of an XML text with their attributes: all that OME-XML needs. A worker has no DOMParser. Read once from start to end,
// so a damaged text costs no more than a good one. Entities other than the five of XML and numeric ones stay as written; nothing is
// fetched or expanded.
export interface Tag {
  name: string;
  attrs: Record<string, string>;
}
const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const text = (s: string) =>
  s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|\w{1,8});/g, (m, e: string) => {
    if (e[0] !== '#') return NAMED[e] ?? m;
    const c = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return c <= 0x10ffff ? String.fromCodePoint(c) : m;
  });
const SPACE = /\s/;
const NAME = /[\w:.-]/;
const local = (n: string) => n.slice(n.indexOf(':') + 1);

/** Start tags in order; a namespace prefix is dropped. An open comment or a broken tag ends the reading there. */
export function startTags(xml: string): Tag[] {
  const out: Tag[] = [];
  const n = xml.length;
  let i = 0;
  const skip = (re: RegExp) => {
    const a = i;
    while (i < n && re.test(xml[i]!)) i++;
    return xml.slice(a, i);
  };
  const past = (end: string) => {
    const e = xml.indexOf(end, i);
    i = e < 0 ? n : e + end.length;
  };
  while (i < n) {
    i = xml.indexOf('<', i);
    if (i < 0) break;
    if (xml.startsWith('<!--', i)) past('-->');
    else if (xml.startsWith('<![CDATA[', i)) past(']]>');
    else if (xml[i + 1] === '?' || xml[i + 1] === '!' || xml[i + 1] === '/') past('>');
    else {
      i++;
      const name = skip(NAME);
      if (!name) continue;
      const attrs: Record<string, string> = {};
      let good = true;
      for (;;) {
        skip(SPACE);
        if (i >= n) return out;
        if (xml[i] === '>') break;
        if (xml[i] === '/' && xml[i + 1] === '>') {
          i++;
          break;
        }
        const key = skip(NAME);
        skip(SPACE);
        const quote = xml[i + 1] !== undefined && key && xml[i] === '=' ? (i++, skip(SPACE), xml[i]) : '';
        if (quote !== '"' && quote !== "'") {
          good = false;
          past('>');
          i--;
          break;
        }
        const end = xml.indexOf(quote, i + 1);
        if (end < 0) return out;
        attrs[local(key)] = text(xml.slice(i + 1, end));
        i = end + 1;
      }
      i++;
      if (good) out.push({ name: local(name), attrs });
    }
  }
  return out;
}

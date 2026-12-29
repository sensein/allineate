// A text that is made after the click is copied in the click (packages/app/src/clipboard.ts, issue #466). In the page: tests/browser/fill_wait_test.mjs
// and link_contents_test.mjs.
import { describe, expect, it, vi } from 'vitest';
import { type ClipboardWindow, copyInClick } from '../src/clipboard.js';

/** a window whose clipboard takes the texts of `write` and `writeText`, or refuses */
function page({ item = true, write = true, writeText = true } = {}) {
  const has: string[] = [];
  const no = () => Promise.reject(new Error('refused'));
  const clipboard = {
    write: vi.fn(async ([i]: { data: Record<string, Promise<Blob>> }[]) => {
      if (!write) return no();
      has.push(`write ${await (await i!.data['text/plain']!).text()}`);
    }),
    writeText: vi.fn(async (t: string) => (writeText ? void has.push(`writeText ${t}`) : no())),
  };
  class ClipboardItem {
    constructor(readonly data: Record<string, Promise<Blob>>) {}
  }
  return { has, clipboard, w: { navigator: { clipboard }, Blob, ...(item ? { ClipboardItem } : {}) } as unknown as ClipboardWindow };
}
const later = (text: string) => new Promise<string>((ok) => setTimeout(() => ok(text), 20));

describe('a text that is made after the click', () => {
  it('the browser is asked at once, and gets the text when it is there', async () => {
    const { w, clipboard, has } = page();
    const copy = copyInClick(w);
    expect(clipboard.write).toHaveBeenCalledTimes(1);
    await copy(later('a link'));
    expect(has).toEqual(['write a link']);
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });
  it('a browser that has no such call, or refuses it, gets the text the plain way', async () => {
    for (const p of [page({ item: false }), page({ write: false })]) {
      await copyInClick(p.w)(later('a link'));
      expect(p.has).toEqual(['writeText a link']);
    }
  });
  it('says why a page at an address without https cannot copy', async () => {
    await expect(copyInClick({ navigator: {}, Blob } as unknown as ClipboardWindow)(later('a link'))).rejects.toThrow('https');
  });
  it('says when the browser refuses, and why there is no text', async () => {
    await expect(copyInClick(page({ write: false, writeText: false }).w)(later('a link'))).rejects.toThrow('refused');
    const p = page();
    await expect(copyInClick(p.w)(Promise.reject(new Error('too large')))).rejects.toThrow('too large');
    expect(p.has).toEqual([]);
  });
});

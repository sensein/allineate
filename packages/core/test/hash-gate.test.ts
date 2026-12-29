// The URL hash of a Neuroglancer page is kept from Neuroglancer until the hook has checked it (packages/core/src/hash-gate.ts,
// issues #69, #120): the hash a page is opened with, and every change after that. The browser side: tests/browser/state_guard_test.mjs.
import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { installHashGate, openedByShell, resolvedAddress, reloadAddress, withoutHash, type GateWindow } from '../src/index.js';

const SITE = 'https://site.example/app/';
const PAGE = `${SITE}ng/index.html`;
const LINK = '#!%7B%22layers%22:%5B%5D%7D';
const OTHER = '#!%7B%22layers%22:%5B%7B%22source%22:%22precomputed://https://other.example/x%22%7D%5D%7D';
type Win = EventTarget & GateWindow;
const denied = () => {
  throw new DOMException('cross-origin', 'SecurityError');
};
/** a window at `href`; its address and history entry change with replaceState, as a browser's do: never to another host */
function win(href: string, o: { state?: unknown; parent?: unknown; src?: string } = {}): Win {
  const w = new EventTarget() as Win;
  const at = (u: string) => {
    const { href, hash, pathname, search, origin } = new URL(u);
    w.location = { href, hash, pathname, search, origin } as Win['location'];
  };
  at(href);
  w.parent = o.parent === undefined ? w : o.parent;
  w.frameElement = o.src === undefined ? null : { src: new URL(o.src, SITE).href };
  w.history = {
    state: o.state ?? null,
    replaceState(state, _unused, url) {
      const to = new URL(url, w.location.href);
      if (to.origin !== w.location.origin) throw new DOMException(`cannot be created: ${to.href}`, 'SecurityError');
      this.state = state;
      at(to.href);
    },
  };
  return w;
}
const refused = vi.fn();
const install = (w: Win) => installHashGate(w, refused);
/** sets the hash as a page that opened this one can, and tells the listeners */
function change(w: Win, hash: string, seenAs = hash): void {
  const newURL = PAGE + hash;
  w.location = { ...w.location, hash: seenAs };
  w.dispatchEvent(Object.assign(new Event('hashchange'), { newURL }));
}
/** what Neuroglancer does as it starts: it sets window.viewer and reads the address in the same step */
function neuroglancerReads(w: Win): string {
  const viewer = { state: {} };
  w.viewer = viewer;
  expect(w.viewer).toBe(viewer);
  return /#.*$/.exec(w.location.href)?.[0] ?? '';
}

describe('the hash a page is opened with (issue #120)', () => {
  it('is kept for the hook and out of the address bar, where Neuroglancer reads it as it starts', () => {
    const w = win(`${PAGE}?x=1${LINK}`);
    const gate = install(w);
    expect(gate.opened).toBe(LINK);
    expect(w.__hwHashGate).toBe(gate);
    expect(w.location.href).toBe(`${PAGE}?x=1`);
    expect(w.location.hash).toBe('');
    expect(neuroglancerReads(w)).toBe('');
  });
  it('is kept in every form, also an address that Neuroglancer would fetch', () => {
    for (const h of ['#!https://evil.example/state.json', '#!+{}', "#!{'a':1}", '#s=x', '#!']) {
      const w = win(PAGE + h);
      expect(install(w).opened).toBe(h);
      expect(w.location.hash).toBe('');
    }
  });
  it('is kept at every address that gives the page, also one whose path begins with two slashes', () => {
    for (const page of ['https://site.example//app/ng/index.html', 'https://site.example//ng/', `${PAGE}/`, `${PAGE}?a=//b`]) {
      const w = win(page + LINK);
      expect(install(w).opened).toBe(LINK);
      expect(w.location.href).toBe(page);
      expect(neuroglancerReads(w)).toBe('');
    }
    expect(withoutHash(`https://site.example//a?b=#!{"c":"#d\n"}`)).toBe('https://site.example//a?b=');
  });
  it('a page opened without one keeps nothing and changes nothing', () => {
    for (const href of [PAGE, PAGE + '#']) {
      const w = win(href, { state: { mine: 1 } });
      expect(install(w).opened).toBeNull();
      expect([w.location.href, w.history.state, w.__hwOpenedAt]).toEqual([href, { mine: 1 }, undefined]);
    }
  });
  it('the reload of a first visit goes to the full address again (#73)', () => {
    const w = win(`${PAGE}?x=1#!{"layers":[{"source":"precomputed://${PAGE}virtual/slab/a"}]}`);
    const opened = w.location.href;
    install(w);
    expect(reloadAddress(w.location.href)).toBeNull();
    expect(reloadAddress(w.location.href, w.__hwOpenedAt)).toBe(opened);
  });
  it('a reload while the page starts finds the link again; a link in the address bar counts first', () => {
    const first = win(PAGE + LINK);
    install(first);
    const again = win(first.location.href, { state: first.history.state });
    expect(install(again).opened).toBe(LINK);
    expect(again.__hwOpenedAt).toBe(PAGE + LINK);
    expect(install(win(PAGE + '#!{}', { state: first.history.state })).opened).toBe('#!{}');
    expect(install(win(PAGE, { state: { hwOpened: 7 } })).opened).toBeNull();
  });
});

describe('while Neuroglancer starts (issue #568)', () => {
  it('it writes no address, so a page that loads again then finds the view it was opened with; our own scripts do', () => {
    const shell = { __shell: {}, location: { origin: new URL(SITE).origin } };
    const checked = () => win(`${PAGE}?embedded=1${LINK}`, { parent: shell, src: `ng/index.html?embedded=1${LINK}` });
    for (const [w, hash] of [
      [win(PAGE + LINK), ''],
      [checked(), LINK],
    ] as const) {
      const gate = install(w);
      w.history.replaceState(null, '', '#!%7B%7D'); // as Neuroglancer writes it
      expect([gate.starts, w.location.hash]).toEqual([true, hash]);
      if (gate.opened) expect(install(win(PAGE, { state: w.history.state })).opened).toBe(LINK);
      w.history.replaceState(null, '', PAGE + OTHER);
      expect(w.location.hash).toBe(OTHER);
      gate.starts = false; // the hook, once Neuroglancer has the view
      w.history.replaceState(null, '', LINK);
      expect(w.location.hash).toBe(LINK);
    }
  });
  it('a reload that was asked for right before its first address still finds the view', () => {
    const w = win(PAGE + LINK);
    install(w).starts = false;
    w.history.replaceState(null, '', OTHER); // Neuroglancer, while the browser already loads PAGE again
    expect(w.location.hash).toBe(OTHER);
    expect(install(win(PAGE, { state: w.history.state })).opened).toBe(OTHER);
  });
  it('a page that was opened without a view writes at once', () => {
    const w = win(PAGE);
    install(w);
    w.history.replaceState(null, '', LINK);
    expect(w.location.hash).toBe(LINK);
  });
});

describe('a gate that cannot keep the hash', () => {
  const throws = (w: Win) => (w.history.replaceState = denied);
  const ignores = (w: Win) => (w.history.replaceState = () => {}); // as a browser does after too many changes in a row
  it('says so, throws, and lets no Neuroglancer start', () => {
    for (const broken of [throws, ignores]) {
      refused.mockClear();
      const w = win(PAGE + LINK);
      broken(w);
      expect(() => install(w)).toThrow();
      expect(refused).toHaveBeenCalledOnce();
      expect(() => neuroglancerReads(w)).toThrow(); // had its scripts run after all
      expect(w.viewer).toBeUndefined();
      const neuroglancer = vi.fn(); // and later changes stay out too: the listener is there
      w.addEventListener('hashchange', neuroglancer, false);
      change(w, OTHER);
      expect(neuroglancer).not.toHaveBeenCalled();
      expect(w.__hwHashGate!.hash).toBe(OTHER);
    }
  });
  it('a page without a link needs nothing of it', () => {
    refused.mockClear();
    const w = win(PAGE);
    throws(w);
    expect(install(w).opened).toBeNull();
    expect(neuroglancerReads(w)).toBe('');
    expect(refused).not.toHaveBeenCalled();
  });
});

describe('the frame of the app page, which has checked the link', () => {
  const shell = { __shell: {}, location: { origin: 'https://site.example' } };
  const FRAME = `${PAGE}?embedded=1`;
  /** a window of another site: only a few names can be read, among them those of its own frames; the rest throws */
  const foreign = (frames: Record<string, unknown> = {}) =>
    new Proxy(
      { location: new Proxy({}, { get: denied }), ...frames },
      { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : denied()) },
    );
  it('keeps its hash for Neuroglancer', () => {
    const w = win(FRAME + LINK, { parent: shell, src: `ng/index.html?embedded=1${LINK}` });
    expect(install(w).opened).toBeNull();
    expect(w.__hwHashGate!.passed).toBe(LINK);
    expect(neuroglancerReads(w)).toBe(LINK);
  });
  it('is told from a page that only says so: a tab of its own, a frame of another page or of another site', () => {
    expect(openedByShell(win(FRAME, { parent: shell }))).toBe(true);
    for (const w of [
      win(PAGE, { parent: shell }),
      win(FRAME),
      win(FRAME, { parent: { location: shell.location } }),
      win(FRAME, { parent: foreign() }),
      win(FRAME, { parent: foreign({ __shell: { frame: 'of the other site, by that name' } }) }),
    ]) {
      expect(openedByShell(w)).toBe(false);
      w.location = { ...w.location, href: w.location.href + LINK, hash: LINK };
      expect(install(w).opened).toBe(LINK);
      expect(neuroglancerReads(w)).toBe('');
    }
  });
  it('sent to another address by a page around the app page, it has a hash that nobody checked', () => {
    for (const src of [`ng/index.html?embedded=1${LINK}`, 'ng/index.html?embedded=1', '', undefined]) {
      const w = win(FRAME + OTHER, { parent: shell, src });
      expect(install(w).opened).toBe(OTHER);
      expect(neuroglancerReads(w)).toBe('');
    }
  });
  it('after its own reload, passes the hash that the hook wrote for it and no other', () => {
    const src = `ng/index.html?embedded=1${LINK}`;
    const now = '#!%7B%22layers%22:%5B%7B%7D%5D%7D';
    expect(install(win(FRAME + now, { parent: shell, src, state: { hwChecked: now } })).opened).toBeNull();
    expect(install(win(FRAME + OTHER, { parent: shell, src, state: { hwChecked: now } })).opened).toBe(OTHER);
    expect(install(win(PAGE + now, { state: { hwChecked: now } })).opened).toBe(now); // not in the app page
  });
});

describe('a changed hash (issue #69)', () => {
  it('goes to the hook and not to Neuroglancer, whose listener comes later', () => {
    const w = win(PAGE);
    const gate = install(w);
    const neuroglancer = vi.fn();
    w.addEventListener('hashchange', neuroglancer, false);
    change(w, LINK);
    expect(gate.hash).toBe(LINK); // waits for the hook
    const seen: string[] = [];
    gate.onHash = (h) => void seen.push(h);
    change(w, '#!+{}');
    expect(seen).toEqual(['#!+{}']);
    expect(neuroglancer).not.toHaveBeenCalled();
  });
  it('is the one the event names, whatever Neuroglancer has written into the address bar since', () => {
    const w = win(PAGE);
    const gate = install(w);
    change(w, '#!{"new":1}', '#!{"written":"by Neuroglancer"}');
    expect(gate.hash).toBe('#!{%22new%22:1}');
  });
  it("set while Neuroglancer's scripts are still loading, is out of the address bar when Neuroglancer reads it", () => {
    const parent = { __shell: {}, location: { origin: 'https://site.example' } };
    const direct = win(PAGE);
    const embedded = win(`${PAGE}?embedded=1${LINK}`, { parent, src: `ng/index.html?embedded=1${LINK}` });
    for (const [w, reads] of [
      [direct, ''],
      [embedded, LINK],
    ] as const) {
      const gate = install(w);
      w.history.replaceState(null, '', withoutHash(w.location.href) + OTHER); // no event yet
      expect(neuroglancerReads(w)).toBe(reads);
      expect(gate.hash).toBe(OTHER); // for the hook
    }
  });
});

describe('the plain form of an address', () => {
  it('has no empty path part and no encoded slash, which lead "../" to another place', () => {
    for (const p of [
      '/app/ng//index.html',
      '//app/ng/index.html',
      '/app/ng/%2F/index.html',
      '/app/ng/.%2findex.html',
      '/app/ng/x/..%2F/index.html',
    ]) {
      const plain = resolvedAddress(`https://site.example${p}?x=//1${LINK}`);
      expect(plain).toBe(`${PAGE}?x=//1${LINK}`);
      expect(resolvedAddress(plain)).toBe(plain);
    }
  });
  it('of a plain address is that address', () => {
    for (const a of [PAGE, `${PAGE}#`, `${SITE}ng/?a=b%2Fc#!{"d":"//e%2F"}`]) expect(resolvedAddress(a)).toBe(new URL(a).href);
  });
});

describe('packages/app/site/ng-early.js, the script in the page', () => {
  const source = (s: string) => fs.readFileSync(new URL(`../../../packages/app/site/${s}`, import.meta.url), 'utf8');
  /** a page at `href` that runs `scripts` in turn, as a browser does until stop() */
  const run = (href: string, scripts: string[], w = win(href)) => {
    const body = { text: '', replaceChildren: (p: { textContent: string }) => void (body.text = p.textContent) };
    const went: string[] = [];
    let stopped = false;
    const document = { currentScript: null, body, createElement: () => ({ setAttribute: () => {}, textContent: '' }) };
    Object.assign(w, { stop: () => (stopped = true) });
    w.location = { ...w.location, replace: (to: string) => void went.push(to) } as Win['location'];
    const errors: unknown[] = [];
    for (const s of scripts) {
      if (stopped) break;
      try {
        vm.runInNewContext(source(s), { window: w, document, crypto, URL, URLSearchParams, location: w.location, history: w.history });
      } catch (e) {
        errors.push(e);
      }
    }
    return { w, body, went, errors, stopped };
  };
  it('is a classic script that installs the gate', () => {
    expect(source('ng-early.js')).not.toMatch(/^\s*(import|export)\b/m);
    const { w, body, went, errors, stopped } = run(PAGE + LINK, ['ng-early.js']);
    expect(w.__hwHashGate!.opened).toBe(LINK);
    expect(w.location.hash).toBe('');
    expect([body.text, went, errors, stopped]).toEqual(['', [], [], false]);
  });
  it('stops the page with a message when it cannot keep the link', () => {
    const w = win(PAGE + LINK);
    w.history.replaceState = denied;
    const { body, errors, stopped } = run(PAGE + LINK, ['ng-early.js'], w);
    expect(stopped).toBe(true);
    expect(errors).toHaveLength(1);
    expect(body.text).toMatch(/^The link in this address could not be checked, so nothing was loaded\./);
  });
  it('opens the page again at its plain address when "../" would lead elsewhere, with the link', () => {
    const { w, went, stopped } = run(`https://site.example/app/ng//index.html?x=1${LINK}`, ['ng-early.js']);
    expect([went, stopped, w.location.hash]).toEqual([[`${PAGE}?x=1${LINK}`], true, '']);
  });
  it('the page-token script, which runs after it, leaves the full opening address for the first reload', () => {
    const link = `${PAGE}#!{%22layers%22:[{%22source%22:%22precomputed://https://site.example/app/virtual/slab/a%22}]}`;
    for (const order of [
      ['ng-early.js', 'ng-token.js'],
      ['ng-token.js', 'ng-early.js'],
    ]) {
      const { w } = run(link, order);
      expect(w.location.hash).toBe('');
      expect(decodeURIComponent(reloadAddress(w.location.href, w.__hwOpenedAt)!)).toMatch(/#!.*virtual\/([0-9a-f]{32}\/)?slab\/a/);
    }
    expect(run(PAGE, ['ng-early.js', 'ng-token.js']).w.__hwOpenedAt).toBe(PAGE);
  });
  it('the page-token script points the hash that the app page checked at this page, also when another one was set since', () => {
    const parent = { __shell: {}, location: { origin: 'https://site.example' } };
    const hash = '#!' + encodeURIComponent('{"layers":[{"source":"precomputed://https://site.example/app/virtual/slab/a"}]}');
    const src = `//app/ng/index.html?embedded=1${hash}`;
    for (const set of ['', OTHER]) {
      // an app page whose own address begins with two slashes: the frame's does too
      const href = `https://site.example${src}`;
      const w = win(href, { parent });
      w.frameElement = { src: href };
      run(href, ['ng-early.js'], w);
      if (set) w.history.replaceState(null, '', withoutHash(w.location.href) + set);
      const { errors } = run(href, ['ng-token.js'], w);
      expect(errors).toEqual([]);
      const reads = neuroglancerReads(w);
      expect(decodeURIComponent(reads)).toMatch(
        /^#!\{"layers":\[\{"source":"precomputed:\/\/https:\/\/site\.example\/+(app\/)?virtual\/[0-9a-f]{32}\/slab\/a"\}\]\}$/,
      );
      expect(w.__hwOpenedAt).toBe(withoutHash(href) + reads);
    }
  });
});

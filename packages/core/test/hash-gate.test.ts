// The URL hash of a Neuroglancer page is kept from Neuroglancer until the hook has checked it (packages/core/src/hash-gate.ts,
// issues #69, #120): the hash a page is opened with, and every change after that. The browser side: demo/test/state_guard_test.mjs.
import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { installHashGate, openedByShell, reloadAddress, type GateWindow } from '../src/index.js';

const PAGE = 'https://site.example/app/ng/index.html';
const LINK = '#!%7B%22layers%22:%5B%5D%7D';
type Win = EventTarget & GateWindow;
/** a window at `href`; its address and history entry change with replaceState, as a browser's do */
function win(href: string, o: { state?: unknown; parent?: unknown } = {}): Win {
  const w = new EventTarget() as Win;
  const at = (u: string) => {
    const { href, hash, pathname, search } = new URL(u);
    w.location = { href, hash, pathname, search };
  };
  at(href);
  w.parent = o.parent === undefined ? w : o.parent;
  w.history = {
    state: o.state ?? null,
    replaceState(state, _unused, url) {
      this.state = state;
      at(new URL(url, w.location.href).href);
    },
  };
  return w;
}
/** sets the hash as a page that opened this one can, and tells the listeners */
function change(w: Win, hash: string, seenAs = hash): void {
  const newURL = PAGE + hash;
  w.location = { ...w.location, hash: seenAs };
  w.dispatchEvent(Object.assign(new Event('hashchange'), { newURL }));
}

describe('the hash a page is opened with (issue #120)', () => {
  it('is kept for the hook and out of the address bar, where Neuroglancer reads it as it starts', () => {
    const w = win(`${PAGE}?x=1${LINK}`);
    const gate = installHashGate(w);
    expect(gate.opened).toBe(LINK);
    expect(w.__hwHashGate).toBe(gate);
    expect(w.location.href).toBe(`${PAGE}?x=1`);
    expect(w.location.hash).toBe('');
  });
  it('is kept in every form, also an address that Neuroglancer would fetch', () => {
    for (const h of ['#!https://evil.example/state.json', '#!+{}', "#!{'a':1}", '#s=x', '#!']) {
      const w = win(PAGE + h);
      expect(installHashGate(w).opened).toBe(h);
      expect(w.location.hash).toBe('');
    }
  });
  it('a page opened without one keeps nothing and changes nothing', () => {
    for (const href of [PAGE, PAGE + '#']) {
      const w = win(href, { state: { mine: 1 } });
      expect(installHashGate(w).opened).toBeNull();
      expect([w.location.href, w.history.state, w.__hwOpenedAt]).toEqual([href, { mine: 1 }, undefined]);
    }
  });
  it('the reload of a first visit goes to the full address again (#73)', () => {
    const w = win(`${PAGE}?x=1#!{"layers":[{"source":"precomputed://${PAGE}virtual/slab/a"}]}`);
    const opened = w.location.href;
    installHashGate(w);
    expect(reloadAddress(w.location.href)).toBeNull();
    expect(reloadAddress(w.location.href, w.__hwOpenedAt)).toBe(opened);
  });
  it('a reload while the page starts finds the link again; a link in the address bar counts first', () => {
    const first = win(PAGE + LINK);
    installHashGate(first);
    const again = win(first.location.href, { state: first.history.state });
    expect(installHashGate(again).opened).toBe(LINK);
    expect(again.__hwOpenedAt).toBe(PAGE + LINK);
    expect(installHashGate(win(PAGE + '#!{}', { state: first.history.state })).opened).toBe('#!{}');
    expect(installHashGate(win(PAGE, { state: { hwOpened: 7 } })).opened).toBeNull();
  });
});

describe('the frame of the app page, which has checked the link', () => {
  const shell = { __shell: {} };
  const foreign = Object.defineProperty({}, '__shell', {
    get: () => {
      throw new DOMException('cross-origin', 'SecurityError');
    },
  });
  it('keeps its hash for Neuroglancer', () => {
    const w = win(`${PAGE}?embedded=1${LINK}`, { parent: shell });
    expect(installHashGate(w).opened).toBeNull();
    expect(w.location.hash).toBe(LINK);
  });
  it('is told from a page that only says so: a tab of its own, a frame of another page or of another site', () => {
    expect(openedByShell(win(`${PAGE}?embedded=1`, { parent: shell }))).toBe(true);
    for (const w of [
      win(PAGE, { parent: shell }),
      win(`${PAGE}?embedded=1`),
      win(`${PAGE}?embedded=1`, { parent: {} }),
      win(`${PAGE}?embedded=1`, { parent: foreign }),
    ]) {
      expect(openedByShell(w)).toBe(false);
      w.location = { ...w.location, hash: LINK };
      expect(installHashGate(w).opened).toBe(LINK);
    }
  });
});

describe('a changed hash (issue #69)', () => {
  it('goes to the hook and not to Neuroglancer, whose listener comes later', () => {
    const w = win(PAGE);
    const gate = installHashGate(w);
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
    const gate = installHashGate(w);
    change(w, '#!{"new":1}', '#!{"written":"by Neuroglancer"}');
    expect(gate.hash).toBe('#!{%22new%22:1}');
  });
});

describe('demo/ng-early.js, the script in the page', () => {
  it('is a classic script that installs the gate', () => {
    const w = win(PAGE + LINK);
    const src = fs.readFileSync(new URL('../../../demo/ng-early.js', import.meta.url), 'utf8');
    expect(src).not.toMatch(/^\s*(import|export)\b/m);
    vm.runInNewContext(src, { window: w, URL, URLSearchParams });
    expect(w.__hwHashGate!.opened).toBe(LINK);
    expect(w.location.hash).toBe('');
  });
  it('the page-token script, which runs after it, leaves the full opening address for the first reload', () => {
    const run = (href: string, scripts: string[]) => {
      const w = win(href);
      const page = { window: w, document: { currentScript: null }, crypto, URL, URLSearchParams };
      for (const s of scripts) {
        const src = fs.readFileSync(new URL(`../../../demo/${s}`, import.meta.url), 'utf8');
        vm.runInNewContext(src, { ...page, location: w.location, history: w.history });
      }
      return w;
    };
    const link = `${PAGE}#!{%22layers%22:[{%22source%22:%22precomputed://https://site.example/app/virtual/slab/a%22}]}`;
    for (const order of [
      ['ng-early.js', 'ng-token.js'],
      ['ng-token.js', 'ng-early.js'],
    ]) {
      const w = run(link, order);
      expect(w.location.hash).toBe('');
      expect(decodeURIComponent(reloadAddress(w.location.href, w.__hwOpenedAt)!)).toMatch(/#!.*virtual\/([0-9a-f]{32}\/)?slab\/a/);
    }
    expect(run(PAGE, ['ng-early.js', 'ng-token.js']).__hwOpenedAt).toBe(PAGE);
  });
});

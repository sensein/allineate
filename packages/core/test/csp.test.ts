// Content Security Policy, framing protection and referrer policy (issue #71): the policies, the <meta> elements in both
// documents, the headers the service worker adds, and the frame check. The browser side is tested end to end in
// tests/browser/csp_test.mjs; here the pure parts (packages/core/src/csp.ts and its generated builds).
import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  crossOriginFramed,
  documentHeaders,
  headerPolicy,
  headersFor,
  mayConnect,
  metaPolicy,
  metaTags,
  NG,
  REFERRER_POLICY,
  serialize,
  SHELL,
  withHeaders,
  WORKER,
  workerHeaders,
  type Policy,
} from '../src/index.js';
import { injectCsp } from '../../../scripts/inject_csp.mjs';
import { ALLOWED_HOSTS } from '../../../scripts/check_remote_code.mjs';

const read = (p: string) => fs.readFileSync(new URL('../../../' + p, import.meta.url), 'utf8');
const POLICIES: Record<string, Policy> = { SHELL, NG, WORKER };

describe('the policies', () => {
  it('start from nothing and lock base URI, forms and plugins', () => {
    for (const [name, p] of Object.entries(POLICIES)) {
      expect(p['default-src'], name).toEqual(["'none'"]);
      for (const d of ['base-uri', 'form-action', 'object-src']) expect(p[d], `${name} ${d}`).toEqual(["'none'"]);
    }
  });
  it('tell whether a page may connect to an address (issue #119): this site and the listed hosts, over the scheme listed', () => {
    const at = (url: string) => mayConnect(NG, url, 'https://site.example/app/');
    for (const url of ['https://site.example/x', 'https://dandiarchive.s3.amazonaws.com/zarr/a', 'https://cdn-lfs.hf.co/x'])
      expect(at(url), url).toBe(true);
    for (const url of [
      'https://evil.example/vol',
      'http://site.example/x',
      'https://site.example:8443/x',
      'http://dandiarchive.s3.amazonaws.com/zarr/a',
      'https://dandiarchive.s3.amazonaws.com.evil.example/',
      'https://xhf.co/',
      'https://hf.co/',
      'not an address',
    ])
      expect(at(url), url).toBe(false);
    expect(mayConnect({ 'default-src': ["'none'"] }, 'https://site.example/', 'https://site.example/')).toBe(false);
  });
  it("run scripts of this site only: no CDN, no inline script, no 'unsafe-eval' in either document or the workers (#70, #94)", () => {
    expect(SHELL['script-src']).toEqual(["'self'"]);
    expect(NG['script-src']).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    // Neuroglancer's workers too, now that its build makes no code from strings (scripts/neuroglancer/no-eval.patch)
    expect(WORKER['script-src']).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(serialize(SHELL) + serialize(NG) + serialize(WORKER)).not.toContain("'unsafe-eval'");
    expect(workerHeaders()['Content-Security-Policy']).not.toContain("'unsafe-eval'");
    for (const [name, p] of Object.entries(POLICIES)) {
      const all = serialize(p);
      expect(all, name).not.toMatch(/jsdelivr|unpkg|cdnjs|\bhttp:|'strict-dynamic'/);
      expect(p['script-src'], name).not.toContain("'unsafe-inline'");
      for (const sources of Object.values(p)) expect(sources, name).not.toContain('*');
    }
  });
  it('connect only to this site, the image data and the model weights (hosts the remote-code check allows)', () => {
    for (const [name, p] of Object.entries(POLICIES)) {
      for (const src of p['connect-src'] ?? []) {
        if (src === "'self'") continue;
        expect(src, name).toMatch(/^https:\/\/[^/]+$/);
        expect(Object.hasOwn(ALLOWED_HOSTS, src.slice('https://'.length)), `${name} connect-src ${src}`).toBe(true);
      }
    }
    expect(SHELL['connect-src']).toEqual([
      "'self'",
      'https://dandiarchive.s3.amazonaws.com',
      'https://www.ebi.ac.uk',
      'https://api.dandiarchive.org',
    ]);
    // ontology lookup (issue #148) and the DANDI listing (issue #150) are the shell's only: the Neuroglancer page and its
    // workers never reach them
    for (const p of [NG, WORKER]) {
      expect(p['connect-src']).not.toContain('https://www.ebi.ac.uk');
      expect(p['connect-src']).not.toContain('https://api.dandiarchive.org');
    }
  });
  it('serialize in the order given, and refuse a malformed source or directive', () => {
    expect(serialize({ 'default-src': ["'none'"], 'img-src': ["'self'", 'data:'] })).toBe("default-src 'none'; img-src 'self' data:");
    expect(() => serialize({ 'script-src': ["'self' https://evil.example"] })).toThrow('bad source');
    expect(() => serialize({ 'script-src': ["'self';"] })).toThrow('bad source');
    expect(() => serialize({ 'Script Src': ["'self'"] })).toThrow('bad directive');
  });
  it('as a <meta>: never a header-only directive; as a header: frame-ancestors added', () => {
    for (const p of Object.values(POLICIES)) expect(metaPolicy(p)).not.toMatch(/frame-ancestors|report-|sandbox/);
    expect(() => metaPolicy({ ...SHELL, 'frame-ancestors': ["'self'"] })).toThrow('frame-ancestors has no effect in a <meta> policy');
    expect(headerPolicy(SHELL)).toBe(serialize(SHELL) + "; frame-ancestors 'self'");
    expect(headerPolicy(NG)).toBe(serialize(NG) + "; frame-ancestors 'self'");
  });
});

describe('the <meta> elements', () => {
  it('are the policy and the referrer policy, attribute-safe', () => {
    expect(metaTags(SHELL)).toBe(
      `<meta http-equiv="Content-Security-Policy" content="${serialize(SHELL)}">\n<meta name="referrer" content="strict-origin-when-cross-origin">`,
    );
    expect(REFERRER_POLICY).toBe('strict-origin-when-cross-origin');
    expect(metaTags({ 'default-src': ["'none'"], 'img-src': ['https://a.example/?x="y"&z'] })).toContain(
      'content="default-src \'none\'; img-src https://a.example/?x=&quot;y&quot;&amp;z"',
    );
  });
  it('come first in the <head> of packages/app/site/index.html, with the charset still in the first 1024 bytes', () => {
    const html = read('packages/app/site/index.html');
    const head = html.indexOf('<head>') + '<head>'.length;
    expect(html.slice(head).trimStart().startsWith(metaTags(SHELL))).toBe(true);
    expect(Buffer.from(html).indexOf('<meta charset="utf-8">')).toBeLessThan(1024 - 22);
    expect(html.indexOf('<meta http-equiv="Content-Security-Policy"')).toBeLessThan(html.indexOf('<style>'));
  });
  it("are injected first into Neuroglancer's index.html, before its scripts, once (scripts/inject_csp.mjs)", () => {
    const ng =
      '<!doctype html><html><head><meta charset="utf-8"><title>neuroglancer</title><script defer src="main.js"></script>' +
      '<link href="main.css" rel="stylesheet"></head><body><script type="module" src="../ng-hook.js"></script></body></html>';
    const out = injectCsp(ng, NG);
    expect(out.startsWith('<!doctype html><html><head>' + metaTags(NG) + '<meta charset="utf-8">')).toBe(true);
    expect(injectCsp(out, NG)).toBe(out); // idempotent
    expect(injectCsp(injectCsp(ng, SHELL), NG)).toBe(out); // an older policy is replaced, not doubled
    expect(() => injectCsp('<html><body></body></html>', NG)).toThrow('no <head>');
    expect(read('scripts/assemble_pages.sh')).toContain('node "$ROOT/scripts/inject_csp.mjs" "$OUT/ng/index.html" ng');
  });
});

describe('headersFor: what the service worker adds, to which response', () => {
  const scope = 'https://sensein.example/allineate/';
  const nav = (path: string, extra: Partial<{ method: string; mode: string; destination: string }> = {}) =>
    headersFor({ url: new URL(path, scope).href, method: 'GET', mode: 'navigate', destination: 'document', ...extra }, scope);
  it('our two documents get the full policy with frame-ancestors, COOP, Referrer-Policy and nosniff', () => {
    for (const p of ['', 'index.html', '?x=1#s=abc']) expect(nav(p), p).toEqual({ kind: 'document', headers: documentHeaders(SHELL) });
    for (const p of ['ng/', 'ng/index.html', 'ng/index.html#!{}'])
      expect(nav(p), p).toEqual({ kind: 'document', headers: documentHeaders(NG) });
    expect(nav('ng/', { mode: 'navigate', destination: 'iframe' })?.headers['Content-Security-Policy']).toBe(headerPolicy(NG));
    expect(documentHeaders(SHELL)).toEqual({
      'Content-Security-Policy': headerPolicy(SHELL),
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Content-Type-Options': 'nosniff',
    });
  });
  it('worker scripts get the worker policy', () => {
    const w = headersFor({ url: scope + 'ng/820.8621a2dd002b97e8.js', method: 'GET', mode: 'same-origin', destination: 'worker' }, scope);
    expect(w).toEqual({ kind: 'worker', headers: workerHeaders() });
    expect(workerHeaders()['Content-Security-Policy']).toBe(serialize(WORKER));
  });
  it('everything else is left alone: other pages, other origins, outside the scope, not GET, other resources', () => {
    expect(nav('ng/bossauth.html')).toBeNull();
    expect(nav('other/index.html')).toBeNull();
    expect(nav('index.html', { method: 'POST' })).toBeNull();
    expect(
      headersFor({ url: 'https://elsewhere.example/allineate/', method: 'GET', mode: 'navigate', destination: 'document' }, scope),
    ).toBeNull();
    expect(
      headersFor({ url: 'https://sensein.example/other-project/', method: 'GET', mode: 'navigate', destination: 'document' }, scope),
    ).toBeNull();
    for (const destination of ['script', 'style', 'image', 'font', '']) {
      expect(headersFor({ url: scope + 'shell.js', method: 'GET', mode: 'cors', destination }, scope), destination).toBeNull();
    }
    expect(headersFor({ url: 'not a url', method: 'GET', mode: 'navigate', destination: 'document' }, scope)).toBeNull();
  });
});

describe('withHeaders', () => {
  const basic = (body: string, init: ResponseInit, extra: Partial<Record<'type' | 'redirected', unknown>> = {}) => {
    const r = new Response(body, init);
    for (const [k, v] of Object.entries({ type: 'basic', redirected: false, ...extra })) Object.defineProperty(r, k, { value: v });
    return r;
  };
  const doc = { kind: 'document' as const, headers: documentHeaders(SHELL) };
  it('re-wraps a plain HTML response with the headers, keeping status, body and its other headers', async () => {
    const res = basic('<!doctype html><p>hi</p>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'last-modified': 'x' },
    });
    const out = withHeaders(res, doc);
    expect(out).not.toBe(res);
    expect(out.status).toBe(200);
    expect(out.headers.get('content-security-policy')).toBe(headerPolicy(SHELL));
    expect(out.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(out.headers.get('x-content-type-options')).toBe('nosniff');
    expect(out.headers.get('last-modified')).toBe('x');
    expect(await out.text()).toBe('<!doctype html><p>hi</p>');
  });
  it('re-wraps a worker script served as JavaScript', () => {
    const res = basic('self.onmessage = () => {};', { status: 200, headers: { 'content-type': 'application/javascript; charset=utf-8' } });
    expect(withHeaders(res, { kind: 'worker', headers: workerHeaders() }).headers.get('content-security-policy')).toBe(serialize(WORKER));
  });
  it('leaves alone what it must not or cannot change: opaque, redirected, errors, another type', () => {
    const html = { status: 200, headers: { 'content-type': 'text/html' } };
    for (const res of [
      basic('', html, { type: 'opaqueredirect' }),
      basic('', html, { type: 'opaque' }),
      basic('', html, { redirected: true }),
      basic('missing', { status: 404, headers: { 'content-type': 'text/html' } }),
      basic('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
      basic('x', { status: 200 }),
    ]) {
      expect(withHeaders(res, doc)).toBe(res);
    }
    expect(withHeaders(basic('<p>', html), { kind: 'worker', headers: workerHeaders() }).headers.get('content-security-policy')).toBeNull();
  });
});

describe('crossOriginFramed', () => {
  const site = 'https://sensein.example';
  const win = (top: unknown, ancestors?: string[]) => {
    const self = {};
    return { self, top: top === 'self' ? self : top, location: { origin: site, ...(ancestors ? { ancestorOrigins: ancestors } : {}) } };
  };
  it('is false at the top level, or inside our own pages', () => {
    expect(crossOriginFramed(win('self', []))).toBe(false);
    expect(crossOriginFramed(win({ location: { origin: site } }, [site]))).toBe(false);
    expect(crossOriginFramed(win({ location: { origin: site } }))).toBe(false); // no ancestorOrigins (Firefox)
  });
  it('is true when any page above is of another origin, or cannot be read', () => {
    expect(crossOriginFramed(win({}, ['https://evil.example']))).toBe(true);
    expect(crossOriginFramed(win({}, [site, 'https://evil.example']))).toBe(true); // our shell, framed by another site
    const throwing = {
      get location(): never {
        throw new DOMException('Blocked a frame with origin', 'SecurityError');
      },
    };
    expect(crossOriginFramed(win(throwing))).toBe(true);
    expect(crossOriginFramed(win({ location: { origin: 'http://localhost:8001' } }))).toBe(true);
  });
  it('guards running code from a link in the hook and in the shell', () => {
    const hook = read('packages/app/site/ng-hook.js');
    expect(hook).toContain("import { crossOriginFramed } from './csp.js';");
    expect(hook).toMatch(/window\.__hwNg\.approvePy = async \(id\) => \{[^\n]*\n {2}if \(FRAMED\) \{ say\('refused:/);
    // the review panel (#67) refuses approval, in the hook and in the shell, when either check sees a page of another site
    const framed = "const framedBy = () => { const f = foreignAncestors(window); return f.length || !FRAMED ? f : ['another site']; };";
    expect(hook).toContain(framed);
    expect(hook).toMatch(
      /window\.__hwNg\.approvePyCode = async \(keys\) => \{[^\n]*\n {2}const f = framedBy\(\);\n {2}if \(f\.length\) \{ say\(`refused/,
    );
    const shell = read('packages/app/site/shell.js');
    expect(shell).toContain('const FRAMED = crossOriginFramed(window);');
    expect(shell).toContain(framed);
    expect(shell).toMatch(/framedBy: \(\) => framedBy\(\),/);
  });
});

describe('the service worker (packages/app/site/sw.js, built from sw.ts)', () => {
  type Handler = (e: unknown) => void;
  /** Run the generated packages/app/site/sw.js in a context of its own, with a fake worker scope and a fake network; return its fetch handler. */
  function loadWorker(network: (req: Request) => Response) {
    const handlers: Record<string, Handler[]> = {};
    const scope = {
      registration: { scope: 'https://sensein.example/allineate/' },
      clients: { matchAll: async () => [], get: async () => undefined, claim: async () => {} },
      skipWaiting: async () => {},
      addEventListener: (type: string, cb: Handler) => (handlers[type] ||= []).push(cb),
    };
    const fetched: string[] = [];
    const fetchImpl = async (req: Request) => {
      fetched.push(req.url);
      return network(req);
    };
    const box = { self: scope, fetch: fetchImpl, URL, Response, Headers, Request, MessageChannel, setTimeout, clearTimeout, console };
    vm.runInNewContext(read('packages/app/site/sw.js'), box);
    expect(handlers.fetch, 'one fetch handler').toHaveLength(1);
    const dispatch = (url: string, init: { mode?: string; destination?: string } = {}) => {
      const request = {
        url,
        method: 'GET',
        mode: init.mode ?? 'no-cors',
        destination: init.destination ?? '',
        headers: new Headers(),
      } as unknown as Request;
      let answer: Promise<Response> | null = null;
      handlers.fetch![0]!({ request, clientId: 'c1', respondWith: (r: Promise<Response>) => (answer = r) });
      return answer as Promise<Response> | null;
    };
    return { dispatch, fetched, scope: scope.registration.scope };
  }
  const html = (body = '<!doctype html><title>x</title>') => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
  const basic = (res: Response) => Object.defineProperty(res, 'type', { value: 'basic' }); // what fetch() gives for same-origin

  it('adds the header policy, COOP, referrer policy and nosniff to our two documents', async () => {
    const { dispatch, scope } = loadWorker(() => basic(html()));
    for (const [path, policy] of [
      ['', SHELL],
      ['index.html', SHELL],
      ['ng/', NG],
      ['ng/index.html', NG],
    ] as const) {
      const res = await dispatch(scope + path, { mode: 'navigate', destination: path.startsWith('ng') ? 'iframe' : 'document' });
      expect(res, path).not.toBeNull();
      expect(res!.headers.get('content-security-policy'), path).toBe(headerPolicy(policy));
      expect(res!.headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(res!.headers.get('referrer-policy')).toBe(REFERRER_POLICY);
      expect(res!.headers.get('x-content-type-options')).toBe('nosniff');
    }
  });

  it('gives worker scripts the worker policy, and leaves every other request alone', async () => {
    const js = () => basic(new Response('self.onmessage = null;', { status: 200, headers: { 'content-type': 'text/javascript' } }));
    const { dispatch, fetched, scope } = loadWorker(js);
    const w = await dispatch(scope + 'ng/chunk_worker.bundle.js', { mode: 'same-origin', destination: 'worker' });
    expect(w!.headers.get('content-security-policy')).toBe(serialize(WORKER));
    expect(dispatch(scope + 'shell.js', { mode: 'cors', destination: 'script' })).toBeNull(); // the browser fetches it itself
    expect(dispatch('https://dandiarchive.s3.amazonaws.com/zarr/x/.zarray', { mode: 'cors' })).toBeNull();
    expect(dispatch(scope + 'other/page.html', { mode: 'navigate', destination: 'document' })).toBeNull();
    expect(fetched).toEqual([scope + 'ng/chunk_worker.bundle.js']);
  });

  it('serves an error or a response of another type unchanged (only the <meta> policy applies then)', async () => {
    const { dispatch, scope } = loadWorker(() => basic(new Response('gone', { status: 404, headers: { 'content-type': 'text/html' } })));
    const res = await dispatch(scope + 'ng/', { mode: 'navigate', destination: 'iframe' });
    expect(res!.status).toBe(404);
    expect(res!.headers.get('content-security-policy')).toBeNull();
  });

  it('still routes virtual volumes to the pages, before any header work', () => {
    const { dispatch, fetched, scope } = loadWorker(() => {
      throw new Error('a virtual volume never goes to the network');
    });
    expect(dispatch(scope + 'virtual/slab/abc/info', { mode: 'cors' })).not.toBeNull();
    expect(fetched).toEqual([]);
  });

  it('has no importScripts or global hand-off any more: sw.ts imports csp.ts and the bundle holds both', () => {
    const sw = read('packages/app/site/sw.js');
    expect(sw).not.toMatch(/importScripts|hwCsp/);
    expect(fs.existsSync(new URL('../../../packages/app/site/sw-csp.js', import.meta.url))).toBe(false);
    expect(read('packages/core/src/sw.ts')).toContain("import { headersFor, withHeaders } from './csp.js';");
  });
});

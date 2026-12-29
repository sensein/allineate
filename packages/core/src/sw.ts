// Service worker (built into packages/app/site/sw.js, served from the site root). Answers `virtual/<page token>/<slab|seg>/<id>/<path>`
// requests (Neuroglancer `precomputed` info and chunks) of its own origin and scope by asking the page with that token to
// compute them: no network, no server. Routing and error handling are in router.ts; this file only wires the worker events
// (a page's hw-register message binds its token to that window, `event.source.id`).
// It also adds the security headers GitHub Pages does not send (issue #71, csp.ts): on our two documents the Content
// Security Policy with frame-ancestors 'self' (a <meta> policy cannot carry it), Cross-Origin-Opener-Policy,
// Referrer-Policy and nosniff, and on worker scripts a policy of their own. Only on responses this worker serves: not on
// the first visit to a page or a hard reload, which bypass it.
import { headersFor, withHeaders } from './csp.js';
import { droppedNumbers, DroppedRequests, REQUEST_NUMBER } from './dropped.js';
import { createRouter, type ClientLike, type RouterEnv } from './router.js';
import { replyText, RESPONSE_HEADERS, scopedPath, virtualRequestOf, type VolumeReply } from './volumes.js';

interface FetchEventLike {
  request: Request;
  clientId: string;
  respondWith(r: Promise<Response>): void;
}
interface WorkerScope {
  clients: {
    matchAll(o: { type: 'window'; includeUncontrolled: boolean }): Promise<ClientLike[]>;
    get(id: string): Promise<ClientLike | undefined>;
    claim(): Promise<void>;
  };
  skipWaiting(): Promise<void>;
  registration: { scope: string };
  addEventListener(type: 'install', cb: () => void): void;
  addEventListener(type: 'activate', cb: (e: { waitUntil(p: Promise<unknown>): void }) => void): void;
  addEventListener(type: 'fetch', cb: (e: FetchEventLike) => void): void;
  addEventListener(type: 'message', cb: (e: { source: unknown; data: unknown; waitUntil(p: Promise<unknown>): void }) => void): void;
}
const sw = self as unknown as WorkerScope;

// Only this site's own pages: not other pages of the origin, nor a pull request preview nested under this scope (scopedPath).
const own = (url: string) => scopedPath(url, sw.registration.scope);
const env: RouterEnv = {
  windows: async () => (await sw.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((c) => own(c.url) !== null),
  get: (id) => sw.clients.get(id),
  ask: (client, msg, timeoutMs, signal) =>
    new Promise((resolve, reject) => {
      const ch = new MessageChannel();
      const end = () => {
        clearTimeout(t);
        clearInterval(alive);
        signal?.removeEventListener('abort', cancel);
      };
      const fail = (why: string) => {
        end();
        reject(new Error(why));
      };
      const cancel = () => {
        ch.port1.postMessage({ kind: 'hw-cancel' });
        fail('nobody waits for it any more');
      };
      const t = setTimeout(() => fail(`no answer in ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
      // a page that was closed or reloaded never answers: its requests must not count as pending until the time is up
      const alive = setInterval(() => {
        void sw.clients.get(client.id).then((c) => c || fail('the page was closed'));
      }, 3000);
      signal?.addEventListener('abort', cancel, { once: true });
      ch.port1.onmessage = (ev) => {
        end();
        resolve(ev.data);
      };
      client.postMessage(msg, [ch.port2]);
    }),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};
const router = createRouter(env, { scope: sw.registration.scope }); // tokens bind only to windows under <scope>ng/
Object.assign(self, { __pending: router.pending }); // for the browser tests
const dropped = new DroppedRequests();

/** why a request was refused, also in a header: a reader that never asks for the body can still tell the reasons apart */
const reason = (r: VolumeReply): Record<string, string> =>
  r.status < 400
    ? {}
    : {
        'x-reason': replyText(r)
          .replace(/[^ -~]/g, '?')
          .slice(0, 200),
      };
const toResponse = (r: VolumeReply) =>
  new Response(r.body, { status: r.status, headers: { 'content-type': r.type, ...reason(r), ...RESPONSE_HEADERS } });

sw.addEventListener('install', () => {
  void sw.skipWaiting();
});
sw.addEventListener('activate', (e) => e.waitUntil(sw.clients.claim()));
sw.addEventListener('message', (e) => e.waitUntil(router.register(e.source, e.data)));
sw.addEventListener('fetch', (e) => {
  if (own(e.request.url) === null) return; // another origin, outside the scope, or a nested preview site with its own worker: not ours
  const numbers = droppedNumbers(e.request.url, sw.registration.scope);
  if (numbers) {
    numbers.forEach((n) => dropped.drop(n));
    e.respondWith(Promise.resolve(new Response(null, { status: 204 })));
    return;
  }
  const req = virtualRequestOf(e.request.url, sw.registration.scope); // directly under this scope only (issue #73)
  if (!req) {
    const picked = headersFor(e.request, sw.registration.scope); // our documents and worker scripts, else null
    if (picked)
      e.respondWith(
        fetch(e.request).then((res) => {
          try {
            return withHeaders(res, picked);
          } catch {
            return res; // a response the copy fails on is served as it came, with its <meta> policy only
          }
        }),
      );
    return;
  }
  e.respondWith(
    dropped // Neuroglancer gives up the chunks a view left behind
      .serve(e.request.headers.get(REQUEST_NUMBER), e.request.signal, (signal) => router.route(req, signal, e.clientId))
      .then(toResponse)
      .catch(
        (err: unknown) =>
          new Response(`virtual volume: ${String(err)}`, {
            status: 500,
            headers: { 'content-type': 'text/plain', ...RESPONSE_HEADERS },
          }),
      ),
  );
});

// Service worker (built into demo/sw.js, served from the site root). Answers `virtual/<page token>/<slab|seg>/<id>/<path>`
// requests (Neuroglancer `precomputed` info and chunks) of its own origin and scope by asking the page with that token to
// compute them: no network, no server. Routing and error handling are in router.ts; this file only wires the worker events
// (a page's hw-register message binds its token to that window, `event.source.id`).
import { createRouter, type ClientLike, type RouterEnv } from './router.js';
import { RESPONSE_HEADERS, virtualRequestOf, type VolumeReply } from './volumes.js';

interface FetchEventLike {
  request: { url: string };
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

const env: RouterEnv = {
  windows: () => sw.clients.matchAll({ type: 'window', includeUncontrolled: true }),
  get: (id) => sw.clients.get(id),
  ask: (client, msg, timeoutMs) =>
    new Promise((resolve, reject) => {
      const ch = new MessageChannel();
      const t = setTimeout(() => reject(new Error(`no answer in ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
      ch.port1.onmessage = (ev) => {
        clearTimeout(t);
        resolve(ev.data);
      };
      client.postMessage(msg, [ch.port2]);
    }),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};
const router = createRouter(env, { scope: sw.registration.scope }); // tokens bind only to windows under <scope>ng/

const toResponse = (r: VolumeReply) => new Response(r.body, { status: r.status, headers: { 'content-type': r.type, ...RESPONSE_HEADERS } });

sw.addEventListener('install', () => {
  void sw.skipWaiting();
});
sw.addEventListener('activate', (e) => e.waitUntil(sw.clients.claim()));
sw.addEventListener('message', (e) => e.waitUntil(router.register(e.source, e.data)));
sw.addEventListener('fetch', (e) => {
  const req = virtualRequestOf(e.request.url, sw.registration.scope); // this origin and scope only (issue #73)
  if (!req) return;
  e.respondWith(
    router
      .route(req)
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

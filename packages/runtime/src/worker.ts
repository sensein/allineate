// The runtime worker (built into demo/runtime-worker.js, loaded as a module Web Worker by the page): runs the backends off
// the main thread, so the page stays responsive while tiles compute. It owns its own WebGPU device, volume readers (fetch +
// decompression of the zarr chunks) and parsed programs. One request at a time is computing on the GPU; the page decides
// the order (runner.ts) and cancels (a cancelled request stops at its next check, at the latest before its GPU work; the
// page may terminate a busy worker, but not while it reports GPU work running: 'gpu' replies, issue #141).
import { isCancelled, throwIfCancelled } from './cancel.js';
import { LocalBackends } from './backends/local.js';
import { requestProblem, transferables, type WorkerReply, type WorkerRequest } from './protocol.js';
import type { TileOutput } from './backend.js';
import { CHUNK_CACHE } from '@legacy/zarr.js';

interface WorkerScope {
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(msg: WorkerReply, transfer?: Transferable[]): void;
}
const scope = globalThis as unknown as WorkerScope;
// exported networks (backend 'onnx'): the page passes where weights and ONNX Runtime come from in the worker's URL (runtime.ts)
const q = new URL(import.meta.url).searchParams;
const rel = (v: string | null) => (v ? new URL(v, import.meta.url).href : undefined);
const host = new LocalBackends(new URL('models/', import.meta.url).href, 'worker', {
  weightsBase: rel(q.get('weights')),
  ortBase: rel(q.get('ortbase')),
  ep: q.get('ortep'),
  ...(q.get('threads') ? { threads: Math.max(1, Number(q.get('threads')) || 1) } : {}),
});
// the worker's share of the page's memory for parts of images (packages/core/src/memory.ts)
if (Number(q.get('chunks')) > 0) CHUNK_CACHE.max = Number(q.get('chunks'));
const running = new Map<number, AbortController>();

const reply = (msg: WorkerReply, transfer: Transferable[] = []) => scope.postMessage(msg, transfer);

// GPU work (tiles, exposure windows) runs one request at a time, in arrival order: after a cancel, the next job's first tile
// waits for the cancelled one instead of holding a second tile's buffers at the same time. A request cancelled while it
// waits ends without running.
let gpuChain: Promise<unknown> = Promise.resolve();
function exclusive<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  const run = gpuChain.then(() => {
    throwIfCancelled(signal);
    return fn();
  });
  gpuChain = run.catch(() => {});
  return run;
}

async function handle(
  m: Exclude<WorkerRequest, { type: 'cancel' }>,
  signal: AbortSignal,
): Promise<{ value: unknown; transfer?: Transferable[] }> {
  const say = (text: string) => reply({ id: m.id, type: 'say', text });
  const gpu = (on: boolean) => reply({ id: m.id, type: 'gpu', on });
  // a replacement worker (the page restarts one that stays busy after a cancel) gets the requests still pending, which can
  // be a tile before any prepare: every request starts the device first (once)
  if (m.type !== 'init') await host.init();
  switch (m.type) {
    case 'init':
      return { value: await host.init() };
    case 'prepare':
      return { value: await host.backend(m.job.backend ?? '').prepare(m.job, { signal, say }) };
    case 'tile': {
      const out: TileOutput = await exclusive(signal, () =>
        host.backend(m.job.backend ?? '').runTile(m.prep, m.job, m.tile, { signal, say, gpu }),
      );
      return { value: out, transfer: transferables(out) };
    }
    case 'exposure':
      return { value: await exclusive(signal, () => host.exposure(m.src, m.level, m.zl, m.box, { signal, gpu })) };
    default:
      throw new Error(`unknown request type ${JSON.stringify((m as { type?: unknown }).type)}`);
  }
}

scope.onmessage = (ev) => {
  const m: unknown = ev.data;
  // a malformed request is answered with an error (when it has an id to answer), so the page never waits on it forever
  const problem = requestProblem(m);
  if (problem) {
    const id = (m as { id?: unknown } | null)?.id;
    if (Number.isSafeInteger(id)) reply({ id: id as number, type: 'error', message: `runtime worker: ${problem}` });
    return;
  }
  const req = m as WorkerRequest;
  if (req.type === 'cancel') {
    running.get(req.target)?.abort(req.reason);
    return;
  }
  const ctrl = new AbortController();
  running.set(req.id, ctrl);
  handle(req, ctrl.signal)
    .then(
      (r) => reply({ id: req.id, type: 'ok', value: r.value }, r.transfer ?? []),
      (e: unknown) =>
        reply({ id: req.id, type: 'error', message: String((e as Error)?.message ?? e), cancelled: isCancelled(e) || ctrl.signal.aborted }),
    )
    // a result that cannot be posted (not cloneable) still answers the request
    .catch((e: unknown) =>
      reply({ id: req.id, type: 'error', message: `runtime worker: the reply could not be sent (${String((e as Error)?.message ?? e)})` }),
    )
    .finally(() => running.delete(req.id));
};

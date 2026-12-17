// The runtime worker (built into demo/runtime-worker.js, loaded as a module Web Worker by the page): runs the backends off
// the main thread, so the page stays responsive while tiles compute. It owns its own WebGPU device, volume readers (fetch +
// decompression of the zarr chunks) and parsed programs. One request at a time is computing on the GPU; the page decides
// the order (runner.ts) and cancels (a cancelled request stops at its next check; the page may terminate a busy worker).
import { isCancelled, throwIfCancelled } from './cancel.js';
import { LocalBackends } from './backends/local.js';
import { transferables, type WorkerReply, type WorkerRequest } from './protocol.js';
import type { TileOutput } from './backend.js';

interface WorkerScope {
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(msg: WorkerReply, transfer?: Transferable[]): void;
}
const scope = globalThis as unknown as WorkerScope;
const host = new LocalBackends(new URL('models/', import.meta.url).href, 'worker');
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
        host.backend(m.job.backend ?? '').runTile(m.prep, m.job, m.tile, { signal, say }),
      );
      return { value: out, transfer: transferables(out) };
    }
    case 'exposure':
      return { value: await exclusive(signal, () => host.exposure(m.src, m.level, m.zl, m.box)) };
  }
}

scope.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'cancel') {
    running.get(m.target)?.abort(m.reason);
    return;
  }
  const ctrl = new AbortController();
  running.set(m.id, ctrl);
  handle(m, ctrl.signal)
    .then(
      (r) => reply({ id: m.id, type: 'ok', value: r.value }, r.transfer ?? []),
      (e: unknown) =>
        reply({ id: m.id, type: 'error', message: String((e as Error)?.message ?? e), cancelled: isCancelled(e) || ctrl.signal.aborted }),
    )
    .finally(() => running.delete(m.id));
};

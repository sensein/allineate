// Messages between the page and the runtime worker (pure types). Requests carry an id; the worker answers each with one
// reply (or an error), and may send status lines ('say') while a request runs. 'cancel' aborts a request in the worker.
import type { PreparedJob, TileOutput } from './backend.js';
import type { JobDescription, JobSource } from './job.js';
import type { Box } from './plan.js';
import type { Tile } from './tiler.js';

export type WorkerRequest =
  | { id: number; type: 'init' }
  | { id: number; type: 'prepare'; job: JobDescription }
  | { id: number; type: 'tile'; prep: PreparedJob; job: JobDescription; tile: Tile }
  | { id: number; type: 'exposure'; src: JobSource; level: number; zl: number; box: Box }
  | { id: number; type: 'cancel'; target: number; reason: string };

export type WorkerReply =
  | { id: number; type: 'ok'; value: unknown }
  | { id: number; type: 'error'; message: string; cancelled?: boolean }
  | { id: number; type: 'say'; text: string };

/** The buffers of a tile output, transferred (not copied) to the page. */
export function transferables(o: TileOutput): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  const add = (a: ArrayBufferView) => {
    if (a.buffer instanceof ArrayBuffer && a.byteOffset === 0 && a.byteLength === a.buffer.byteLength) out.add(a.buffer);
  };
  add(o.lab);
  for (const m of Object.values(o.extra ?? {})) add(m);
  return [...out];
}

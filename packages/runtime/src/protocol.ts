// Messages between the page and the runtime worker (pure types). Requests carry an id; the worker answers each with one
// reply (or an error), and may send status lines ('say') and the start and end of its GPU work ('gpu') while a request
// runs. 'cancel' aborts a request in the worker.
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
  | { id: number; type: 'say'; text: string }
  /** the request's GPU work started (on) or ended: it cannot be interrupted meanwhile */
  | { id: number; type: 'gpu'; on: boolean };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isId = (x: unknown): x is number => Number.isSafeInteger(x);

/**
 * Why a message is not a request the worker can handle, or null when it is one. The worker answers a bad request that
 * carries an id with an error (the page's promise fails instead of waiting forever) and drops one without an id.
 */
export function requestProblem(m: unknown): string | null {
  if (!isObj(m)) return 'the message is not an object';
  if (!isId(m['id'])) return 'the request has no numeric id';
  switch (m['type']) {
    case 'init':
      return null;
    case 'prepare':
      return isObj(m['job']) ? null : "'prepare' needs a job";
    case 'tile':
      return isObj(m['prep']) && isObj(m['job']) && isObj(m['tile']) ? null : "'tile' needs prep, job and tile";
    case 'exposure':
      return isObj(m['src']) && isNum(m['level']) && isNum(m['zl']) && Array.isArray(m['box'])
        ? null
        : "'exposure' needs src, level, zl and box";
    case 'cancel':
      return isId(m['target']) ? null : "'cancel' needs a target id";
    default:
      return `unknown request type ${JSON.stringify(m['type'])}`;
  }
}

/** Why a message from the worker is not a reply the page can use, or null when it is one. */
export function replyProblem(m: unknown): string | null {
  if (!isObj(m)) return 'the reply is not an object';
  if (!isId(m['id'])) return 'the reply has no numeric id';
  switch (m['type']) {
    case 'ok':
      return 'value' in m ? null : "'ok' without a value";
    case 'error':
      return typeof m['message'] === 'string' ? null : "'error' without a message";
    case 'say':
      return typeof m['text'] === 'string' ? null : "'say' without text";
    case 'gpu':
      return typeof m['on'] === 'boolean' ? null : "'gpu' without on";
    default:
      return `unknown reply type ${JSON.stringify(m['type'])}`;
  }
}

/** The buffers of a tile output, transferred (not copied) to the page. */
export function transferables(o: TileOutput): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  const add = (a: ArrayBufferView) => {
    if (a.buffer instanceof ArrayBuffer && a.byteOffset === 0 && a.byteLength === a.buffer.byteLength) out.add(a.buffer);
  };
  add(o.lab);
  for (const m of Object.values(o.extra ?? {})) add(m);
  for (const f of o.float ?? []) add(f);
  return [...out];
}
